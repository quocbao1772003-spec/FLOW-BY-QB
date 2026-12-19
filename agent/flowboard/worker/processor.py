"""In-process worker that drains queued generation requests.

Scope for Run 3 (Phase 2 bridge): a single handler type `"proxy"` that
forwards `params = {url, method?, headers?, body?}` through the extension
via ``flow_client.api_request``. Further types (gen_image, gen_video,
upload_image, etc.) land in later runs once the full Flow protocol + captcha
round-trip is ported.
"""
from __future__ import annotations

import asyncio
import contextlib
import contextvars
import logging
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable, Optional

from flowboard.db import get_session
from flowboard.db.models import Request
from flowboard.services import media as media_service
from flowboard.services.flow_client import flow_client
from flowboard.services.flow_sdk import get_flow_sdk

logger = logging.getLogger(__name__)


# type → coroutine(params) → (result_dict, error_or_None)
Handler = Callable[[dict], Awaitable[tuple[dict, Optional[str]]]]


_ALLOWED_URL_PREFIXES: tuple[str, ...] = (
    "https://aisandbox-pa.googleapis.com/",
)


async def _handle_proxy(params: dict) -> tuple[dict, Optional[str]]:
    url = params.get("url")
    method = params.get("method", "POST")
    if not isinstance(url, str) or not url:
        return {}, "missing_url"
    # Defense-in-depth: refuse to proxy URLs outside the expected allowlist
    # even if the extension's own check was somehow bypassed.
    if not any(url.startswith(p) for p in _ALLOWED_URL_PREFIXES):
        return {}, "url_not_allowed"
    resp = await flow_client.api_request(
        url=url,
        method=method,
        headers=params.get("headers") or {},
        body=params.get("body"),
    )
    if not isinstance(resp, dict):
        return {"value": resp}, None
    if resp.get("error"):
        return resp, str(resp["error"])[:200]
    status = resp.get("status")
    if isinstance(status, int) and status >= 400:
        return resp, f"API_{status}"
    return resp, None


# ── stale reference recovery ──────────────────────────────────────────────
# Flow answers a generate whose reference image it can no longer see with
# boq status 5 (NOT_FOUND) and no media — surfaced here as
# `BOQ_RPC_5_NOT_FOUND …` (new extension) or as a raw
# `["wrb.fr","ogiZ0b",null,null,null,[5],…]` head inside BOQ_NO_MEDIA_URL
# (older extension). The board still holds the dead id, so every retry fails
# the same way. Recovery: re-upload the refs from the local cache under the
# project and try once more.
_NOT_FOUND_MARKERS = (
    "RPC_5_NOT_FOUND",
    "Requested entity was not found",
)


def _is_ref_not_found(err: Optional[str]) -> bool:
    if not isinstance(err, str) or not err:
        return False
    if any(m in err for m in _NOT_FOUND_MARKERS):
        return True
    # Raw boq envelope: wrb.fr frame with a null payload and status [5].
    return '"wrb.fr"' in err and ",null,[5]," in err.replace(" ", "")


async def _with_ref_recovery(
    project_id: str,
    ref_ids: list[str],
    dispatch: Callable[[list[str]], Awaitable[dict]],
    initial_refs: Optional[list[str]] = None,
) -> dict:
    """Run ``dispatch(refs)``; on a NOT_FOUND failure re-upload ``ref_ids``
    under the project and dispatch once more with the fresh ids."""
    from flowboard.services.media_project_sync import force_reupload, substitute_cached

    if not ref_ids:
        return await dispatch([])
    first_try = initial_refs if initial_refs is not None else substitute_cached(ref_ids, project_id)
    resp = await dispatch(first_try)
    if not _is_ref_not_found(resp.get("error")):
        return resp
    logger.warning(
        "Flow could not find a reference image (%s) — re-uploading %d ref(s) to project %s",
        str(resp.get("error"))[:120], len(ref_ids), project_id,
    )
    new_ids, failures = await force_reupload(ref_ids, project_id)
    if failures:
        detail = "; ".join(f"{m[:8]}: {e}" for m, e in failures)[:150]
        resp = dict(resp)
        resp["error"] = f"REF_NOT_FOUND_REUPLOAD_FAILED ({detail}) — {resp.get('error')}"
        return resp
    retry = await dispatch(new_ids)
    if retry.get("error"):
        retry = dict(retry)
        retry["error"] = f"{retry['error']} (still failing after re-uploading refs)"
    return retry


async def _handle_create_project(params: dict) -> tuple[dict, Optional[str]]:
    name = params.get("name") or params.get("title") or "Untitled"
    if not isinstance(name, str) or not name.strip():
        return {}, "missing_name"
    tool = params.get("tool", "PINHOLE")
    resp = await get_flow_sdk().create_project(name.strip(), tool)
    if resp.get("error"):
        return resp, str(resp["error"])[:200]
    return resp, None


# One Flow project per Google account per app session for image generation.
_image_sessions: dict[str, str] = {}
# Per account, so accounts serving different users don't wait on each other.
_image_session_locks: dict[str, asyncio.Lock] = {}


def reset_image_project_session(keep_saved: bool = False) -> None:
    """Start a new image session. ``keep_saved`` (server start) keeps the
    project remembered on disk so a restart reuses it instead of creating one
    more "Flowboard Session" project (and one more Flow tab)."""
    _image_sessions.clear()
    _image_session_locks.clear()
    if not keep_saved:
        try:
            _session_file().unlink(missing_ok=True)
        except Exception:  # noqa: BLE001
            logger.exception("could not clear saved image session project")


# Owner 11/12: every server restart used to create a new "Flowboard Session"
# project, and the extension opened one more Flow tab per project. Remember the
# session project per account on disk and reuse it across restarts.
def _session_file():
    from flowboard.config import STORAGE_DIR

    return STORAGE_DIR / "image_session_projects.json"


def _load_session_project(account: str) -> Optional[str]:
    import json

    try:
        data = json.loads(_session_file().read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - missing/corrupt file = no saved project
        return None
    pid = data.get(account) if isinstance(data, dict) else None
    return pid if isinstance(pid, str) else None


def _save_session_project(account: str, project_id: Optional[str]) -> None:
    import json

    try:
        f = _session_file()
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                data = {}
        except Exception:  # noqa: BLE001
            data = {}
        if project_id:
            data[account] = project_id
        else:
            data.pop(account, None)
        f.write_text(json.dumps(data, indent=1), encoding="utf-8")
    except Exception:  # noqa: BLE001 - best effort, falls back to per-session
        logger.exception("could not save image session project")


def _forget_if_project_gone(project_id: str, error: Any) -> None:
    e = str(error).lower()
    if "project" in e and ("not_found" in e or "not found" in e or "permission" in e):
        forget_image_session_project(project_id)


def forget_image_session_project(project_id: str) -> None:
    """Drop a saved session project Flow no longer accepts (deleted/foreign),
    so the next image creates a fresh one instead of failing forever."""
    for acc, pid in list(_image_sessions.items()):
        if pid == project_id:
            _image_sessions.pop(acc, None)
            _save_session_project(acc, None)


async def _new_image_project(ref_ids: list[str]) -> dict:
    """Create lazily once per app session and account; sync references into
    that project (re-uploading from the local cache when they live in another
    project or another account)."""
    from flowboard.services import account_projects
    from flowboard.services.flow_sdk import is_valid_project_id
    from flowboard.services.media_project_sync import ensure_media_ids_in_project

    account = account_projects.current_account() or "_"
    async with _image_session_locks.setdefault(account, asyncio.Lock()):
        project_id = _image_sessions.get(account)
        if project_id is None:
            saved = _load_session_project(account)
            if saved and is_valid_project_id(saved) and account_projects.project_usable(
                    saved, None if account == "_" else account):
                project_id = _image_sessions[account] = saved
        if project_id is None:
            created = await get_flow_sdk().create_project(
                "Flowboard Session " + datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                "PINHOLE",
            )
            project_id = created.get("project_id")
            if created.get("error") or not isinstance(project_id, str) or not is_valid_project_id(project_id):
                return {"error": "NEW_IMAGE_PROJECT_FAILED: " + str(created.get("error") or "invalid_project_id"), "raw": created}
            _image_sessions[account] = project_id
            _save_session_project(account, project_id)
            account_projects.record_project(project_id, None if account == "_" else account)
    synced, failures = await ensure_media_ids_in_project(ref_ids, project_id)
    if failures or len(synced) != len(ref_ids):
        return {"project_id": project_id, "sync_failures": failures,
                "error": "NEW_IMAGE_PROJECT_REF_SYNC_FAILED: " + str(failures)[:150]}
    return {"project_id": project_id, "ref_media_ids": synced}


async def _project_for_this_account(params: dict, project_id: str) -> tuple[str, Optional[str]]:
    """Video jobs arrive with the board's project id from the UI. If that
    project belongs to another Google account than the one this job runs on,
    switch to (or create) the board's project for this account."""
    from flowboard.db.models import Node
    from flowboard.services import account_projects

    if account_projects.project_usable(project_id):
        return project_id, None
    node_id = params.get("__node_id")
    board_id = None
    if isinstance(node_id, int):
        with get_session() as s:
            node = s.get(Node, node_id)
            board_id = node.board_id if node else None
    if board_id is None:
        return project_id, None
    try:
        pid, _ = await account_projects.ensure_board_project(board_id)
        return pid, None
    except Exception as exc:  # noqa: BLE001
        return project_id, f"account_project_failed: {exc}"[:200]


async def _media_for_project(media_ids: list[str], project_id: str) -> tuple[list[str], Optional[str]]:
    """Make start images from another account usable in ``project_id``."""
    from flowboard.services import account_projects
    from flowboard.services.media_project_sync import ensure_media_ids_in_project

    if all(account_projects.media_usable(m) for m in media_ids):
        return media_ids, None
    synced, failures = await ensure_media_ids_in_project(media_ids, project_id)
    if failures or len(synced) != len(media_ids):
        return media_ids, "START_IMAGE_SYNC_FAILED: " + str(failures)[:150]
    return synced, None


def _is_openai(params: dict) -> bool:
    from flowboard.services import openai_image

    return openai_image.is_openai_model(params.get("image_model"))


# ── Owner 10/12: random 30–60 s gap between two image commands on one account ──
# Never fire image generations back to back at the same Google account: each
# send waits until a random 30–60 s (e.g. 31, 47, 59 s) has passed since the
# previous send on that account. Covers every path (queue, Kanban "Tạo ảnh mẫu",
# product sets, MCP generate_image, Thẻ mới) since they all dispatch here.
IMAGE_GAP_RANGE: tuple[float, float] = (30.0, 60.0)
_last_image_send: dict[str, float] = {}
_image_pace_locks: dict[str, asyncio.Lock] = {}


def _pace_key() -> str:
    from flowboard.services.flow_client import account_pool
    try:
        return account_pool.key_of(account_pool.current()) or "default"
    except Exception:  # noqa: BLE001
        return "default"


async def _pace_image_send(kind: str) -> None:
    import random

    key = _pace_key()
    lock = _image_pace_locks.setdefault(key, asyncio.Lock())
    async with lock:
        lo, hi = IMAGE_GAP_RANGE
        gap = round(random.uniform(lo, hi), 1) if hi > 0 else 0.0
        last = _last_image_send.get(key)
        wait = max(0.0, (last + gap) - time.monotonic()) if last is not None else 0.0
        if wait > 0:
            logger.info("FLOW_PACE account=%s %s chờ %.1fs (giãn cách %.1fs)", key, kind, wait, gap)
            await asyncio.sleep(wait)
        now = time.monotonic()
        since = (now - last) if last is not None else None
        _last_image_send[key] = now
        logger.info(
            "FLOW_PACE account=%s %s gửi lệnh lúc %s (cách lệnh trước %s)", key, kind,
            datetime.now(timezone.utc).astimezone(timezone(timedelta(hours=7))).strftime("%H:%M:%S"),
            f"{since:.1f}s" if since is not None else "lệnh đầu",
        )


async def _handle_gen_image(params: dict) -> tuple[dict, Optional[str]]:
    prompt = params.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        return {}, "missing_prompt"
    if _is_openai(params):
        # Official OpenAI Image API — straight from the server, no Flow tab.
        from flowboard.services import openai_image

        raw = params.get("ref_media_ids")
        if not isinstance(raw, list):
            raw = params.get("character_media_ids")
        return await openai_image.run({**params, "ref_media_ids": raw or []})
    aspect = params.get("aspect_ratio") or "IMAGE_ASPECT_RATIO_LANDSCAPE"
    # Tier resolution: caller-stamped value first (set at dispatch time),
    # then the live value from `flow_client` (resolved authoritatively
    # via /v1/credits on token capture). NO silent default — if both
    # are absent we fail loud with `paygate_tier_unknown`. The old
    # behaviour (default `PAYGATE_TIER_ONE`) silently downgraded Ultra
    # users to Pro and stamped the wrong tier into request.params, which
    # then fed back through `_last_observed_paygate_tier_from_db()` and
    # corrupted /api/auth/me responses for the rest of the session.
    tier = params.get("paygate_tier") or flow_client.paygate_tier
    if tier is None:
        return {}, "paygate_tier_unknown"
    # `ref_media_ids` is the broader name (any upstream image / character /
    # visual_asset feeds in as IMAGE_INPUT_TYPE_REFERENCE). Older callers used
    # `character_media_ids` — accept both.
    raw_ref_ids = params.get("ref_media_ids")
    if not isinstance(raw_ref_ids, list):
        raw_ref_ids = params.get("character_media_ids")
    ref_media_ids: Optional[list[str]] = None
    if isinstance(raw_ref_ids, list):
        cleaned = [m for m in raw_ref_ids if isinstance(m, str) and m]
        ref_media_ids = cleaned or None
    raw_count = params.get("variant_count")
    variant_count = 1
    if isinstance(raw_count, int) and raw_count > 0:
        variant_count = raw_count
    # Per-variant prompts (optional). When provided, each variant gets its
    # own text — used by auto-prompt batch mode so variants don't collapse
    # to the same stance.
    raw_prompts = params.get("prompts")
    per_variant_prompts: Optional[list[str]] = None
    if isinstance(raw_prompts, list):
        cleaned = [p for p in raw_prompts if isinstance(p, str) and p.strip()]
        per_variant_prompts = cleaned or None
    image_model = params.get("image_model")
    if not isinstance(image_model, str) or not image_model.strip():
        image_model = None
    prepared = await _new_image_project(ref_media_ids or [])
    if prepared.get("error"):
        return prepared, str(prepared["error"])[:200]
    project_id = prepared["project_id"]
    async def _dispatch(refs: list[str]) -> dict:
        await _pace_image_send("gen_image")
        return await get_flow_sdk().gen_image(
            prompt=prompt.strip(),
            project_id=project_id,
            aspect_ratio=aspect,
            paygate_tier=tier,
            ref_media_ids=refs or None,
            variant_count=variant_count,
            prompts=per_variant_prompts,
            image_model=image_model,
            image_resolution=params.get("image_resolution"),
            thinking_level=params.get("thinking_level"),
            strict_model=bool(params.get("strict_model")),
        )

    # Keep original IDs for recovery: the synced IDs have no local files.
    # _with_ref_recovery resolves the project mapping before dispatching.
    resp = await _with_ref_recovery(
        project_id, ref_media_ids or [], _dispatch, prepared["ref_media_ids"]
    )
    resp["project_id"] = project_id
    if resp.get("error"):
        _forget_if_project_gone(project_id, resp["error"])
        return resp, str(resp["error"])[:200]
    # Flow returns signed fifeUrls directly in the response — persist them
    # immediately so `/media/:id` can serve bytes without any extra round-trip.
    entries_with_urls = [
        e for e in (resp.get("media_entries") or []) if isinstance(e, dict) and e.get("url")
    ]
    if entries_with_urls:
        try:
            media_service.ingest_urls(entries_with_urls)
        except Exception:  # noqa: BLE001
            logger.exception("auto-ingest from gen_image response failed")
    return resp, None


# Video polling knobs — overridable in tests. 15-minute hard deadline
# (90 cycles × 10s). Omni Flash (and longer Veo clips) routinely render for
# 6–10+ minutes server-side, so the previous 5-minute budget timed out on
# videos that Google was still producing (the batch was already accepted +
# credits charged — we just gave up polling too early). When the budget runs
# out without all ops finishing the handler returns the
# ``timeout_waiting_video`` sentinel and the worker stamps the row as
# ``status='timeout'`` (distinct from ``failed``) so the UI can render it as a
# soft auto-cancel rather than a generation error.
VIDEO_POLL_INTERVAL_S = 10.0
VIDEO_POLL_MAX_CYCLES = 90


def _is_request_canceled(rid: Optional[int]) -> bool:
    """Return True iff the cancel endpoint flipped this row to canceled.

    Long-running handlers call this between polls so a user-initiated
    cancel takes effect mid-flight (we can't abort the Flow HTTP calls
    themselves, but we can stop polling and let _process_one keep the
    canceled status intact).
    """
    if not isinstance(rid, int):
        return False
    with get_session() as s:
        req = s.get(Request, rid)
        if req is None:
            return True
        return req.status == "canceled"


async def _handle_gen_video(params: dict) -> tuple[dict, Optional[str]]:
    from flowboard.services.flow_sdk import is_valid_project_id

    prompt = params.get("prompt")
    project_id = params.get("project_id")
    start_media_id = params.get("start_media_id") or params.get("startMediaId")
    raw_starts = params.get("start_media_ids")
    start_media_ids: Optional[list[str]] = None
    if isinstance(raw_starts, list):
        cleaned = [m for m in raw_starts if isinstance(m, str) and m.strip()]
        start_media_ids = [m.strip() for m in cleaned] or None

    if not isinstance(prompt, str) or not prompt.strip():
        return {}, "missing_prompt"
    if not isinstance(project_id, str) or not project_id.strip():
        return {}, "missing_project_id"
    project_id = project_id.strip()
    if not is_valid_project_id(project_id):
        return {}, "invalid_project_id"
    # Either a single start_media_id OR a non-empty start_media_ids list.
    if start_media_ids is None and (
        not isinstance(start_media_id, str) or not start_media_id.strip()
    ):
        return {}, "missing_start_media_id"
    aspect = params.get("aspect_ratio") or "VIDEO_ASPECT_RATIO_LANDSCAPE"
    # Tier resolution — see the matching block in _handle_gen_image for
    # the rationale. No silent default; missing tier is a hard error so
    # we never dispatch an Ultra user's video at the Pro checkpoint.
    tier = params.get("paygate_tier") or flow_client.paygate_tier
    if tier is None:
        return {}, "paygate_tier_unknown"
    video_quality = params.get("video_quality")
    if not isinstance(video_quality, str) or not video_quality.strip():
        video_quality = None

    project_id, perr = await _project_for_this_account(params, project_id)
    if perr:
        return {}, perr
    single = start_media_id.strip() if isinstance(start_media_id, str) and start_media_id.strip() else None
    starts, serr = await _media_for_project(start_media_ids or ([single] if single else []), project_id)
    if serr:
        return {}, serr
    if start_media_ids:
        start_media_ids = starts
    else:
        single = starts[0] if starts else single

    sdk = get_flow_sdk()
    dispatch = await sdk.gen_video(
        prompt=prompt.strip(),
        project_id=project_id,
        start_media_id=single,
        start_media_ids=start_media_ids,
        aspect_ratio=aspect,
        paygate_tier=tier,
        video_quality=video_quality,
    )
    if dispatch.get("error"):
        return dispatch, str(dispatch["error"])[:200]
    release_account_lock()

    op_names = dispatch.get("operation_names") or []
    if not op_names:
        return dispatch, "no_operations_returned"
    # NEW low-priority models return workflows (`{name, primary_media_id}`)
    # instead of operations; the SDK surfaces them on `dispatch["workflows"]`
    # so we can route the poll to /v1/media/<id> instead of batchCheckAsync.
    workflows = dispatch.get("workflows") or None

    poll_attempts = 0
    last_poll: dict = {}
    done_by_name: dict[str, bool] = {name: False for name in op_names}
    entry_by_name: dict[str, dict] = {}
    op_errors: dict[str, str] = {}
    rid = params.get("__request_id")

    # Per-op resolution: each operation in the batch resolves
    # independently (success, content-filter rejection, or timeout). We
    # used to break the whole loop on the first per-op error, which
    # collapsed a 4-variant gen into a hard failure even when 3/4 clips
    # had already rendered. Now we let every op terminate on its own
    # and aggregate the outcome at the end so partial batches still
    # surface the variants that did succeed.
    while (
        poll_attempts < VIDEO_POLL_MAX_CYCLES
        and not all(done_by_name.values())
    ):
        await asyncio.sleep(VIDEO_POLL_INTERVAL_S)
        poll_attempts += 1
        if _is_request_canceled(rid):
            # User canceled mid-poll. Bail with the special error code
            # so _process_one knows to leave the row's canceled status
            # intact (the cancel endpoint already stamped finished_at +
            # error='canceled'). Any partial state we collected is
            # preserved on `result` for the detail viewer.
            return (
                {
                    "raw_dispatch": dispatch,
                    "last_poll": last_poll,
                    "operation_names": op_names,
                    "done": done_by_name,
                    "canceled": True,
                },
                "canceled",
            )
        last_poll = await sdk.check_async(op_names, workflows=workflows)
        if last_poll.get("error"):
            continue
        for op in last_poll.get("operations") or []:
            if not isinstance(op, dict):
                continue
            name = op.get("name")
            if not isinstance(name, str) or done_by_name.get(name, False):
                continue
            # Per-op terminal failure (e.g. content filter
            # PUBLIC_ERROR_UNSAFE_GENERATION / PUBLIC_ERROR_AUDIO_FILTERED).
            # Mark this op resolved-with-error and keep polling the rest.
            err = op.get("error")
            if isinstance(err, str) and err:
                done_by_name[name] = True
                op_errors[name] = err
                continue
            if op.get("done"):
                done_by_name[name] = True
                # Each op is expected to yield exactly one media entry
                # on success; capture the first valid one.
                for e in op.get("media_entries") or []:
                    if isinstance(e, dict) and e.get("media_id"):
                        entry_by_name[name] = e
                        break

    # Slots still unresolved after the max cycles — record as timeout
    # so the partial summary names them alongside any filter failures.
    for name in op_names:
        if not done_by_name.get(name) and name not in op_errors:
            op_errors[name] = "timeout_waiting_video"

    # Build positional outcome aligned to dispatch order. Slot i in
    # `media_ids` corresponds to slot i in the original
    # `start_media_ids` array, so the frontend can keep upstream-image
    # variant ↔ video-variant alignment even when middle slots fail.
    # `slot_errors` mirrors the same indexing — `None` for succeeded
    # slots, error code for blocked ones — so the detail viewer can
    # render the exact filter reason on the blocked tile without
    # having to know the internal Flow op-name keys.
    positional_ids: list[Optional[str]] = []
    slot_errors: list[Optional[str]] = []
    succeeded_entries: list[dict] = []
    for name in op_names:
        e = entry_by_name.get(name)
        if isinstance(e, dict) and isinstance(e.get("media_id"), str):
            positional_ids.append(e["media_id"])
            succeeded_entries.append(e)
            slot_errors.append(None)
        else:
            positional_ids.append(None)
            slot_errors.append(op_errors.get(name))

    success_count = sum(1 for x in positional_ids if x)
    total = len(op_names)

    if success_count == 0:
        # No op produced a clip — surface the first error verbatim.
        # When all errors are "timeout_waiting_video" this matches the
        # legacy single-op timeout contract; tests rely on it.
        first_err = next(iter(op_errors.values()), "timeout_waiting_video")
        return (
            {
                "raw_dispatch": dispatch,
                "last_poll": last_poll,
                "operation_names": op_names,
                "done": done_by_name,
                "op_errors": op_errors,
            },
            first_err,
        )

    # ≥1 op succeeded — ingest only the bytes we actually have.
    entries_with_urls = [
        e for e in succeeded_entries if isinstance(e, dict) and e.get("url")
    ]
    if entries_with_urls:
        try:
            media_service.ingest_urls(entries_with_urls)
        except Exception:  # noqa: BLE001
            logger.exception("auto-ingest from gen_video response failed")
    # Workflow-mode (Low Priority) deliveries arrive inline as base64 MP4
    # bytes on the `/v1/media/<id>` poll — there is no GCS URL to chase.
    # Plant the bytes in the local cache directly so the `/media/<id>` route
    # serves them like any URL-backed asset.
    for entry in succeeded_entries:
        if not isinstance(entry, dict):
            continue
        encoded = entry.get("encoded_video")
        mid = entry.get("media_id")
        if not isinstance(encoded, str) or not isinstance(mid, str):
            continue
        try:
            import base64 as _b64
            media_service.ingest_inline_bytes(
                mid, _b64.b64decode(encoded, validate=False),
                kind="video", mime="video/mp4",
            )
        except Exception:  # noqa: BLE001
            logger.exception("inline ingest from workflow-mode poll failed for %s", mid)

    partial_error: Optional[str] = None
    if op_errors:
        # De-dup distinct error codes for a compact one-line summary
        # (e.g. "1/4 variants blocked: PUBLIC_ERROR_UNSAFE_GENERATION").
        unique_errs = sorted({err for err in op_errors.values()})
        partial_error = (
            f"{len(op_errors)}/{total} variants blocked: {', '.join(unique_errs)}"
        )

    return (
        {
            "raw_dispatch": dispatch,
            "last_poll": last_poll,
            "operation_names": op_names,
            "media_ids": positional_ids,
            "media_entries": succeeded_entries,
            "op_errors": op_errors,
            "slot_errors": slot_errors,
            "partial_error": partial_error,
        },
        None,
    )


async def _handle_edit_image(params: dict) -> tuple[dict, Optional[str]]:
    prompt = params.get("prompt")
    source_media_id = params.get("source_media_id") or params.get("sourceMediaId")
    if not isinstance(prompt, str) or not prompt.strip():
        return {}, "missing_prompt"
    if not isinstance(source_media_id, str) or not source_media_id.strip():
        return {}, "missing_source_media_id"
    if _is_openai(params):
        from flowboard.services import openai_image

        return await openai_image.run(params, edit_source=source_media_id.strip())
    aspect = params.get("aspect_ratio") or "IMAGE_ASPECT_RATIO_LANDSCAPE"
    # Tier resolution — see _handle_gen_image for rationale. Fail loud,
    # no silent fallback to Pro.
    tier = params.get("paygate_tier") or flow_client.paygate_tier
    if tier is None:
        return {}, "paygate_tier_unknown"
    raw_refs = params.get("ref_media_ids")
    ref_ids: Optional[list[str]] = None
    if isinstance(raw_refs, list):
        cleaned = [m for m in raw_refs if isinstance(m, str) and m]
        ref_ids = cleaned or None
    image_model = params.get("image_model")
    if not isinstance(image_model, str) or not image_model.strip():
        image_model = None

    prepared = await _new_image_project([source_media_id.strip(), *(ref_ids or [])])
    if prepared.get("error"):
        return prepared, str(prepared["error"])[:200]
    project_id = prepared["project_id"]

    # The source image is a reference too as far as Flow's lookup goes, so
    # it rides along in the recovery list (first slot) and is split back out.
    async def _dispatch(refs: list[str]) -> dict:
        await _pace_image_send("edit_image")
        return await get_flow_sdk().edit_image(
            prompt=prompt.strip(),
            project_id=project_id,
            source_media_id=refs[0],
            ref_media_ids=refs[1:] or None,
            aspect_ratio=aspect,
            paygate_tier=tier,
            image_model=image_model,
            image_resolution=params.get("image_resolution"),
            thinking_level=params.get("thinking_level"),
            strict_model=bool(params.get("strict_model")),
        )

    resp = await _with_ref_recovery(
        project_id, [source_media_id.strip(), *(ref_ids or [])], _dispatch,
        prepared["ref_media_ids"],
    )
    resp["project_id"] = project_id
    if resp.get("error"):
        return resp, str(resp["error"])[:200]
    entries_with_urls = [
        e for e in (resp.get("media_entries") or []) if isinstance(e, dict) and e.get("url")
    ]
    if entries_with_urls:
        try:
            media_service.ingest_urls(entries_with_urls)
        except Exception:  # noqa: BLE001
            logger.exception("auto-ingest from edit_image response failed")
    return resp, None



# ── Omni Flash r2v ────────────────────────────────────────────────────────
# Variable-duration video model with a distinct endpoint + body shape from
# Veo i2v. See agent/flowboard/services/flow_sdk.py::gen_video_omni for the
# request assembly. Single operation per request (no multi-source batching
# like Veo's start_media_ids), so the polling logic collapses to a single
# op + first-error-wins, simpler than _handle_gen_video.

async def _handle_gen_video_omni(params: dict) -> tuple[dict, Optional[str]]:
    from flowboard.services.flow_sdk import is_valid_project_id
    from flowboard.services.media_project_sync import (
        MediaSyncError,
        ensure_media_ids_in_project,
    )

    prompt = params.get("prompt")
    project_id = params.get("project_id")
    raw_refs = params.get("ref_media_ids")
    if not isinstance(raw_refs, list):
        # Also accept the legacy single-source field for symmetry with
        # Veo's start_media_id, so the same upstream-walk on the frontend
        # works without a special-case.
        raw_refs = (
            [params.get("start_media_id")]
            if isinstance(params.get("start_media_id"), str)
            else []
        )
    ref_media_ids = [m for m in raw_refs if isinstance(m, str) and m.strip()]
    duration_s = params.get("duration_s")

    if not isinstance(prompt, str) or not prompt.strip():
        return {}, "missing_prompt"
    if not isinstance(project_id, str) or not project_id.strip():
        return {}, "missing_project_id"
    project_id = project_id.strip()
    if not is_valid_project_id(project_id):
        return {}, "invalid_project_id"
    if not ref_media_ids:
        return {}, "missing_ref_media_ids"
    if not isinstance(duration_s, int) or duration_s not in (4, 6, 8, 10):
        return {}, "invalid_duration_s"
    aspect = params.get("aspect_ratio") or "VIDEO_ASPECT_RATIO_PORTRAIT"
    tier = params.get("paygate_tier") or flow_client.paygate_tier
    if tier is None:
        return {}, "paygate_tier_unknown"

    project_id, perr = await _project_for_this_account(params, project_id)
    if perr:
        return {}, perr

    # ── Cross-project ref sync ────────────────────────────────────────
    # Flow scopes mediaIds to the project they were uploaded in. When
    # the user references media generated under another board's project
    # (the cross-board Reference library case), Flow returns 404 because
    # the asset is unknown in this project. Re-upload bytes from the
    # local cache and substitute the project-local id before dispatch.
    # First sync hits the Flow upload endpoint per ref; subsequent
    # syncs use the MediaProjectMapping cache and are free.
    try:
        synced_refs, sync_failures = await ensure_media_ids_in_project(
            ref_media_ids, project_id
        )
    except MediaSyncError as exc:
        return {}, f"sync_failed: {exc}"[:200]
    if not synced_refs:
        # Every ref failed to sync — surface the first reason.
        first = sync_failures[0][1] if sync_failures else "no_refs_synced"
        return (
            {"sync_failures": sync_failures},
            f"sync_failed: {first}"[:200],
        )
    if sync_failures:
        # Partial sync — log; proceed with the refs that worked.
        logger.warning(
            "gen_video_omni: %d ref(s) failed to sync, proceeding with %d",
            len(sync_failures), len(synced_refs),
        )

    sdk = get_flow_sdk()
    dispatch = await sdk.gen_video_omni(
        prompt=prompt.strip(),
        project_id=project_id,
        ref_media_ids=synced_refs,
        duration_s=duration_s,
        aspect_ratio=aspect,
        paygate_tier=tier,
    )
    if dispatch.get("error"):
        return dispatch, str(dispatch["error"])[:200]
    release_account_lock()

    op_names = dispatch.get("operation_names") or []
    if not op_names:
        return dispatch, "no_operations_returned"
    workflows = dispatch.get("workflows") or None

    poll_attempts = 0
    last_poll: dict = {}
    done_by_name: dict[str, bool] = {name: False for name in op_names}
    entry_by_name: dict[str, dict] = {}
    op_errors: dict[str, str] = {}
    rid = params.get("__request_id")

    while (
        poll_attempts < VIDEO_POLL_MAX_CYCLES
        and not all(done_by_name.values())
    ):
        await asyncio.sleep(VIDEO_POLL_INTERVAL_S)
        poll_attempts += 1
        if _is_request_canceled(rid):
            return (
                {
                    "raw_dispatch": dispatch,
                    "last_poll": last_poll,
                    "operation_names": op_names,
                    "done": done_by_name,
                    "canceled": True,
                },
                "canceled",
            )
        last_poll = await sdk.check_async(op_names, workflows=workflows)
        if last_poll.get("error"):
            continue
        for op in last_poll.get("operations") or []:
            if not isinstance(op, dict):
                continue
            name = op.get("name")
            if not isinstance(name, str) or done_by_name.get(name, False):
                continue
            err = op.get("error")
            if isinstance(err, str) and err:
                done_by_name[name] = True
                op_errors[name] = err
                continue
            if op.get("done"):
                done_by_name[name] = True
                for e in op.get("media_entries") or []:
                    if isinstance(e, dict) and e.get("media_id"):
                        entry_by_name[name] = e
                        break

    for name in op_names:
        if not done_by_name.get(name) and name not in op_errors:
            op_errors[name] = "timeout_waiting_video"

    positional_ids: list[Optional[str]] = []
    slot_errors: list[Optional[str]] = []
    succeeded_entries: list[dict] = []
    for name in op_names:
        e = entry_by_name.get(name)
        if isinstance(e, dict) and isinstance(e.get("media_id"), str):
            positional_ids.append(e["media_id"])
            succeeded_entries.append(e)
            slot_errors.append(None)
        else:
            positional_ids.append(None)
            slot_errors.append(op_errors.get(name))

    if not any(positional_ids):
        first_err = next(iter(op_errors.values()), "timeout_waiting_video")
        return (
            {
                "raw_dispatch": dispatch,
                "last_poll": last_poll,
                "operation_names": op_names,
                "done": done_by_name,
                "op_errors": op_errors,
            },
            first_err,
        )

    entries_with_urls = [
        e for e in succeeded_entries if isinstance(e, dict) and e.get("url")
    ]
    if entries_with_urls:
        try:
            media_service.ingest_urls(entries_with_urls)
        except Exception:  # noqa: BLE001
            logger.exception("auto-ingest from gen_video_omni response failed")
    # Omni Flash uses workflow-mode polling: Flow delivers the rendered MP4
    # inline as base64 on `/v1/media/<id>` with no signed GCS URL. Plant the
    # bytes in the local cache so `/media/<id>` can serve them.
    for entry in succeeded_entries:
        if not isinstance(entry, dict):
            continue
        encoded = entry.get("encoded_video")
        mid = entry.get("media_id")
        if not isinstance(encoded, str) or not isinstance(mid, str):
            continue
        try:
            import base64 as _b64
            media_service.ingest_inline_bytes(
                mid, _b64.b64decode(encoded, validate=False),
                kind="video", mime="video/mp4",
            )
        except Exception:  # noqa: BLE001
            logger.exception("inline ingest from omni workflow poll failed for %s", mid)

    return (
        {
            "raw_dispatch": dispatch,
            "last_poll": last_poll,
            "operation_names": op_names,
            "media_ids": positional_ids,
            "media_entries": succeeded_entries,
            "op_errors": op_errors,
            "slot_errors": slot_errors,
            "duration_s": duration_s,
        },
        None,
    )


def _music_canceled(rid: Optional[int]):
    def check() -> bool:
        if rid is None:
            return False
        with get_session() as s:
            req = s.get(Request, rid)
            return req is None or req.status == "canceled"
    return check


async def _handle_gen_music(params: dict) -> tuple[dict, Optional[str]]:
    """Flow Music song(s) via the extension; files land in storage/music/<rid>/."""
    from flowboard.config import STORAGE_DIR
    from flowboard.services import flow_music
    from flowboard.services.flow_client import account_pool

    if not str(params.get("sound_prompt") or "").strip():
        return {}, "invalid_params:sound_prompt"
    rid = params.get("__request_id")
    out_dir = STORAGE_DIR / "music" / str(rid or "adhoc")
    result, err = await flow_music.run_job(
        params, account_pool, out_dir, is_canceled=_music_canceled(rid),
    )
    result = dict(result)
    for t in result.get("takes") or []:
        t["files"] = {k: f"/api/music/media/{rid}/{v}" for k, v in (t.get("files") or {}).items()}
    # "Tách stems" option: split every finished take on the same account.
    # A stems failure never fails the song itself — it is reported per take.
    if not err and params.get("stems"):
        for i, t in enumerate(result.get("takes") or []):
            if not t.get("clip_id"):
                continue
            sp = {"clip_id": t["clip_id"], "account": result.get("account") or params.get("account")}
            try:
                sres, serr = await flow_music.run_stems(
                    sp, account_pool, out_dir / "stems" / str(i + 1))
            except Exception as e:  # noqa: BLE001
                sres, serr = {}, str(e)[:200]
            if serr:
                t["stems_error"] = sres.get("error_detail") or serr
            else:
                t["stems"] = {k: f"/api/music/media/{rid}/stems/{i + 1}/{v}"
                              for k, v in (sres.get("stems") or {}).items()}
    if result.get("account"):
        try:
            account_pool.note_music(result["account"], credits=result.get("credits_remaining"),
                                    session_ok=err != "no_session")
        except Exception:  # noqa: BLE001
            logger.exception("note_music failed")
    if err == "cancelled":
        err = "canceled"
    return result, err


async def _handle_stems_music(params: dict) -> tuple[dict, Optional[str]]:
    from flowboard.config import STORAGE_DIR
    from flowboard.services import flow_music
    from flowboard.services.flow_client import account_pool

    if not params.get("clip_id"):
        return {}, "invalid_params:clip_id"
    rid = params.get("__request_id")
    result, err = await flow_music.run_stems(params, account_pool, STORAGE_DIR / "music" / str(rid) / "stems")
    result = dict(result)
    result["stems"] = {k: f"/api/music/media/{rid}/stems/{v}" for k, v in (result.get("stems") or {}).items()}
    return result, err


def _video_ui_step_writer(rid: Optional[int]):
    def on_step(key: str, ok: Optional[bool]) -> None:
        if not isinstance(rid, int):
            return
        try:
            with get_session() as s:
                req = s.get(Request, rid)
                if req is None:
                    return
                p = dict(req.params or {})
                from flowboard.services.flow_video_ui import STEPS
                steps = [dict(x) for x in (p.get("steps") or [])] or [
                    {"key": k, "label": lbl, "at": None, "ok": None} for k, lbl in STEPS]
                now = datetime.now(timezone.utc).isoformat()
                idx = next((i for i, x in enumerate(steps) if x.get("key") == key), None)
                if idx is None:
                    return
                steps[idx].update({"at": now, "ok": True if ok is None else bool(ok)})
                for j in range(idx):
                    if steps[j].get("ok") is None:
                        steps[j].update({"at": now, "ok": True})
                p["steps"] = steps
                req.params = p
                s.add(req)
                s.commit()
        except Exception:  # noqa: BLE001
            logger.exception("video_ui step write failed")
    return on_step

async def _resolve_video_ui_image(si: dict) -> Optional[dict]:
    """start_image {media_id|node_id|url|b64} -> {b64,name} | {url,name}."""
    import base64
    from flowboard.db.models import Node
    from flowboard.services import media as media_service

    name = si.get("name")
    if si.get("b64"):
        return {"b64": si["b64"], "name": name}
    if si.get("url"):
        return {"url": si["url"], "name": name}
    media_id = si.get("media_id")
    if not media_id and si.get("node_id") is not None:
        with get_session() as s:
            node = s.get(Node, si["node_id"])
            data = (node.data or {}) if node else {}
        ids = [m for m in (data.get("mediaIds") or []) if m]
        media_id = data.get("mediaId") or (ids[0] if ids else None)
    if not media_id:
        return None
    media_id = media_service.normalize_media_id(media_id)
    path = media_service.cached_path(media_id)
    if path is None:
        got = await media_service.fetch_and_cache(media_id)
        path = got[2] if got else None
    if path is None:
        return None
    return {"b64": base64.b64encode(path.read_bytes()).decode(), "name": name or f"{media_id}{path.suffix}"}

async def _handle_gen_video_ui(params: dict) -> tuple[dict, Optional[str]]:
    """Flow Video via the signed-in Flow tab; mp4 lands in storage/video_ui/<rid>.mp4."""
    from flowboard.config import STORAGE_DIR
    from flowboard.services import flow_video_ui
    from flowboard.services.flow_client import account_pool

    if not str(params.get("prompt") or "").strip():
        return {}, "invalid_params:prompt"
    rid = params.get("__request_id")
    image = await _resolve_video_ui_image(params.get("start_image") or {})
    if image is None:
        return {"error_detail": "start image not found"}, "UI_NOT_FOUND"
    if not image.get("name"):
        image["name"] = flow_video_ui.safe_name(params.get("client_ref") or f"req{rid}") + ".png"
    job = dict(params)
    job["image"] = image
    if params.get("ref_images"):
        refs = []
        for i, ri in enumerate(params["ref_images"]):
            r = await _resolve_video_ui_image(ri or {})
            if r is None:
                return {"error_detail": f"ref image {i} not found"}, "UI_NOT_FOUND"
            r.setdefault("name", None)
            if not r.get("name"):
                r["name"] = flow_video_ui.safe_name(params.get("client_ref") or f"req{rid}") + f"-ref{i + 1}.png"
            refs.append(r)
        job["ref_images"] = refs
    result, err = await flow_video_ui.run_job(
        job, account_pool, STORAGE_DIR / "video_ui" / f"{rid or 'adhoc'}.mp4",
        on_step=_video_ui_step_writer(rid), is_canceled=_music_canceled(rid),
    )
    if not err and rid and isinstance(result, dict):
        _attach_video_ui_media(rid, None, result)
    return result, err

_DEFAULT_HANDLERS: dict[str, Handler] = {
    "gen_video_ui": _handle_gen_video_ui,
    "gen_music": _handle_gen_music,
    "stems_music": _handle_stems_music,
    "proxy": _handle_proxy,
    "create_project": _handle_create_project,
    "gen_image": _handle_gen_image,
    "gen_video": _handle_gen_video,
    "gen_video_omni": _handle_gen_video_omni,
    "edit_image": _handle_edit_image,
}


def _request_user(rid: int) -> Optional[int]:
    return _request_info(rid)[0]

def lane_for(req_type: Optional[str], params: Optional[dict]) -> Optional[str]:
    """Which account queue a job uses: "flow" (Flow API: images, Veo),
    "music" (Flow Music tab), "video_ui" (Flow video tab); None = no Google
    account involved (OpenAI images)."""
    if req_type in ("gen_music", "stems_music"):
        return "music"
    if req_type == "gen_video_ui":
        return "video_ui"
    if req_type in ("gen_image", "edit_image") and _is_openai(params or {}):
        return None
    return "flow"

def _request_info(rid: int) -> tuple[Optional[int], Optional[str]]:
    """(Flowboard user id, account lane) of a queued request."""
    try:
        with get_session() as s:
            req = s.get(Request, rid)
            if req is None:
                return None, None
            params = req.params or {}
            uid = params.get("_user_id")
            return (uid if isinstance(uid, int) else None), lane_for(req.type, params)
    except Exception:  # noqa: BLE001
        return None, None


def flow_lanes_per_user() -> int:
    """Owner 11/12 tối: up to 3 Flow lanes per user (env FLOWBOARD_FLOW_LANES_PER_USER)."""
    import os

    try:
        return max(1, min(6, int(os.environ.get("FLOWBOARD_FLOW_LANES_PER_USER", "3"))))
    except ValueError:
        return 3


class _UserLanes:
    """``size`` lanes of one user: a job takes the lowest free lane number, so a
    lone job always runs on lane 0 (keeps its sticky account) and lanes 1..n-1
    only open when jobs pile up. FIFO among waiting jobs."""

    def __init__(self, size: int) -> None:
        self.size = size
        self._sem = asyncio.Semaphore(size)
        self._free = list(range(size))

    @contextlib.asynccontextmanager
    async def slot(self):
        async with self._sem:
            n = min(self._free)
            self._free.remove(n)
            try:
                yield n
            finally:
                self._free.append(n)


DEPLOY_DRAIN_FLAG = "deploy_drain"
_DRAIN_MAX_AGE_S = 15 * 60  # a forgotten flag must never stall the worker


def _drain_flag_path():
    from flowboard.config import STORAGE_DIR

    return STORAGE_DIR / DEPLOY_DRAIN_FLAG


def deploy_drain_requested() -> bool:
    try:
        age = time.time() - _drain_flag_path().stat().st_mtime
    except OSError:
        return False
    return 0 <= age < _DRAIN_MAX_AGE_S


def clear_deploy_drain() -> None:
    try:
        _drain_flag_path().unlink()
    except OSError:
        pass


class WorkerController:
    """Single-consumer async queue worker."""

    def __init__(self, handlers: Optional[dict[str, Handler]] = None) -> None:
        self._queue: asyncio.Queue[int] = asyncio.Queue()
        self._handlers = dict(handlers or _DEFAULT_HANDLERS)
        self._shutdown = asyncio.Event()
        self._active = 0
        self._started_at: Optional[float] = None
        # Server mode: jobs of different Flowboard users run side by side
        # (each on their own Google accounts / Chrome); one at a time per user.
        self._user_locks: dict[int, asyncio.Lock] = {}
        # Owner 11/12 tối: Flow image/Veo jobs of one user run on up to
        # FLOW_LANES_PER_USER lanes at once, each lane on its own account
        # (account_pool.lane_slot); music / video-tab lanes stay one at a time.
        self._user_lanes: dict[tuple[int, str], "_UserLanes"] = {}
        self._tasks: set[asyncio.Task] = set()

    # ── enqueue ────────────────────────────────────────────────────────────
    def enqueue(self, request_id: int) -> None:
        self._queue.put_nowait(request_id)

    # ── lifecycle ──────────────────────────────────────────────────────────
    async def start(self) -> None:
        self._started_at = time.time()
        logger.info("worker started")
        while not self._shutdown.is_set():
            # deploy/deploy.sh pauses intake so running jobs can finish before
            # the container is swapped; queued rows are re-enqueued on boot.
            if deploy_drain_requested():
                await asyncio.sleep(1.0)
                continue
            try:
                rid = await asyncio.wait_for(self._queue.get(), timeout=0.5)
            except asyncio.TimeoutError:
                continue
            uid, lane = _request_info(rid)
            if lane is None:
                # GPT Image jobs (Codex queue, Owner 08/12) can wait a long
                # time for the ChatGPT plan's limit: never hold the user's
                # lock or this loop — the Codex queue serialises them itself.
                task = asyncio.create_task(self._process_one(rid))
                self._tasks.add(task)
                task.add_done_callback(self._tasks.discard)
                continue
            if uid is None:
                # Never run inline: a hung Flow job without a user id froze this loop, so queued Codex /
                # other-user jobs waited behind it. One at a time per lane (as before), but off the loop.
                n_anon = 1
                lanes = self._user_lanes.get((0, f"anon:{lane}"))
                if lanes is None:
                    lanes = self._user_lanes[(0, f"anon:{lane}")] = _UserLanes(n_anon)
                task = asyncio.create_task(self._run_for_user(lanes, rid, None, None))
                self._tasks.add(task)
                task.add_done_callback(self._tasks.discard)
                continue
            # The user counts as "running" from the moment the job is queued,
            # so the balancer spreads the next users away from their account.
            from flowboard.services.flow_client import account_pool

            if lane:
                account_pool.balancer.begin(lane, f"u{uid}")
            n = flow_lanes_per_user() if lane == "flow" else 1
            lanes = self._user_lanes.get((uid, lane))
            if lanes is None or lanes.size != n:
                lanes = self._user_lanes[(uid, lane)] = _UserLanes(n)
            task = asyncio.create_task(self._run_for_user(lanes, rid, uid, lane))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)

    async def _run_for_user(self, lanes: "_UserLanes", rid: int,
                            uid: Optional[int] = None, lane: Optional[str] = None) -> None:
        from flowboard.services.account_pool import lane_slot

        try:
            async with lanes.slot() as slot:
                # Popped but still waiting for this user's previous job: hold
                # it during a deploy drain; if the process stops meanwhile the
                # row stays 'queued' and the next boot re-enqueues it.
                while deploy_drain_requested() and not self._shutdown.is_set():
                    await asyncio.sleep(1.0)
                if self._shutdown.is_set():
                    return
                tok = lane_slot.set(slot)
                try:
                    await self._process_one(rid)
                finally:
                    lane_slot.reset(tok)
        finally:
            if lane and uid is not None:
                from flowboard.services.flow_client import account_pool

                account_pool.balancer.end(lane, f"u{uid}")

    def request_shutdown(self) -> None:
        self._shutdown.set()

    async def drain(self) -> None:
        # Wait for any in-flight task to finish.
        while self._active > 0:
            await asyncio.sleep(0.05)

    @property
    def active_count(self) -> int:
        return self._active

    @property
    def uptime_s(self) -> Optional[float]:
        if self._started_at is None:
            return None
        return time.time() - self._started_at

    # ── execution ──────────────────────────────────────────────────────────
    def _requeue_for_nb3(self, rid: int, err: str, result: Any) -> bool:
        from flowboard.services.flow_client import account_pool

        until = None
        try:
            until = nb3_reopen(account_pool)
        except Exception:  # noqa: BLE001
            logger.exception("nb3_reopen failed")
        now = time.time()
        delay = min(max((until or now + 600) - now, 60.0), 1800.0)  # look again <= every 30 min
        with get_session() as s:
            req = s.get(Request, rid)
            if req is None or req.status != "running":
                return False
            res = dict(result) if isinstance(result, dict) else {}
            res.update({"nb3_wait": True, "nb3_until": until, "note": err[:300]})
            req.status, req.error, req.result, req.finished_at = "queued", None, res, None
            s.add(req)
            s.commit()
        logger.info("worker: rid=%s waits for NB3 (until=%s)", rid, until)
        asyncio.get_running_loop().call_later(delay, self.enqueue, rid)
        return True

    async def _process_one(self, rid: int) -> None:
        self._active += 1
        try:
            with get_session() as s:
                req = s.get(Request, rid)
                if req is None:
                    logger.warning("worker: request %s not found", rid)
                    return
                # Drift guard — the row might have been canceled (or
                # otherwise transitioned out of queued) between enqueue
                # and pop. The cancel endpoint mutates the DB row only;
                # it can't yank the rid back off the in-memory queue, so
                # we re-check here and bail without flipping status.
                if req.status != "queued":
                    logger.info(
                        "worker: skipping rid=%s (status=%s)", rid, req.status
                    )
                    return
                handler = self._handlers.get(req.type)
                if handler is None:
                    req.status = "failed"
                    req.error = f"unknown_request_type:{req.type}"
                    req.finished_at = datetime.now(timezone.utc)
                    s.add(req)
                    s.commit()
                    return

                req.status = "running"
                s.add(req)
                s.commit()
                req_type = req.type
                params = dict(req.params or {})
                # Enrich with the request's node_id so handlers that need
                # to look up Node.data don't depend on the caller copying
                # it into params explicitly. Underscore prefix avoids
                # colliding with handler-defined fields.
                if req.node_id is not None and "__node_id" not in params:
                    params["__node_id"] = req.node_id
                # Long-running handlers re-check this rid between polls
                # to honor user-initiated cancels.
                params["__request_id"] = rid

            # Release the session during the possibly-long RPC.
            from flowboard.services.users import current_user_id

            utoken = current_user_id.set(params.get("_user_id"))
            try:
                result, err = await _run_on_accounts(handler, req_type, params)
            finally:
                current_user_id.reset(utoken)

            if isinstance(err, str) and err.startswith("NB3_QUOTA_WAIT"):
                # Owner 11/12: no account has Nano Banana 3 left -> keep the job
                # queued (not failed, never run on 2.1) and look again later.
                if self._requeue_for_nb3(rid, err, result):
                    return
            with get_session() as s:
                req = s.get(Request, rid)
                if req is None:
                    return
                # Don't overwrite a canceled row with a late-arriving
                # done/failed stamp. The cancel endpoint already set
                # status='canceled' and finished_at; we only persist the
                # partial result for debugging visibility.
                if req.status == "canceled":
                    if isinstance(result, dict):
                        req.result = result
                        s.add(req)
                        s.commit()
                    return
                req.result = result if isinstance(result, dict) else {"value": result}
                req.finished_at = datetime.now(timezone.utc)
                if err:
                    # Video-poll exhaustion gets its own status so the UI
                    # can render "TIMEOUT" instead of a generic failure.
                    req.status = "timeout" if err == "timeout_waiting_video" else "failed"
                    req.error = err
                else:
                    req.status = "done"
                    req.error = None
                s.add(req)
                s.commit()
        except Exception as exc:  # noqa: BLE001
            logger.exception("worker exception on rid=%s", rid)
            try:
                with get_session() as s:
                    req = s.get(Request, rid)
                    if req is not None and req.status != "canceled":
                        req.status = "failed"
                        req.error = str(exc)[:500]
                        req.finished_at = datetime.now(timezone.utc)
                        s.add(req)
                        s.commit()
            except Exception:  # noqa: BLE001
                logger.exception("worker: failed to record failure for rid=%s", rid)
        finally:
            try:
                finalize_node_for_request(rid)
            except Exception:  # noqa: BLE001
                logger.exception("worker: node finalize failed for rid=%s", rid)
            self._active -= 1


# ── Several Google Flow accounts ──────────────────────────────────────────
# A job runs start to finish on one account (project, uploads, generation and
# polling all have to happen under the same Google login). Image jobs that
# fail because the account is out of today's quota — the extension only says
# so after trying every image model on it — are re-run on the next account.
_ROTATING_TYPES = {"gen_image", "edit_image"}

# Video jobs call this right after Google accepted the job, so the account
# takes the next job while the clip renders (polling is just reads).
_release_account: "contextvars.ContextVar" = contextvars.ContextVar("flowboard_release_account", default=None)

def release_account_lock() -> None:
    fn = _release_account.get()
    if fn is not None:
        fn()

def _is_access_denied(err) -> bool:
    e = str(err or "").upper()
    # BOQ_RPC_5_NOT_FOUND on the image RPC (ogiZ0b): the account's extension
    # sent a model tag / project its Flow account doesn't have (09/12: every job
    # of Phương Anh balanced onto an account still on extension 0.2.0).
    return ("MODEL_ACCESS_DENIED" in e or "RPC_7_PERMISSION_DENIED" in e
            or "RPC_5_NOT_FOUND" in e)


def _is_offline_error(err) -> bool:
    e = str(err or "")
    # Also when it surfaces wrapped, e.g. "NEW_IMAGE_PROJECT_FAILED: extension_disconnected"
    # (Owner 09/12: such regenerations failed instead of moving to another account).
    # Owner 10/12: a Chrome profile with no open window ("PROJECT_CREATE_No current window") can't make a Flow
    # tab either -> same as offline: move the job to another account.
    # Owner 11/12: a profile whose extension can't make a Flow project in time
    # ("NEW_IMAGE_PROJECT_FAILED: timeout", e.g. no window / Flow tab dead) failed
    # every job it was picked for -> treat as offline too and rest it 10 min.
    return ("extension_disconnected" in e or "extension_not_connected" in e or "No current window" in e
            or _is_project_timeout(e))


def _is_project_timeout(e) -> bool:
    """Flow tab of this profile is dead: creating the session project or uploading the refs into it
    timed out / lost the extension. 14/12 (item 228): 199 'REF_SYNC_FAILED: flow upload failed: timeout' on
    james/david/john were not rotated (only PROJECT_FAILED was) and each burned the full 180 s."""
    e = str(e or "")
    if "NEW_IMAGE_PROJECT_FAILED" in e and "timeout" in e.lower():
        return True
    return ("NEW_IMAGE_PROJECT_REF_SYNC_FAILED" in e
            and ("flow upload failed: timeout" in e or "flow upload failed: extension_disconnected" in e
                 or "flow upload failed: BOQ_NO_FLOW_TAB" in e or "flow upload failed: BOQ_APP_NOT_READY" in e))


NB3_MIN_EXTENSION = (0, 2, 11)


def _ver(v) -> tuple:
    try:
        return tuple(int(x) for x in str(v or "").split(".")[:3])
    except ValueError:
        return ()


def _nb3_unfit_accounts(account_pool, req_type: str, params: dict) -> list[str]:
    """Image jobs need extension >= 0.2.11 (current model tags: NB3, 2.1, 2, 2 Lite).
    Accounts on an older extension are skipped while a newer one is connected:
    09/12 an account on 0.2.0 failed 19/19 jobs (any model) with BOQ_RPC_5_NOT_FOUND."""
    if "image" not in (req_type or ""):
        return []
    conn = account_pool.connected_clients()
    old = [account_pool.key_of(c) for c in conn
           if _ver(getattr(c, "_extension_version", None)) < NB3_MIN_EXTENSION]
    if len(old) >= len(conn):  # nothing newer connected: keep old behaviour
        return []
    return [k for k in old if k]


def _all_accounts_busy_error(pool, tried: list, err) -> str:
    """Mọi tài khoản hết lượt / bị Google tạm chặn: ghi rõ giờ (VN) có tài khoản dùng lại được."""
    when = ""
    try:
        t = pool.soonest_reopen()
        if t:
            vn = datetime.fromtimestamp(t, timezone.utc) + timedelta(hours=7)
            when = f" Có lượt lại lúc {vn.strftime('%H:%M %d/%m')} (giờ VN)."
    except Exception:  # noqa: BLE001
        logger.exception("soonest_reopen failed")
    return (f"ALL_ACCOUNTS_BUSY: tất cả tài khoản Flow đều hết lượt hoặc bị Google tạm chặn "
            f"({', '.join(tried)}).{when} — {str(err)[:160]}")[:500]


NB3_KEY = "NANO_BANANA_3"
NB3_FALLBACK = "NANO_BANANA_2_1"
NB3_NOTE = "NB3 hết lượt → chạy bằng 2.1"


def nb3_reopen(pool) -> Optional[float]:
    """Giờ sớm nhất một tài khoản đang kết nối dùng lại được NB3 (None = có tài khoản dùng ngay)."""
    now = time.time()
    untils = []
    for c in pool.connected_clients():
        key = pool.key_of(c)
        ex = pool._exhausted(key, now) if key else None
        mo = (pool._state.get("model_out") or {}).get(f"{key}|{NB3_KEY}")
        u = max(float((ex or {}).get("until") or 0), float((mo or {}).get("until") or 0))
        if u <= now:
            return None
        untils.append(u)
    return min(untils) if untils else None


def nb3_wait_error(pool, tried: list, err) -> str:
    """Owner 11/12: hết lượt NB3 mọi tài khoản -> thẻ CHỜ NB3 (không hạ model)."""
    when = ""
    try:
        t = nb3_reopen(pool)
        if t:
            vn = datetime.fromtimestamp(t, timezone.utc) + timedelta(hours=7)
            when = f" Có lượt NB3 lại lúc {vn.strftime('%H:%M %d/%m')} (giờ VN)."
    except Exception:  # noqa: BLE001
        logger.exception("nb3_reopen failed")
    return (f"NB3_QUOTA_WAIT: Chờ Nano Banana 3 — hết lượt NB3 trên mọi tài khoản Flow "
            f"({', '.join(k for k in tried if k)}), không hạ model.{when} — {str(err)[:160]}")[:500]


NB3_TAGS = {"NANO_BANANA_3", "BELUGA_THINKING_MED", "BELUGA_THINKING_LOW", "BELUGA_THINKING_HIGH"}


def is_nb3_strict(req_type: str, params: dict) -> bool:
    """Owner 11/12 (b): the job may never be downgraded from Nano Banana 3.
    True for Kanban product-photo jobs (``_nb3_only``), for a job that asks for
    NB3 with ``strict_model`` (MCP/API callers passing the model explicitly set
    it) and for QB_* collection cards. The UI's Auto mode sends no strict flag
    and keeps rule (a): NB3 -> 2.1 on the same account."""
    if req_type not in _ROTATING_TYPES or not isinstance(params, dict) or _is_openai(params):
        return False
    if params.get("_nb3_only"):
        return True
    if params.get("_user_model"):  # picked by hand: runs as is (model_pick), never swapped
        return False
    m = params.get("image_model")
    if not isinstance(m, str) or not m.strip():
        from flowboard.services.flow_sdk import DEFAULT_IMAGE_MODEL_KEY
        m = DEFAULT_IMAGE_MODEL_KEY
    if m != NB3_KEY:
        return False
    if params.get("strict_model") is True or str(params.get("strict_model")).lower() in ("1", "true", "yes"):
        return True
    for k in ("card", "card_id", "tag", "ticket"):
        if str(params.get(k) or "").upper().startswith("QB_"):
            return True
    return False


def _wants_nb3(req_type: str, params: dict) -> bool:
    """NB3 job that may fall back to NB2.1. A model the user picked by hand in the
    model box (``_user_model``) runs as is: out of quota is reported, never swapped.
    (``strict_model`` only stops the extension's own NOT_FOUND chain; kanban sets it.)"""
    if req_type not in _ROTATING_TYPES or _is_openai(params) or params.get("_user_model") or is_nb3_strict(req_type, params):
        return False
    m = params.get("image_model")
    if not isinstance(m, str) or not m.strip():
        from flowboard.services.flow_sdk import DEFAULT_IMAGE_MODEL_KEY
        m = DEFAULT_IMAGE_MODEL_KEY
    return m == NB3_KEY


def _as_nb21(params: dict) -> dict:
    p = dict(params)
    p["image_model"] = NB3_FALLBACK
    p.pop("thinking_level", None)
    return p


async def _run_on_accounts(handler: Handler, req_type: str, params: dict) -> tuple[dict, Optional[str]]:
    from flowboard.services import account_projects
    from flowboard.services.account_pool import is_quota_error, is_unusual_activity_error
    from flowboard.services.flow_client import account_pool

    if _is_openai(params):
        # OpenAI jobs don't touch Google Flow accounts (no pin, no rotation).
        return await handler(dict(params))
    lane = lane_for(req_type, params)
    if lane != "flow":
        # Music / Flow-video-tab jobs pick (and lock) their account inside
        # their own service (flow_music / flow_video_ui), same balancer.
        return await handler(dict(params))
    unfit = _nb3_unfit_accounts(account_pool, req_type, params)
    nb3_only = is_nb3_strict(req_type, params)
    if nb3_only:
        # Owner 11/12 (Kanban bộ ảnh SP): chỉ Nano Banana 3 — bỏ qua tài khoản đã hết lượt NB3.
        params = dict(params)
        params["image_model"], params["strict_model"] = NB3_KEY, True
        params.pop("_user_model", None)
        unfit = unfit + [account_pool.key_of(c) for c in account_pool.connected_clients()
                         if account_pool.model_out(c, NB3_KEY)]
    client = account_pool.pick_client("flow", exclude=unfit) or account_pool.current()
    if nb3_only and client is not None and client.connected and account_pool.model_out(client, NB3_KEY):
        return {}, nb3_wait_error(account_pool, [account_pool.key_of(client)], "NB3 hết lượt mọi tài khoản")
    tried: list[str] = []
    switched: list[dict] = []
    nb3 = _wants_nb3(req_type, params)
    downgraded: Optional[str] = None  # account the job last ran on as NB2.1
    while True:
        downgraded = None
        key = account_pool.key_of(client) if client.connected else None
        if key:
            # One job at a time per Google account; jobs of different users
            # run side by side on different accounts.
            moved = False
            with account_pool.hold("flow", client):
                lock = account_pool.account_lock("flow", key)
                await lock.acquire()
                released = False

                def release() -> None:
                    nonlocal released
                    if not released:
                        released = True
                        lock.release()

                rtok = _release_account.set(release)
                try:
                    if not client.connected:
                        # Lost while waiting — move this user to another account.
                        alt = account_pool.pick_client("flow", exclude=tried + [key] + unfit)
                        if alt is not None and alt is not client:
                            tried.append(key)
                            client = alt
                            moved = True
                    if not moved:
                        account_pool.mark_running("flow", client)
                        run_params = params
                        if nb3 and account_pool.model_out(client, NB3_KEY):
                            run_params, downgraded = _as_nb21(params), key
                        with account_pool.pin(client):
                            result, err = await handler(dict(run_params))
                finally:
                    _release_account.reset(rtok)
                    release()
            if moved:
                continue
        else:
            with account_pool.pin(client):
                result, err = await handler(dict(params))
        if nb3_only and key and not err and isinstance(result, dict):
            # An extension that predates strictModel may still have rendered on 2.1:
            # never hand that over as done — treat it like NB3 being spent.
            used = [e.get("model_used") for e in (result.get("media_entries") or []) if isinstance(e, dict)]
            bad = [u for u in used if u and u not in NB3_TAGS]
            if bad:
                err = f"NB3_DOWNGRADE_QUOTA: extension đã chạy bằng {bad[0]} thay vì Nano Banana 3 — bỏ ảnh"
        if (
            err
            and key
            and req_type in _ROTATING_TYPES
            and _is_offline_error(err)
            and len(tried) < 3
        ):
            tried.append(key)
            if "No current window" in str(err) or _is_project_timeout(err):
                account_pool.mark_blocked(client, err, 10 * 60)
            nxt = account_pool.pick_client("flow", exclude=tried + unfit, rotating=True)
            if nxt is not None:
                nkey = account_pool.key_of(nxt)
                logger.info("account %s lost its extension — retrying on %s", key, nkey)
                switched.append({"from": key, "to": nkey, "reason": str(err)[:160]})
                account_pool.record_switch(key, nkey, str(err))
                client = nxt
                continue
        if (
            err
            and key
            and req_type in _ROTATING_TYPES
            and _is_access_denied(err)
            and len(tried) < 3
        ):
            # Owner 09/12: an account whose Google plan / old extension can't
            # use the model (PUBLIC_ERROR_MODEL_ACCESS_DENIED) failed every
            # Kanban regeneration. Run the job on another account instead.
            tried.append(key)
            nxt = account_pool.pick_client("flow", exclude=tried + unfit, rotating=True)
            if nxt is not None:
                nkey = account_pool.key_of(nxt)
                logger.info("account %s has no access to the model — retrying on %s", key, nkey)
                switched.append({"from": key, "to": nkey, "reason": str(err)[:160]})
                account_pool.record_switch(key, nkey, str(err))
                client = nxt
                continue
            ver = getattr(client, "_extension_version", None) or "?"
            err = (f"MODEL_ACCESS_DENIED: tài khoản Flow {key} (extension {ver}) không dùng được model "
                   f"{params.get('image_model') or 'mặc định'} và không còn tài khoản khác. "
                   f"Cập nhật extension lên bản mới nhất hoặc chọn Nano Banana 2.1 — {err}")[:400]
        if (
            err
            and key
            and req_type in _ROTATING_TYPES
            and is_unusual_activity_error(err)
            and len(tried) < 6
        ):
            # Owner 10/12: Google tạm chặn tài khoản (tạo dồn dập) -> nghỉ 30 phút,
            # tự gửi lại bằng tài khoản còn lượt; Tạo lại cũng bỏ qua tài khoản này.
            account_pool.mark_blocked(client, err)
            tried.append(key)
            nxt = account_pool.pick_client("flow", exclude=tried + unfit, rotating=True)
            if nxt is not None:
                nkey = account_pool.key_of(nxt)
                logger.info("account %s blocked (unusual activity) — retrying on %s", key, nkey)
                switched.append({"from": key, "to": nkey, "reason": str(err)[:160]})
                account_pool.record_switch(key, nkey, str(err))
                client = nxt
                continue
            err = _all_accounts_busy_error(account_pool, tried, err)
            break
        if (
            err
            and key
            and nb3
            and downgraded != key
            and is_quota_error(err)
            and not str(err).startswith("ALL_ACCOUNTS")
        ):
            # Owner 11/12: NB3 out of quota -> same account, Nano Banana 2.1 (own quota).
            # Loop again on the same client: model_out() now swaps in NB2.1
            # under the account lock; a 2nd quota error falls to rotation below.
            account_pool.mark_model_out(client, NB3_KEY, err)
            logger.info("account %s out of NB3 quota — re-running on NB2.1", key)
            continue
        if (
            err
            and key
            and req_type in _ROTATING_TYPES
            and is_quota_error(err)
            and not str(err).startswith("ALL_ACCOUNTS")
        ):
            user_model = params.get("image_model") if (params.get("_user_model") or nb3_only) else None
            if user_model:
                # Owner 11/12: a model picked by hand keeps its model; only that model's
                # quota is marked and the job may try the same model on another account.
                account_pool.mark_model_out(client, str(user_model), err)
            else:
                account_pool.mark_exhausted(client, err)
            tried.append(key)
            out_of_model = [account_pool.key_of(c) for c in account_pool.connected_clients()
                            if user_model and account_pool.model_out(c, str(user_model))]
            nxt = account_pool.pick_client("flow", exclude=tried + unfit + out_of_model, rotating=True)
            if nxt is not None:
                nkey = account_pool.key_of(nxt)
                logger.info("account %s out of quota — retrying on %s", key, nkey)
                switched.append({"from": key, "to": nkey, "reason": str(err)[:160]})
                account_pool.record_switch(key, nkey, str(err))
                client = nxt
                if nb3_only:  # Owner 11/12: đổi tài khoản còn NB3, giãn 30–60s
                    import random

                    lo, hi = IMAGE_GAP_RANGE
                    gap = random.uniform(lo, hi) if hi > 0 else 0.0
                    logger.info("NB3 hết lượt trên %s → chuyển %s sau %.0fs", key, nkey, gap)
                    await asyncio.sleep(gap)
                continue
            if nb3_only:
                err = nb3_wait_error(account_pool, tried, err)
            elif user_model:
                from flowboard.services import model_pick

                err = model_pick.quota_error(user_model, err)
            elif len(tried) > 1 or account_pool.connected_clients()[1:]:
                err = _all_accounts_busy_error(account_pool, tried, err)
        break
    if isinstance(result, dict):
        result = dict(result)
        if key:
            result["flow_account"] = key
        if switched:
            result["account_switches"] = switched
        if downgraded and downgraded == key:
            result["image_model_used"] = NB3_FALLBACK
            result["model_note"] = NB3_NOTE
        if req_type in _ROTATING_TYPES:
            used = [e.get("model_used") for e in (result.get("media_entries") or [])
                    if isinstance(e, dict) and e.get("model_used")]
            if used:  # the tag Flow really rendered with (audit), per image
                result["model_used"] = used[0]
                result["models_used"] = used
            result["nb3_strict"] = bool(nb3_only)
        if not err and key:
            ids = list(result.get("media_ids") or [])
            try:
                account_projects.record_media(ids, key)
            except Exception:  # noqa: BLE001
                logger.exception("record_media failed")
    return result, err


# ── Node finalize for headless dispatches (MCP / API) ─────────────────────
# The browser UI patches the node itself while it polls a request it
# dispatched. Requests created by the MCP server carry
# ``params._finalize_node = true`` so the worker writes the result onto
# the node instead (same fields the UI writes), then bumps live-sync so an
# open UI reloads and shows the new images.
_TERMINAL = {"done", "failed", "timeout", "canceled"}


def finalize_node_for_request(rid: int) -> bool:
    from flowboard.db.models import Node
    from flowboard.services import sync as sync_state

    with get_session() as s:
        req = s.get(Request, rid)
        if req is None or req.node_id is None:
            return False
        params = dict(req.params or {})
        if not params.get("_finalize_node") or req.status not in _TERMINAL:
            return False
        result = dict(req.result or {})
        if result.get("_node_finalized"):
            return False
        node = s.get(Node, req.node_id)
        if node is None:
            return False
        data = dict(node.data or {})
        now = datetime.now(timezone.utc).isoformat()
        if req.type in ("gen_music", "stems_music"):
            if req.status == "done":
                node.status = "done"
                if req.type == "gen_music":
                    data.update({"takes": result.get("takes") or [],
                                 "creditsUsed": result.get("credits_used"),
                                 "musicAccount": result.get("account"), "renderedAt": now})
                else:
                    data["stems"] = result.get("stems") or {}
                data.pop("error", None)
            elif req.status == "canceled":
                node.status = "idle"
            else:
                node.status = "error"
                data["error"] = req.error or "failed"
            node.data = data
            result["_node_finalized"] = True
            req.result = result
            s.add(node)
            s.add(req)
            s.commit()
            board_id = node.board_id
            sync_state.bump(board_id)
            return True
        if req.type == "gen_video_ui":
            if req.status == "done":
                node.status = "done"
                data.update({"prompt": params.get("prompt") or data.get("prompt"),
                             "videoUiUrl": f"/api/video-ui/requests/{req.id}/media",
                             "videoUiRequestId": req.id, "renderedAt": now,
                             "flowAccount": result.get("account"), "variantCount": 1})
                mid = _attach_video_ui_media(req.id, node.id, result)
                if mid:
                    data.update({"mediaId": mid, "mediaIds": [mid]})
                data.pop("error", None)
            elif req.status == "canceled":
                node.status = "idle"
            else:
                node.status = "error"
                data["error"] = req.error or "failed"
            node.data = data
            result["_node_finalized"] = True
            req.result = result
            s.add(node)
            s.add(req)
            s.commit()
            board_id = node.board_id
            sync_state.bump(board_id)
            return True
        if req.status == "done":
            media_ids = [m if isinstance(m, str) and m else None
                         for m in (result.get("media_ids") or [])]
            media_id = next((m for m in media_ids if m), None)
            if media_id is None:
                node.status = "error"
                data["error"] = "no_media_returned"
            else:
                node.status = "done"
                data.update({
                    "prompt": params.get("prompt") or data.get("prompt"),
                    "mediaId": media_id,
                    "mediaIds": media_ids,
                    "variantCount": len(media_ids) or 1,
                    "renderedAt": now,
                })
                aspect = params.get("aspect_ratio")
                if isinstance(aspect, str) and aspect:
                    data["aspectRatio"] = aspect
                slot_errors = result.get("slot_errors")
                if isinstance(slot_errors, list):
                    data["slotErrors"] = slot_errors
                else:
                    data.pop("slotErrors", None)
                partial = result.get("partial_error")
                if partial:
                    data["error"] = partial
                else:
                    data.pop("error", None)
                data.pop("aiBrief", None)
                if result.get("flow_account"):
                    data["flowAccount"] = result["flow_account"]
                if req.type in ("gen_image", "edit_image") and params.get("image_model"):
                    data["imageModel"] = params["image_model"]
                if result.get("model_used"):
                    data["modelUsed"] = result["model_used"]
                    data["modelsUsed"] = list(result.get("models_used") or [result["model_used"]])
                else:
                    data.pop("modelUsed", None)
                    data.pop("modelsUsed", None)
                if result.get("image_model_used"):
                    data["imageModel"] = result["image_model_used"]
                    data["modelNote"] = result.get("model_note")
                else:
                    data.pop("modelNote", None)
                if req.type == "gen_video" and params.get("video_quality"):
                    data["videoQuality"] = params["video_quality"]
                if req.type == "gen_video_omni" and params.get("duration_s") in (4, 6, 8, 10):
                    data["videoQuality"] = f"abra_r2v_{params['duration_s']}s"
        elif req.status == "canceled":
            node.status = "idle"
        else:
            node.status = "error"
            data["error"] = (
                f"Timed out ({req.error or 'video_timeout'})"
                if req.status == "timeout" else (req.error or "failed")
            )
        node.data = data
        result["_node_finalized"] = True
        req.result = result
        s.add(node)
        s.add(req)
        s.commit()
        board_id = node.board_id
    sync_state.bump(board_id)
    return True


def _attach_video_ui_media(req_id: int, node_id: Optional[int], result: dict) -> Optional[str]:
    """mp4 video-ui → Asset + media_id (save_media/list_assets/`/media/<id>` dùng được)."""
    try:
        from flowboard.config import STORAGE_DIR
        from flowboard.services import media as media_svc

        name = result.get("file") or f"{req_id}.mp4"
        mid = media_svc.ingest_local_file(
            STORAGE_DIR / "video_ui" / Path(str(name)).name,
            key=f"video_ui/{req_id}", node_id=node_id)
        if mid:
            result["media_id"] = mid
        return mid
    except Exception:  # noqa: BLE001 — không để lỗi gắn media làm hỏng finalize
        logger.exception("video_ui: attach media failed for request %s", req_id)
        return None


_worker: Optional[WorkerController] = None


def get_worker() -> WorkerController:
    global _worker
    if _worker is None:
        _worker = WorkerController()
    return _worker
