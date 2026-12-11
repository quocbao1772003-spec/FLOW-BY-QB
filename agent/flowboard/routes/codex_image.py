"""Codex image queue (Owner 08/12/2026) — see services/codex_image.py.

  GET  /api/codex-image                      queue view (any user)
  POST /api/codex-image/retry-now            clear back-off of queued jobs (admin)
  GET  /api/codex-image/fallback             API fallback state (Owner 11/12)
  POST /api/codex-image/fallback {paused}    Telegram Bỏ qua (true) / Đồng ý (false) (admin)
  -- main-PC worker, admin token only --
  POST /api/codex-image/claim?worker=&wait=  long poll → {job} | {job: null}
  GET  /api/codex-image/jobs/{id}/input/{i}  input image bytes (i=-1: mask)
  POST /api/codex-image/jobs/{id}/heartbeat  extend the lease
  POST /api/codex-image/jobs/{id}/done       multipart files[] (PNG) + seconds
  POST /api/codex-image/jobs/{id}/fail       {kind, message, retry_after_s}
"""
from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel

from flowboard.services import codex_image as svc
from flowboard.services import openai_keys
from flowboard.services.users import current_user_id

router = APIRouter(prefix="/api/codex-image", tags=["codex-image"])

MAX_UPLOAD = 40 * 1024 * 1024


def _admin() -> None:
    if not openai_keys.is_admin(current_user_id.get()):
        raise HTTPException(403, "Chỉ admin / máy chạy Codex")


def _guard(fn, *a):
    try:
        return fn(*a)
    except KeyError as exc:
        raise HTTPException(404, str(exc))
    except ValueError as exc:
        raise HTTPException(409, str(exc))


@router.get("")
def get_status() -> dict:
    return svc.status()


@router.post("/retry-now")
def retry_now() -> dict:
    _admin()
    return {"cleared": svc.retry_now()}


class _Fallback(BaseModel):
    paused: bool


@router.get("/fallback")
def get_fallback() -> dict:
    return svc.fallback_state()


@router.post("/fallback")
def set_fallback(body: _Fallback) -> dict:
    _admin()
    return svc.set_paused(body.paused)


@router.post("/claim")
async def claim(worker: str = Query("main-pc", max_length=60), wait: float = Query(20.0, ge=0, le=50)) -> dict:
    _admin()
    return {"job": await svc.claim(worker, wait)}


@router.get("/jobs/{job_id}/input/{idx}")
async def job_input(job_id: int, idx: int) -> Response:
    _admin()
    from flowboard.services.openai_image import OpenAIImageError, _load_media

    mid = _guard(svc.input_media, job_id, idx)
    try:
        data, mime = await _load_media(mid)
    except OpenAIImageError as exc:
        raise HTTPException(404, str(exc))
    return Response(content=data, media_type=mime or "image/png")


@router.post("/jobs/{job_id}/heartbeat")
def heartbeat(job_id: int, worker: str = Query("main-pc", max_length=60)) -> dict:
    _admin()
    return _guard(svc.heartbeat, job_id, worker)


@router.post("/jobs/{job_id}/done")
async def done(job_id: int, files: List[UploadFile] = File(...), seconds: Optional[int] = Form(None),
               worker: str = Form("main-pc")) -> dict:
    _admin()
    images: list[tuple[bytes, str]] = []
    for f in files:
        raw = await f.read()
        if not raw or len(raw) > MAX_UPLOAD:
            raise HTTPException(400, "file rỗng hoặc quá lớn")
        mime = "image/png"
        if raw[:3] == b"\xff\xd8\xff":
            mime = "image/jpeg"
        elif raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
            mime = "image/webp"
        elif raw[:8] != b"\x89PNG\r\n\x1a\n":
            raise HTTPException(400, "không phải ảnh PNG/JPEG/WEBP")
        images.append((raw, mime))
    if not images:
        raise HTTPException(400, "thiếu ảnh")
    return _guard(svc.complete, job_id, images, worker[:60], seconds)


class _Fail(BaseModel):
    kind: str = "error"
    message: str = ""
    retry_after_s: Optional[int] = None
    worker: str = "main-pc"


@router.post("/jobs/{job_id}/fail")
def fail(job_id: int, body: _Fail) -> dict:
    _admin()
    return _guard(svc.fail, job_id, body.kind, body.message, body.retry_after_s, body.worker[:60])
