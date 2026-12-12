"""Claude jobs run on the MAIN PC (Owner 11/12/2026).

Every Claude call of Flowboard (run_llm vision / auto_prompt / planner, the side-panel AI chat, the assistant)
used to spawn ``claude -p`` inside the server container through the 9router proxy. Owner: drop 9router and
use the Claude subscription Orca is signed in with on the main PC, without copying its credentials to the
server (two places refreshing one OAuth token would log Orca out). Same pattern as the Codex image queue:

  server  ``run(...)`` queues a job (in memory — calls are short and their caller dies with a restart anyway)
          and waits for the answer;
  main PC ``C:/ProgramData/handora-claude-llm/worker.py`` long-polls ``POST /api/llm-queue/claim``, downloads
          the attachments, runs ``claude -p --model <model>`` with the Orca profile and posts the text back.

Models: vision (photos attached / feature "vision") = ``FLOWBOARD_CLAUDE_VISION_MODEL`` (claude-opus-5-5), the
rest = ``FLOWBOARD_CLAUDE_TEXT_MODEL`` (claude-sonnet-5-5). Enabled by ``FLOWBOARD_CLAUDE_VIA=main_pc``.
Fallback (Owner 11/12): 9router stays as the backup. Worker not seen for 2 min, job not claimed within
2 min, worker lease lost, or ``claude -p`` failing (usage limit / error) → ``Fallback`` is raised and the caller
runs the old in-container CLI through 9router (vision tries claude-opus-5-5 there, then sonnet). The source is
logged and kept in ``SOURCE`` ("Orca sub · <model>" / "9router dự phòng · <model>") for the cards.
"""
from __future__ import annotations

import asyncio
import contextvars
import itertools
import logging
import os
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

VISION_MODEL = os.environ.get("FLOWBOARD_CLAUDE_VISION_MODEL", "claude-opus-5-5")
TEXT_MODEL = os.environ.get("FLOWBOARD_CLAUDE_TEXT_MODEL", "claude-sonnet-5-5")
LEASE_S = 120          # worker heartbeats every 30 s; a silent worker loses the job after this
ONLINE_S = 120         # a worker seen in the last 2 min counts as online
CLAIM_WAIT_S = 120     # a job nobody claimed within 2 min goes to 9router
OFFLINE_MSG = ("Máy chính (worker Claude) đang tắt hoặc chưa chạy — AI chưa đọc được. Bật máy chính "
               "(task 'Handora Claude LLM Worker') rồi bấm lại.")

# feature of the current run_llm call (vision | auto_prompt | planner | chat | assistant)
FEATURE: contextvars.ContextVar[str] = contextvars.ContextVar("flowboard_llm_feature", default="")
# where the last Claude call of this task ran: "Orca sub · claude-opus-5-5" / "9router dự phòng · ..."
SOURCE: contextvars.ContextVar[str] = contextvars.ContextVar("flowboard_llm_source", default="")


# Photoset cards (the Owner's Valentine run) set this to 1: their jobs are claimed first by the main-PC worker and
# use their own in-container 9router threads, so a burst of theme-QA calls cannot starve them (12/12).
PRIORITY: contextvars.ContextVar[int] = contextvars.ContextVar("flowboard_llm_priority", default=0)


class Fallback(Exception):
    """The main PC cannot take this job now: run it through 9router (in-container CLI)."""


def note_source(src: str) -> None:
    SOURCE.set(src)
    _stats["last_source"] = src


def enabled() -> bool:
    return (os.environ.get("FLOWBOARD_CLAUDE_VIA") or "").strip().lower() in ("main_pc", "queue", "orca")


def model_for(feature: str, has_images: bool) -> str:
    return VISION_MODEL if (feature == "vision" or has_images) else TEXT_MODEL


@dataclass
class Job:
    id: int
    feature: str
    model: str
    prompt: str
    system_prompt: str
    system_mode: str          # append | replace
    attachments: list[str]
    created: float = field(default_factory=time.time)
    status: str = "queued"     # queued | running | done | failed | canceled
    worker: str = ""
    lease_until: float = 0.0
    attempts: int = 0
    fut: Optional[asyncio.Future] = None
    seconds: Optional[float] = None
    prio: int = 0


_ids = itertools.count(1)
_jobs: dict[int, Job] = {}
_wakeup: Optional[asyncio.Event] = None
_seen: dict[str, float] = {}
_stats = {"done": 0, "failed": 0, "fallback": 0, "last": None, "last_source": ""}


def _ev() -> asyncio.Event:
    global _wakeup
    if _wakeup is None:
        _wakeup = asyncio.Event()
    return _wakeup


def worker_online() -> bool:
    cut = time.time() - ONLINE_S
    return any(t >= cut for t in _seen.values())


def _touch(worker: str) -> None:
    _seen[(worker or "main-pc")[:60]] = time.time()


async def run(prompt: str, *, system_prompt: Optional[str] = None, attachments: Optional[list[str]] = None,
              model: Optional[str] = None, feature: Optional[str] = None, timeout: float = 240.0,
              system_mode: str = "append") -> str:
    """Queue one Claude call for the main PC and wait for its text."""
    feat = feature or FEATURE.get() or "text"
    atts = [str(Path(p).resolve()) for p in (attachments or []) if p and Path(p).is_file()]
    job = Job(id=next(_ids), feature=feat, model=model or model_for(feat, bool(atts)), prompt=prompt or "",
              system_prompt=system_prompt or "", system_mode=system_mode, attachments=atts, prio=PRIORITY.get())
    if not worker_online():
        _stats["fallback"] += 1
        logger.warning("llm-queue: main-PC worker offline -> 9router fallback (feature=%s)", feat)
        raise Fallback("worker offline")
    job.fut = asyncio.get_event_loop().create_future()
    _jobs[job.id] = job
    _ev().set()
    logger.info("llm-queue: job #%s queued feature=%s model=%s images=%d", job.id, feat, job.model, len(atts))
    budget = max(60.0, timeout) + CLAIM_WAIT_S
    t0 = time.time()
    try:
        while True:
            try:
                text = await asyncio.wait_for(asyncio.shield(job.fut), timeout=2.0)
                note_source(f"Orca sub · {job.model}")
                return text
            except asyncio.TimeoutError:
                pass
            age = time.time() - t0
            why = ""
            if job.status == "queued" and age > CLAIM_WAIT_S:
                why = f"not claimed in {CLAIM_WAIT_S} s"
            elif job.status == "running" and job.lease_until < time.time():
                why = f"worker {job.worker} lost the lease"
            elif age > budget:
                why = f"no answer in {int(budget)} s"
            if why:
                job.status = "canceled"
                _stats["fallback"] += 1
                logger.warning("llm-queue: job #%s %s -> 9router fallback", job.id, why)
                raise Fallback(why)
    finally:
        if job.status in ("queued", "running"):
            job.status = "canceled"
        _gc()


def _gc() -> None:
    cut = time.time() - 3600
    for k in [k for k, j in _jobs.items() if j.status not in ("queued", "running") and j.created < cut]:
        _jobs.pop(k, None)


def _claim_once(worker: str) -> Optional[dict]:
    for j in sorted(_jobs.values(), key=lambda x: (-x.prio, x.id)):
        if j.status != "queued" or (j.fut is not None and j.fut.done()):
            continue
        j.status, j.worker, j.lease_until = "running", worker[:60], time.time() + LEASE_S
        j.attempts += 1
        return {"id": j.id, "feature": j.feature, "model": j.model, "prompt": j.prompt,
                "system_prompt": j.system_prompt, "system_mode": j.system_mode,
                "attachments": [Path(p).name for p in j.attachments], "attempt": j.attempts, "lease_s": LEASE_S}
    return None


async def claim(worker: str, wait_s: float = 25.0) -> Optional[dict]:
    _touch(worker)
    loop = asyncio.get_event_loop()
    deadline = loop.time() + max(0.0, min(wait_s, 50.0))
    while True:
        job = _claim_once(worker)
        if job is not None:
            logger.info("llm-queue: job #%s claimed by %s model=%s", job["id"], worker, job["model"])
            return job
        left = deadline - loop.time()
        if left <= 0:
            return None
        _ev().clear()
        try:
            await asyncio.wait_for(_ev().wait(), timeout=min(left, 3.0))
        except asyncio.TimeoutError:
            pass
        _touch(worker)


def _running(job_id: int) -> Job:
    j = _jobs.get(job_id)
    if j is None:
        raise KeyError("not_found")
    if j.status != "running":
        raise ValueError(f"job is {j.status}")
    return j


def attachment(job_id: int, idx: int) -> Path:
    j = _jobs.get(job_id)
    if j is None:
        raise KeyError("not_found")
    if not 0 <= idx < len(j.attachments):
        raise KeyError("bad_index")
    return Path(j.attachments[idx])


def heartbeat(job_id: int, worker: str) -> dict:
    _touch(worker)
    j = _jobs.get(job_id)
    if j is None:
        raise KeyError("not_found")
    if j.status == "running":
        j.lease_until = time.time() + LEASE_S
    return {"status": j.status}


def complete(job_id: int, text: str, worker: str, seconds: Optional[float], model_used: str = "") -> dict:
    _touch(worker)
    j = _running(job_id)
    j.status, j.seconds = "done", seconds
    _stats["done"] += 1
    _stats["last"] = {"id": j.id, "feature": j.feature, "model": model_used or j.model, "worker": worker,
                      "seconds": seconds, "at": datetime.now(timezone.utc).isoformat()}
    logger.info("llm-queue: job #%s done by %s feature=%s model=%s in %ss", j.id, worker, j.feature,
                model_used or j.model, seconds)
    if j.fut is not None and not j.fut.done():
        j.fut.set_result(text)
    return {"status": "done"}


def fail(job_id: int, message: str, worker: str, retry: bool = False) -> dict:
    _touch(worker)
    j = _running(job_id)
    msg = (message or "Claude lỗi trên máy chính")[:600]
    logger.warning("llm-queue: job #%s failed on %s (retry=%s): %s", j.id, worker, retry, msg[:200])
    if retry and j.attempts < 2:
        j.status = "queued"
        _ev().set()
        return {"status": "queued"}
    j.status = "failed"
    _stats["failed"] += 1
    if j.fut is not None and not j.fut.done():
        j.fut.set_exception(Fallback(f"main PC: {msg[:200]}"))
    return {"status": "failed"}


def status() -> dict:
    return {"enabled": enabled(), "worker_online": worker_online(),
            "workers": {k: round(time.time() - t) for k, t in _seen.items()},
            "vision_model": VISION_MODEL, "text_model": TEXT_MODEL,
            "queued": sum(1 for j in _jobs.values() if j.status == "queued"),
            "running": sum(1 for j in _jobs.values() if j.status == "running"), **_stats}
