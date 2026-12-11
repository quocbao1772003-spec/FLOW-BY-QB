"""Media cache routes.

`GET /media/:media_id` streams bytes (cache hit → immediate; miss → one-shot
fetch from GCS then cache). `GET /api/media/:media_id/status` exposes cache
state for the frontend to poll while it waits for a URL to arrive.
"""
from __future__ import annotations

import logging

import asyncio
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, JSONResponse

from flowboard.services import media as media_service
from flowboard.services import r2_store

logger = logging.getLogger(__name__)

bytes_router = APIRouter(tags=["media"])
api_router = APIRouter(prefix="/api/media", tags=["media"])


# 09/12 perf: media ids never change content -> let the browser keep them.
_CACHE_HDR = {"Cache-Control": "private, max-age=31536000, immutable"}
_THUMB_WIDTHS = (160, 320, 480, 800, 1600)
THUMB_DIR = media_service.MEDIA_CACHE_DIR / "thumbs"


# 11/12 perf: server 2 CPU -> threadpool mặc định của asyncio chỉ 6 luồng, bị job nặng (làm sạch ✦,
# soát móng, tải media) chiếm hết nên ?w=480 chờ 40-60s dù thumbnail đã nằm sẵn trên đĩa.
# Thumbnail có sẵn -> trả thẳng (chỉ stat); tạo mới -> pool riêng, không xếp hàng sau job khác.
_THUMB_POOL = None


def _thumb_pool():
    global _THUMB_POOL
    if _THUMB_POOL is None:
        from concurrent.futures import ThreadPoolExecutor
        _THUMB_POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="thumb")
    return _THUMB_POOL


def thumb_ready(src: Path, media_id: str, w: int) -> Optional[Path]:
    out = THUMB_DIR / f"{media_id}_w{w}.jpg"
    try:
        if out.stat().st_mtime >= src.stat().st_mtime:
            return out
    except OSError:
        pass
    return None


async def make_thumb(src: Path, media_id: str, w: int) -> Optional[Path]:
    ready = thumb_ready(src, media_id, w)
    if ready is not None:
        return ready
    return await asyncio.get_running_loop().run_in_executor(_thumb_pool(), _thumb, src, media_id, w)


def pregen_thumbs(src: Path, media_id: str, widths=(480, 320, 800)) -> None:
    """Tạo sẵn thumbnail lúc lưu ảnh (pool riêng, không chặn)."""
    for w in widths:
        if thumb_ready(src, media_id, w) is None:
            _thumb_pool().submit(_thumb, src, media_id, w)


def _thumb(src: Path, media_id: str, w: int) -> Optional[Path]:
    """Downscaled JPEG copy (cached on disk). None when the file is not an image."""
    if src.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
        return None
    out = THUMB_DIR / f"{media_id}_w{w}.jpg"
    if out.exists() and out.stat().st_mtime >= src.stat().st_mtime:
        return out
    try:
        from PIL import Image

        THUMB_DIR.mkdir(parents=True, exist_ok=True)
        with Image.open(src) as im:
            if im.width <= w:
                return None
            im = im.convert("RGB")
            im.thumbnail((w, w * 4))
            tmp = out.with_suffix(".tmp")
            im.save(tmp, "JPEG", quality=84, optimize=True, progressive=True)
            tmp.replace(out)
        return out
    except Exception:
        logger.exception("thumb failed for %s", media_id)
        return None


@bytes_router.get("/media/{media_id:path}")
async def get_media_bytes(media_id: str, w: Optional[int] = None):
    media_id = media_service.normalize_media_id(media_id)
    if not media_service.is_valid_media_id(media_id):
        raise HTTPException(status_code=400, detail="invalid media_id")

    path = media_service.cached_path(media_id, fetch=False)
    if path is None and r2_store.enabled():
        # Bản local đã dọn (09/12: kho media trên R2) → trả thẳng từ media.flowytb.app.
        if w:
            width = next((x for x in _THUMB_WIDTHS if x >= w), _THUMB_WIDTHS[-1])
            rd = r2_store.redirect(THUMB_DIR / f"{media_id}_w{width}.jpg")
            if rd is not None:
                return rd
            path = await asyncio.to_thread(media_service.cached_path, media_id)
        else:
            key = r2_store.find_key(f"media/{media_id}.")
            rd = r2_store.redirect(r2_store.path_for(key)) if key else None
            if rd is not None:
                return rd
    mime = media_service._mime_from_ext(path.suffix) if path is not None else None
    if path is None:
        # Cache miss — try one fetch through the stored URL.
        result = await media_service.fetch_and_cache(media_id)
        if result is None:
            status = media_service.status(media_id)
            return JSONResponse(status_code=404, content=status)
        _bytes, mime, path = result
        path = Path(path)
    if w:
        width = next((x for x in _THUMB_WIDTHS if x >= w), _THUMB_WIDTHS[-1])
        th = await make_thumb(path, media_id, width)
        if th is not None:
            r2_store.note_use(th)
            return FileResponse(path=str(th), media_type="image/jpeg", headers=_CACHE_HDR)
    r2_store.note_use(path)
    return FileResponse(path=str(path), media_type=mime, headers=_CACHE_HDR)


@api_router.get("/{media_id}/status")
def get_media_status(media_id: str):
    media_id = media_service.normalize_media_id(media_id)
    if not media_service.is_valid_media_id(media_id):
        return JSONResponse(
            status_code=400,
            content={"available": False, "has_url": False, "reason": "invalid_id"},
        )
    return media_service.status(media_id)


@api_router.get("/_debug/assets")
def debug_assets():
    """Dev-only dump of every Asset row so we can see what URLs the extension
    has actually pushed to the agent. Remove once media flow is stable.
    """
    from sqlmodel import select as _select

    from flowboard.db import get_session
    from flowboard.db.models import Asset

    with get_session() as s:
        rows = s.exec(_select(Asset)).all()
        return {
            "count": len(rows),
            "rows": [
                {
                    "id": r.id,
                    "media_id": r.uuid_media_id,
                    "has_url": bool(r.url),
                    "url_head": (r.url or "")[:80] if r.url else None,
                    "mime": r.mime,
                    "cached": bool(r.local_path),
                    "node_id": r.node_id,
                }
                for r in rows
            ],
        }
