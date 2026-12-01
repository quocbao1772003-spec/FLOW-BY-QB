"""Settings › OpenAI API — shared key pool (Owner 01/12/2026).

  GET    /api/openai-image              pool view: keys (••••1234, who added,
                                        status), models usable, isAdmin
  POST   /api/openai-image/keys         {apiKey} — add to the pool (admin key
                                        = base); tested right away
  DELETE /api/openai-image/keys/{id}    admin: any key; staff: own keys only
  POST   /api/openai-image/keys/{id}/test   GET /v1/models with that key,
                                        refresh status + model list
  POST   /api/openai-image/test         {apiKey} — check a key before adding
Keys are never returned and never logged.
"""
from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from flowboard.services import openai_image as svc
from flowboard.services import openai_keys as pool
from flowboard.services.users import current_user_id

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/openai-image", tags=["openai-image"])

class _KeyBody(BaseModel):
    apiKey: str

def _validate(key: str) -> str:
    key = (key or "").strip()
    if len(key) < 20 or not key.startswith("sk-") or any(c.isspace() for c in key):
        raise HTTPException(400, "API key không hợp lệ — key OpenAI bắt đầu bằng 'sk-' (dán nguyên chuỗi, không có dấu cách).")
    return key

async def _test_and_mark(key_id: int, key: str) -> dict:
    res = await svc.test_key(key)
    if res.get("ok"):
        pool.mark(key_id, "ok", models=res.get("imageModels") or [], tested=True)
    else:
        err = str(res.get("error") or "")
        pool.mark(key_id, pool.status_for_error(err) or "error", err, tested=True)
    return res

@router.get("")
def get_status() -> dict:
    return {**svc.status(current_user_id.get()), "sizes": svc.ASPECT_TO_SIZE}

@router.post("/keys")
async def add_key(body: _KeyBody) -> dict:
    key = _validate(body.apiKey)
    uid = current_user_id.get()
    row = pool.add(uid, key)
    logger.info("openai-image: key #%s added to pool by user=%s (base=%s)", row.id, uid, row.is_base)
    test = await _test_and_mark(row.id, key)
    return {"test": test, **svc.status(uid)}

@router.delete("/keys/{key_id}")
def delete_key(key_id: int) -> dict:
    uid = current_user_id.get()
    try:
        found = pool.delete(key_id, uid)
    except PermissionError as exc:
        raise HTTPException(403, str(exc))
    if not found:
        raise HTTPException(404, "Không tìm thấy key")
    logger.info("openai-image: key #%s removed by user=%s", key_id, uid)
    return svc.status(uid)

@router.post("/keys/{key_id}/test")
async def test_saved(key_id: int) -> dict:
    key = pool.get_plain(key_id)
    if not key:
        raise HTTPException(404, "Không tìm thấy key")
    test = await _test_and_mark(key_id, key)
    return {"test": test, **svc.status(current_user_id.get())}

@router.post("/test")
async def test_typed(body: _KeyBody) -> dict:
    return await svc.test_key(_validate(body.apiKey))
