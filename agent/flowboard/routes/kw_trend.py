"""Chân dung khách hàng · Từ khoá & trend (đọc cache, không gọi Google mỗi lần mở trang).

GET  /api/trend           → {cats: [{key,label}], data: {cat: snapshot}, state}
POST /api/trend/refresh   → (admin) cập nhật ngay ở nền; ?no_ai=1 bỏ khối AI
"""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends

from flowboard.services import access, kw_trend

router = APIRouter(prefix="/api/trend", tags=["kw-trend"])


@router.get("")
def get_trend() -> dict:
    return {"cats": [{"key": k, "label": v["label"]} for k, v in kw_trend.CATS.items()],
            "data": kw_trend.latest(), "state": kw_trend.state()}


@router.post("/refresh", dependencies=[Depends(access.require_admin)])
async def refresh(no_ai: int = 0, cat: str | None = None) -> dict:
    if kw_trend.state()["running"]:
        return {"ok": False, "detail": "running"}
    cats = [cat] if cat in kw_trend.CATS else None
    asyncio.create_task(kw_trend.refresh(cats, ai=not no_ai), name="kw-trend-refresh")
    return {"ok": True, "detail": "started"}
