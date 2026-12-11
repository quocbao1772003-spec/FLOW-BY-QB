"""Claude jobs for the main-PC worker (Owner 11/12/2026) — see services/llm_queue.py.

  GET  /api/llm-queue                        status (admin)
  -- main-PC worker, admin token only --
  POST /api/llm-queue/claim?worker=&wait=    long poll → {job} | {job: null}
  GET  /api/llm-queue/jobs/{id}/input/{i}    attachment bytes
  POST /api/llm-queue/jobs/{id}/heartbeat    extend the lease
  POST /api/llm-queue/jobs/{id}/done         {text, seconds, model_used}
  POST /api/llm-queue/jobs/{id}/fail         {message, retry}
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from flowboard.services import llm_queue as svc
from flowboard.services import openai_keys
from flowboard.services.users import current_user_id

router = APIRouter(prefix="/api/llm-queue", tags=["llm-queue"])


def _admin() -> None:
    if not openai_keys.is_admin(current_user_id.get()):
        raise HTTPException(403, "Chỉ admin / máy chạy Claude")


def _guard(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except KeyError as exc:
        raise HTTPException(404, str(exc))
    except ValueError as exc:
        raise HTTPException(409, str(exc))


@router.get("")
def get_status() -> dict:
    _admin()
    return svc.status()


@router.post("/claim")
async def claim(worker: str = Query("main-pc", max_length=60), wait: float = Query(25.0, ge=0, le=50)) -> dict:
    _admin()
    return {"job": await svc.claim(worker, wait)}


@router.get("/jobs/{job_id}/input/{idx}")
def job_input(job_id: int, idx: int) -> FileResponse:
    _admin()
    p = _guard(svc.attachment, job_id, idx)
    if not p.is_file():
        raise HTTPException(404, "file mất")
    return FileResponse(p)


@router.post("/jobs/{job_id}/heartbeat")
def heartbeat(job_id: int, worker: str = Query("main-pc", max_length=60)) -> dict:
    _admin()
    return _guard(svc.heartbeat, job_id, worker)


class _Done(BaseModel):
    text: str = Field(max_length=400_000)
    seconds: Optional[float] = None
    model_used: str = Field(default="", max_length=80)
    worker: str = Field(default="main-pc", max_length=60)


@router.post("/jobs/{job_id}/done")
def done(job_id: int, body: _Done) -> dict:
    _admin()
    return _guard(svc.complete, job_id, body.text, body.worker, body.seconds, body.model_used)


class _Fail(BaseModel):
    message: str = Field(default="", max_length=2000)
    retry: bool = False
    worker: str = Field(default="main-pc", max_length=60)


@router.post("/jobs/{job_id}/fail")
def fail(job_id: int, body: _Fail) -> dict:
    _admin()
    return _guard(svc.fail, job_id, body.message, body.worker, body.retry)
