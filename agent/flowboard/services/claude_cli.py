"""Subprocess wrapper around the local ``claude`` CLI.

Flowboard's planner invokes this CLI instead of calling the Anthropic API
directly. Two upsides:
- no API key management; relies on the user's existing Claude subscription
- matches Flowboard's local-only single-user philosophy

The CLI is invoked with ``--output-format json`` so we get a structured
envelope of the form ``{"type":"result","result":"<LLM text>", ...}``. The
``result`` field is the LLM's plain-text response — we return that string
and let the caller parse further (e.g. extract a fenced JSON block).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import subprocess
from typing import Optional

from .llm.cli_utils import (
    resolve_cli_binary,
    validate_attachment_paths,
    validate_prompt_size,
    DEFAULT_SUBPROCESS_TIMEOUT,
    CLI_PROBE_TIMEOUT,
)

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT = DEFAULT_SUBPROCESS_TIMEOUT
_CLI_BIN = "claude"

# Cached availability probe. None = not probed yet.
_available: Optional[bool] = None


class ClaudeCliError(RuntimeError):
    """Raised when the CLI invocation fails (non-zero exit, bad envelope, timeout)."""


async def _probe_available() -> bool:
    # Try to resolve and probe claude binary
    try:
        claude_bin = resolve_cli_binary(_CLI_BIN, CLI_PROBE_TIMEOUT)
        result = subprocess.run(
            [claude_bin, "--version"],
            capture_output=True,
            timeout=CLI_PROBE_TIMEOUT,
        )
        if result.returncode == 0:
            logger.info("claude_cli: SUCCESS - found claude at %s", claude_bin)
            return True
        logger.warning("claude_cli: probe returned code %d", result.returncode)
        return False
    except subprocess.TimeoutExpired:
        logger.warning("claude_cli: probe timed out")
        return False
    except Exception as e:  # noqa: BLE001
        logger.warning("claude_cli: probe failed - %s", e)
        return False


async def is_available(force: bool = False) -> bool:
    """Cached check: is the ``claude`` CLI usable on this host?"""
    global _available
    if _available is None or force:
        _available = await _probe_available()
        logger.info("claude_cli: available=%s", _available)
    return _available


def reset_availability_cache() -> None:
    """Testing hook."""
    global _available
    _available = None


async def run_claude(
    user_prompt: str,
    *,
    system_prompt: Optional[str] = None,
    attachments: Optional[list[str]] = None,
    timeout: float = DEFAULT_TIMEOUT,
    _model: Optional[str] = None,
) -> str:
    """Invoke ``claude -p PROMPT`` and return the LLM's text result.

    ``attachments``: list of absolute file paths (typically images) to feed
    the model. Embedded as ``@<path>`` tokens in the prompt — the CLI reads
    those files and forwards them as multimodal blocks. We never quote the
    path because it sits inside an argv token (no shell), and we resolve to
    absolute so a CLI cwd surprise can't break the lookup.

    For attachments to work the parent directory MUST be allow-listed via
    ``--add-dir`` AND the Read tool must be auto-approved
    (``--permission-mode bypassPermissions``); without these the CLI
    prompts the user for permission and our `-p` non-interactive call gets
    a refusal text back instead of a description.

    Raises ``ClaudeCliError`` on failure, timeout, or malformed envelope.
    The prompt is passed as a separate argv token — no shell interpolation.
    """
    import os

    # Validate inputs
    try:
        validate_prompt_size(user_prompt)
        if system_prompt:
            validate_prompt_size(system_prompt)
        validate_attachment_paths(attachments)
    except ValueError as exc:
        raise ClaudeCliError(f"Invalid input: {exc}") from exc

    from flowboard.services import llm_queue

    if _model is not None:
        return await _run_local(user_prompt, system_prompt, attachments, timeout, _model)
    fb_model: Optional[str] = None
    if llm_queue.enabled():  # Owner 11/12: run on the main PC with Orca's Claude subscription
        try:
            return await llm_queue.run(user_prompt, system_prompt=system_prompt, attachments=attachments,
                                       timeout=timeout)
        except llm_queue.Fallback as fb:
            # 9router backup (in-container CLI): vision tries Opus there first, then Sonnet
            fb_model = llm_queue.model_for(llm_queue.FEATURE.get(), bool(attachments))
            logger.warning("claude_cli: 9router fallback (%s) model=%s", fb, fb_model)
            try:
                out = await run_claude(user_prompt, system_prompt=system_prompt, attachments=attachments,
                                       timeout=timeout, _model=fb_model)
            except ClaudeCliError:
                if fb_model == llm_queue.TEXT_MODEL:
                    raise
                fb_model = llm_queue.TEXT_MODEL
                out = await run_claude(user_prompt, system_prompt=system_prompt, attachments=attachments,
                                       timeout=timeout, _model=fb_model)
            llm_queue.note_source(f"9router dự phòng · {fb_model}")
            return out
    return await _run_local(user_prompt, system_prompt, attachments, timeout, None)


_EXEC: dict[int, "concurrent.futures.ThreadPoolExecutor"] = {}


def _executor(prio: int):
    """Own thread pools for the in-container (9router) CLI: priority work (photoset) 3 threads, the rest 4.
    The default to_thread pool is only 6 threads on the 2-CPU server, so a burst of theme-QA calls starved
    every photoset card (12/12)."""
    import concurrent.futures

    key = 1 if prio > 0 else 0
    if key not in _EXEC:
        _EXEC[key] = concurrent.futures.ThreadPoolExecutor(max_workers=3 if key else 4,
                                                           thread_name_prefix=f"claude-cli-p{key}")
    return _EXEC[key]


async def _run_local(user_prompt: str, system_prompt: Optional[str], attachments: Optional[list[str]],
                     timeout: float, model: Optional[str]) -> str:
    """In-container ``claude -p`` (9router env) — the old path, now the backup."""
    full_prompt = user_prompt
    if attachments:
        # `@<path>` syntax handled by the CLI for file attachments.
        suffix = " ".join(f"@{os.path.abspath(p)}" for p in attachments)
        full_prompt = f"{user_prompt}\n\n{suffix}" if user_prompt else suffix

    # Resolve claude binary path: try PATH first, then npm locations
    claude_bin = resolve_cli_binary(_CLI_BIN, CLI_PROBE_TIMEOUT)
    # Pipe the prompt via stdin instead of `-p <prompt>` argv.
    #
    # Why: on Windows, npm-installed CLIs are ``.cmd`` shims. Python's
    # subprocess.run on a ``.cmd`` re-invokes through cmd.exe, which
    # re-parses arguments — newlines / ``"`` / ``&`` / ``|`` inside the
    # prompt get split, and the CLI ends up seeing an empty / truncated
    # ``-p`` payload. Symptom on the wire was:
    #
    #   ClaudeCliError: claude CLI returned non-JSON output:
    #   "I see the system reminders about deferred tools, available
    #    skills, and project context. No user request has been made yet
    #    — what would you like me to do?"
    #
    # i.e. claude received NO real prompt and replied conversationally
    # in plain text. Switching to stdin sidesteps cmd.exe's argv parser
    # entirely — bytes flow straight to claude's stdin. macOS / Linux
    # behaviour is unchanged (stdin works there too).
    args: list[str] = [claude_bin, "-p", "--output-format", "json"]
    if model:
        args += ["--model", model]
    if system_prompt:
        args += ["--append-system-prompt", system_prompt]
    if attachments:
        # Allow-list each attachment's parent dir so the Read tool can
        # access it, and bypass the interactive permission prompt that
        # would otherwise stall a non-interactive `-p` invocation.
        seen_dirs: set[str] = set()
        for path in attachments:
            parent = os.path.dirname(os.path.abspath(path))
            if parent and parent not in seen_dirs:
                seen_dirs.add(parent)
                args += ["--add-dir", parent]
        args += ["--permission-mode", "bypassPermissions"]

    # Use synchronous subprocess.run() to avoid asyncio subprocess issues on Windows.
    try:
        # in a thread: a 1-minute vision call must not freeze the whole server (Owner 11/12)
        from flowboard.services import llm_queue as _lq

        result = await asyncio.get_running_loop().run_in_executor(
            _executor(_lq.PRIORITY.get()),
            lambda: subprocess.run(
                args,
                input=full_prompt.encode("utf-8"),
                capture_output=True,
                timeout=timeout,
                text=False,
            ),
        )
    except FileNotFoundError as exc:
        raise ClaudeCliError("claude CLI not found on PATH") from exc
    except subprocess.TimeoutExpired as exc:
        raise ClaudeCliError(f"claude CLI timed out after {timeout}s") from exc
    except Exception as exc:  # noqa: BLE001
        raise ClaudeCliError(f"claude CLI error: {exc}") from exc

    if result.returncode != 0:
        stderr = result.stderr.decode(errors="replace")[:400]
        raise ClaudeCliError(f"claude CLI exited {result.returncode}: {stderr}")

    stdout = result.stdout.decode(errors="replace")
    try:
        envelope = json.loads(stdout)
    except json.JSONDecodeError as exc:
        raise ClaudeCliError(
            f"claude CLI returned non-JSON output: {stdout[:200]}"
        ) from exc

    if not isinstance(envelope, dict):
        raise ClaudeCliError("claude CLI envelope is not an object")

    if envelope.get("is_error"):
        raise ClaudeCliError(
            f"claude CLI reported error: {envelope.get('result') or envelope.get('subtype')}"
        )

    result_text = envelope.get("result")
    if not isinstance(result_text, str):
        raise ClaudeCliError("claude CLI envelope missing string 'result' field")

    return result_text
