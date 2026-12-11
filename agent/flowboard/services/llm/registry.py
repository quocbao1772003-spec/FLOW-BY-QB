"""Provider registry + ``run_llm`` dispatch.

The single entry point used by ``prompt_synth``, ``vision``, ``planner``.
Looks up the configured provider for a feature, runs the capability gates
(vision attachment vs. text-only provider), then delegates to the provider's
``run()``.

Three CLI-backed providers are registered: Claude, Gemini, OpenAI Codex.
xAI Grok was previously wired up but never shipped a usable end-user
CLI, so it was dropped from both UI and registry.
"""
from __future__ import annotations

import logging
from typing import Literal, Optional

from .base import LLMError, LLMProvider
from .claude import ClaudeProvider
from .gemini import GeminiProvider
from .openai import OpenAIProvider
from . import secrets

logger = logging.getLogger(__name__)


Feature = Literal["auto_prompt", "vision", "planner"]


# Module-level singletons. Each provider class has cheap probe state
# (e.g. cached `--version` result) so re-instantiating per call would
# defeat the cache. Same lifetime as the agent process.
_PROVIDERS: dict[str, LLMProvider] = {
    "claude": ClaudeProvider(),
    "gemini": GeminiProvider(),
    "openai": OpenAIProvider(),
}


def get_provider(name: str) -> Optional[LLMProvider]:
    """Lookup by name. None if the name is unknown."""
    return _PROVIDERS.get(name)


def list_providers() -> list[LLMProvider]:
    """All registered providers, in deterministic order."""
    return list(_PROVIDERS.values())


# Preference order when Flowboard picks a provider by itself (nothing
# saved yet, or the saved one stopped working). Claude first: the team
# server ships with it (CLAUDE_CODE_OAUTH_TOKEN).
AUTO_ORDER: tuple[str, ...] = ("claude", "openai", "gemini")
_FEATURES: tuple[str, ...] = ("auto_prompt", "vision", "planner")


async def first_available() -> Optional[str]:
    """First connected provider in AUTO_ORDER, or None."""
    for name in AUTO_ORDER:
        p = _PROVIDERS.get(name)
        if p is not None and await p.is_available():
            return name
    return None


async def effective_providers() -> tuple[dict[str, str], bool]:
    """Feature -> provider actually used, plus whether a fallback was used.

    The AI provider is ONE shared server setting (admin picks it; staff
    are never asked). If the saved pick is missing or its provider isn't
    connected, fall back to the first connected provider so nobody is
    blocked by a setup dialog. The fallback is persisted only when nothing
    was saved at all, so a temporarily-down admin pick is never overwritten.
    """
    saved = secrets.read_active_providers()
    out: dict[str, str] = {}
    auto = False
    fallback: Optional[str] = None
    probed = False
    for f in _FEATURES:
        name = saved.get(f)
        p = _PROVIDERS.get(name) if name else None
        if p is not None and await p.is_available():
            out[f] = name  # type: ignore[assignment]
            continue
        if not probed:
            fallback = await first_available()
            probed = True
        if fallback is not None:
            out[f] = fallback
            auto = True
    if fallback is not None and not any(saved.get(f) for f in _FEATURES):
        for f in _FEATURES:
            secrets.set_feature_provider(f, fallback)
        logger.info("llm: auto-selected shared provider %s", fallback)
        auto = False
    return out, auto


async def run_llm(
    feature: Feature,
    user_prompt: str,
    *,
    system_prompt: Optional[str] = None,
    attachments: Optional[list[str]] = None,
    timeout: float = 90.0,
) -> str:
    """Feature-routed LLM dispatch.

    Resolution chain:
      1. Look up the configured provider for ``feature`` in
         ``~/.flowboard/secrets.json``. No defaults — if the user hasn't
         picked one yet, raise loud so the UI's forced-setup gate
         intercepts before the call lands.
      2. Vision capability gate — if ``attachments`` is non-empty and the
         provider declares ``supports_vision = False``, raise immediately
         (no model call). Defense in depth alongside the per-provider
         attachment-rejection inside ``run()``.
      3. Availability gate — if the provider's CLI is missing or its API
         key isn't configured, raise immediately so the caller doesn't
         eat a longer subprocess / HTTP timeout.
      4. Dispatch.
    """
    config, _auto = await effective_providers()
    provider_name = config.get(feature)
    if provider_name is None:
        raise LLMError(
            f"No AI provider available for {feature}; "
            f"ask an admin to connect one in Settings → AI Providers."
        )
    provider = _PROVIDERS.get(provider_name)
    if provider is None:
        raise LLMError(
            f"Unknown provider {provider_name!r} configured for {feature}; "
            f"reconfigure in Settings → AI Providers."
        )

    if attachments and not provider.supports_vision:
        raise LLMError(
            f"{provider_name} doesn't support vision; "
            f"reconfigure Vision provider in Settings → AI Providers."
        )

    from flowboard.services import llm_queue

    if provider_name == "claude" and llm_queue.enabled():
        # Owner 11/12: Claude runs on the main PC (Orca's subscription), not in the container.
        tok = llm_queue.FEATURE.set(feature)
        try:
            return await provider.run(user_prompt, system_prompt=system_prompt, attachments=attachments,
                                      timeout=timeout)
        finally:
            llm_queue.FEATURE.reset(tok)

    if not await provider.is_available():
        raise LLMError(
            f"{provider_name} is not configured "
            f"(CLI missing or API key not set); "
            f"reconfigure in Settings → AI Providers."
        )

    logger.info(
        "llm: provider=%s feature=%s attachments=%d",
        provider_name, feature, len(attachments) if attachments else 0,
    )
    return await provider.run(
        user_prompt,
        system_prompt=system_prompt,
        attachments=attachments,
        timeout=timeout,
    )
