"""GPT Image via the Codex CLI (ChatGPT subscription) instead of the paid API.

Owner 08/12/2026: every image job that picks an ``OPENAI:*`` model runs on
``codex exec`` (tool image_gen) on the main PC, where Codex is signed in to
ChatGPT. The paid API path stays in ``openai_image`` but is OFF unless
``FLOWBOARD_OPENAI_IMAGE_BACKEND=api``.

Flow:
  worker (processor) → openai_image.run → codex_image.run: create a CodexJob
  row (DB, survives deploys) and wait for it.
  main PC (agent/codex_worker/worker.py, admin token) → POST /claim (long
  poll) → GET inputs → codex exec → POST /done (PNG) or POST /fail.

One job at a time (the worker is sequential). No fallback to the API: when
Codex fails or the plan's limit is hit the job goes back to the queue with
``next_try_at``; the UI (Settings › OpenAI / GET /api/codex-image) shows
why and when the next try is. Content blocks fail the job right away (same
on every retry), generic errors fail after MAX_ERROR_ATTEMPTS.
"""
from __future__ import annotations

import asyncio
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from sqlmodel import select

from flowboard.db import get_session
from flowboard.db.models import Asset, CodexJob, Request

logger = logging.getLogger(__name__)

PROVIDER = "codex"
LEASE = timedelta(minutes=int(os.environ.get("FLOWBOARD_CODEX_LEASE_MIN", "20")))
MAX_ERROR_ATTEMPTS = int(os.environ.get("FLOWBOARD_CODEX_MAX_ERRORS", "6"))
RETRY_DEFAULT_S = {"quota": 30 * 60, "error": 5 * 60, "timeout": 5 * 60}
ACTIVE = ("queued", "running")

_worker_seen: dict[str, datetime] = {}
_wakeup = asyncio.Event()


def backend() -> str:
    """'codex' (default, Owner 08/12) or 'api' (paid OpenAI API, kept as a
    switch only)."""
    v = (os.environ.get("FLOWBOARD_OPENAI_IMAGE_BACKEND") or "codex").strip().lower()
    return "api" if v == "api" else "codex"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(d: Optional[datetime]) -> Optional[datetime]:
    if d is not None and d.tzinfo is None:
        return d.replace(tzinfo=timezone.utc)
    return d


def _iso(d: Optional[datetime]) -> Optional[str]:
    d = _aware(d)
    return d.isoformat() if d else None


# ── caller side (request worker) ──────────────────────────────────────

def _active_job_for(rid: Optional[int]) -> Optional[CodexJob]:
    if not rid:
        return None
    with get_session() as s:
        return s.exec(select(CodexJob).where(CodexJob.request_id == rid,
                                             CodexJob.status.in_(ACTIVE))).first()


def has_active_job(rid: int) -> bool:
    return _active_job_for(rid) is not None


def enqueue(params: dict, inputs: list[str], body_common: dict) -> CodexJob:
    rid = params.get("__request_id")
    old = _active_job_for(rid if isinstance(rid, int) else None)
    if old is not None:  # restart while waiting: keep the same job
        return old
    mask = params.get("mask_media_id") if inputs else None
    job = CodexJob(
        request_id=rid if isinstance(rid, int) else None,
        prompt=body_common["prompt"], size=body_common["size"], n=int(body_common.get("n") or 1),
        inputs=list(inputs), mask=mask if isinstance(mask, str) and mask else None,
        is_edit=bool(inputs), model=body_common.get("model") or "",
    )
    with get_session() as s:
        s.add(job)
        s.commit()
        s.refresh(job)
    _wakeup.set()
    logger.info("codex-image: job #%s queued (rid=%s, edit=%s, inputs=%d, size=%s)",
                job.id, job.request_id, job.is_edit, len(job.inputs), job.size)
    return job


def _position(job_id: int) -> int:
    with get_session() as s:
        rows = s.exec(select(CodexJob.id).where(CodexJob.status == "queued", CodexJob.id < job_id)).all()
        return len(rows)


def _state_note(job: CodexJob) -> dict:
    note: dict[str, Any] = {"job_id": job.id, "status": job.status, "attempts": job.attempts}
    if job.status == "queued":
        note["position"] = _position(job.id)
        nt = _aware(job.next_try_at)
        if nt and nt > _now():
            note["next_try_at"] = _iso(nt)
    if job.last_error:
        note["last_error"] = job.last_error[:300]
        note["error_kind"] = job.error_kind
    note["worker_online"] = worker_online()
    return note


def _write_progress(rid: Optional[int], note: dict) -> None:
    if not rid:
        return
    with get_session() as s:
        req = s.get(Request, rid)
        if req is None or req.status != "running":
            return
        req.result = {"provider": PROVIDER, "codex": note}
        s.add(req)
        s.commit()


def _request_canceled(rid: Optional[int]) -> bool:
    if not rid:
        return False
    with get_session() as s:
        req = s.get(Request, rid)
        return req is None or req.status == "canceled"


async def run(params: dict, inputs: list[str], body_common: dict) -> tuple[dict, Optional[str]]:
    """Queue the job and wait (no time limit: Owner accepts slow; the job
    only ends done / failed / canceled)."""
    job = enqueue(params, inputs, body_common)
    rid = job.request_id
    base = {"provider": PROVIDER, "model": body_common.get("model"), "codex_job_id": job.id}
    last_note: Optional[dict] = None
    tick = 0
    while True:
        await asyncio.sleep(2.0)
        tick += 1
        if _request_canceled(rid):
            with get_session() as s:
                j = s.get(CodexJob, job.id)
                if j is not None and j.status in ACTIVE:
                    j.status = "canceled"
                    j.finished_at = _now()
                    s.add(j)
                    s.commit()
            return base, "canceled"
        with get_session() as s:
            j = s.get(CodexJob, job.id)
            if j is None:
                return base, "CODEX_JOB_LOST: hàng đợi Codex mất job — tạo lại."
            s.expunge(j)
        if j.status == "done":
            ids = list(j.media_ids or [])
            if not ids:
                return base, "CODEX_EMPTY: Codex không trả ảnh nào."
            res = {**base, "endpoint": "edits" if j.is_edit else "generations", "size": j.size,
                   "media_ids": ids, "media_entries": [{"media_id": m, "mediaType": "image"} for m in ids],
                   "seconds": j.seconds, "attempts": j.attempts}
            if j.inputs:
                res["input_media_ids"] = list(j.inputs)
            return res, None
        if j.status in ("failed", "canceled"):
            return {**base, "attempts": j.attempts}, (j.last_error or "CODEX_FAILED")
        if tick % 5 == 1:  # ~10 s: refresh the note the UI shows
            note = _state_note(j)
            if note != last_note:
                _write_progress(rid, note)
                last_note = note


# ── worker side (main PC) ─────────────────────────────────────────────

def touch_worker(name: str) -> None:
    _worker_seen[name or "worker"] = _now()


def worker_online() -> bool:
    cut = _now() - timedelta(seconds=90)
    return any(t >= cut for t in _worker_seen.values())


def _requeue_expired(s) -> None:
    now = _now()
    for j in s.exec(select(CodexJob).where(CodexJob.status == "running")).all():
        lu = _aware(j.lease_until)
        if lu is not None and lu < now:
            j.status = "queued"
            j.last_error = "CODEX_LEASE_EXPIRED: máy chạy Codex không trả kết quả kịp — xếp lại hàng."
            j.error_kind = "timeout"
            j.next_try_at = now
            s.add(j)
    s.commit()


def _claim_once(worker: str) -> Optional[dict]:
    now = _now()
    with get_session() as s:
        _requeue_expired(s)
        rows = s.exec(select(CodexJob).where(CodexJob.status == "queued").order_by(CodexJob.id)).all()
        for j in rows:
            nt = _aware(j.next_try_at)
            if nt is not None and nt > now:
                continue
            j.status = "running"
            j.lease_until = now + LEASE
            j.started_at = now
            j.attempts += 1
            j.worker = worker[:60]
            s.add(j)
            s.commit()
            s.refresh(j)
            return {"id": j.id, "prompt": j.prompt, "size": j.size, "n": j.n, "is_edit": j.is_edit,
                    "inputs": len(j.inputs or []), "mask": bool(j.mask), "attempt": j.attempts,
                    "model": j.model, "lease_s": int(LEASE.total_seconds())}
    return None


async def claim(worker: str, wait_s: float = 20.0) -> Optional[dict]:
    """Long poll: return the next due job, or None after ``wait_s``."""
    touch_worker(worker)
    deadline = asyncio.get_event_loop().time() + max(0.0, min(wait_s, 50.0))
    while True:
        job = _claim_once(worker)
        if job is not None:
            logger.info("codex-image: job #%s claimed by %s (attempt %s)", job["id"], worker, job["attempt"])
            return job
        left = deadline - asyncio.get_event_loop().time()
        if left <= 0:
            return None
        _wakeup.clear()
        try:
            await asyncio.wait_for(_wakeup.wait(), timeout=min(left, 3.0))
        except asyncio.TimeoutError:
            pass
        touch_worker(worker)


def _running(job_id: int, s) -> CodexJob:
    j = s.get(CodexJob, job_id)
    if j is None:
        raise KeyError("not_found")
    if j.status != "running":
        raise ValueError(f"job is {j.status}")
    return j


def input_media(job_id: int, idx: int) -> str:
    with get_session() as s:
        j = s.get(CodexJob, job_id)
        if j is None:
            raise KeyError("not_found")
        ids = list(j.inputs or [])
        if idx == -1:
            if not j.mask:
                raise KeyError("no_mask")
            return j.mask
        if not 0 <= idx < len(ids):
            raise KeyError("bad_index")
        return ids[idx]


def heartbeat(job_id: int, worker: str) -> dict:
    touch_worker(worker)
    with get_session() as s:
        j = s.get(CodexJob, job_id)
        if j is None:
            raise KeyError("not_found")
        if j.status == "running":
            j.lease_until = _now() + LEASE
            s.add(j)
            s.commit()
        return {"status": j.status}


def complete(job_id: int, images: list[tuple[bytes, str]], worker: str, seconds: Optional[int]) -> dict:
    from flowboard.services import media as media_service

    touch_worker(worker)
    with get_session() as s:
        j = _running(job_id, s)
        ids: list[str] = []
        for raw, mime in images:
            ext = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}.get(mime, ".png")
            mid = str(uuid.uuid4())
            path = media_service.MEDIA_CACHE_DIR / f"{mid}{ext}"
            path.write_bytes(raw)
            s.add(Asset(uuid_media_id=mid, kind="image", local_path=str(path), mime=mime))
            ids.append(mid)
        j.status = "done"
        j.media_ids = ids
        j.finished_at = _now()
        j.seconds = seconds
        j.lease_until = None
        s.add(j)
        s.commit()
    logger.info("codex-image: job #%s done (%d image(s), %ss)", job_id, len(ids), seconds)
    return {"ok": True, "media_ids": ids}


def fail(job_id: int, kind: str, message: str, retry_after_s: Optional[int], worker: str) -> dict:
    touch_worker(worker)
    kind = kind if kind in ("quota", "error", "blocked", "timeout", "bad_input") else "error"
    msg = (message or "").strip()[:500]
    with get_session() as s:
        j = _running(job_id, s)
        j.error_kind = kind
        j.lease_until = None
        final = kind in ("blocked", "bad_input") or (kind in ("error", "timeout") and j.attempts >= MAX_ERROR_ATTEMPTS)
        if final:
            j.status = "failed"
            j.finished_at = _now()
            prefix = {"blocked": "CODEX_BLOCKED", "bad_input": "CODEX_BAD_INPUT"}.get(kind, "CODEX_FAILED")
            j.last_error = f"{prefix}: {msg}" if not msg.startswith("CODEX_") else msg
            if kind in ("error", "timeout"):
                j.last_error += f" (đã thử {j.attempts} lần)"
        else:
            wait = retry_after_s if isinstance(retry_after_s, int) and retry_after_s > 0 else RETRY_DEFAULT_S.get(kind, 300)
            j.status = "queued"
            j.next_try_at = _now() + timedelta(seconds=min(wait, 24 * 3600))
            j.last_error = msg if msg.startswith("CODEX_") else (
                ("CODEX_QUOTA: gói ChatGPT hết lượt tạo ảnh — " if kind == "quota" else "CODEX_ERROR: ") + msg)
        s.add(j)
        s.commit()
        out = {"status": j.status, "next_try_at": _iso(j.next_try_at), "attempts": j.attempts}
    logger.info("codex-image: job #%s %s (%s) → %s", job_id, kind, msg[:120], out["status"])
    return out


def retry_now() -> int:
    """Owner pressed 'Thử lại ngay': clear the back-off of every queued job."""
    n = 0
    with get_session() as s:
        for j in s.exec(select(CodexJob).where(CodexJob.status == "queued")).all():
            if j.next_try_at is not None:
                j.next_try_at = None
                s.add(j)
                n += 1
        s.commit()
    _wakeup.set()
    return n


def status(limit: int = 30) -> dict:
    with get_session() as s:
        active = s.exec(select(CodexJob).where(CodexJob.status.in_(ACTIVE)).order_by(CodexJob.id)).all()
        recent = s.exec(select(CodexJob).where(CodexJob.status.not_in(ACTIVE))
                        .order_by(CodexJob.id.desc()).limit(10)).all()
        day = _now() - timedelta(hours=24)
        done24 = [j for j in s.exec(select(CodexJob).where(CodexJob.status == "done")
                                    .order_by(CodexJob.id.desc()).limit(500)).all()
                  if (_aware(j.finished_at) or day) > day]

    def row(j: CodexJob) -> dict:
        return {"id": j.id, "request_id": j.request_id, "status": j.status, "edit": j.is_edit,
                "size": j.size, "attempts": j.attempts, "next_try_at": _iso(j.next_try_at),
                "error_kind": j.error_kind, "last_error": (j.last_error or "")[:300],
                "created_at": _iso(j.created_at), "seconds": j.seconds}

    secs = [j.seconds for j in done24 if j.seconds]
    return {
        "backend": backend(),
        "worker_online": worker_online(),
        "worker_last_seen": {k: _iso(v) for k, v in _worker_seen.items()},
        "queued": sum(1 for j in active if j.status == "queued"),
        "running": sum(1 for j in active if j.status == "running"),
        "waiting_retry": sum(1 for j in active if j.status == "queued" and _aware(j.next_try_at) and _aware(j.next_try_at) > _now()),
        "done_24h": len(done24),
        "avg_seconds_24h": round(sum(secs) / len(secs)) if secs else None,
        "jobs": [row(j) for j in active[:limit]],
        "recent": [row(j) for j in recent],
    }
