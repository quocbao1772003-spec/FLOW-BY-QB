"""/api/kanban/batch — Redesign hàng loạt (services/kanban_batch.py)."""
from __future__ import annotations

from typing import Any, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from flowboard.services import kanban_batch as kbt
from flowboard.services import users

router = APIRouter(prefix="/api/kanban/batch", tags=["kanban-batch"])


class ItemIn(BaseModel):
    media_id: str = Field(min_length=4, max_length=80)
    sku: str = Field(min_length=2, max_length=40)
    collection: Optional[dict[str, Any]] = None


class BatchIn(BaseModel):
    items: List[ItemIn] = Field(min_length=1, max_length=60)
    collection: dict[str, Any]
    template: str = Field(min_length=3, max_length=40)
    extra: str = Field(default="", max_length=400)
    theme: str = Field(default="", max_length=200)
    model: Optional[str] = Field(default=None, max_length=40)


def _get(bid: str) -> dict:
    try:
        return kbt.load(bid)
    except (KeyError, ValueError):
        raise HTTPException(404, "Không tìm thấy lô")


@router.post("")
async def create(body: BatchIn):  # async: kbt.kick() needs the event loop (a sync route runs in a thread)
    try:
        return kbt.view(kbt.create([i.model_dump() for i in body.items], body.collection, body.template,
                                   body.extra, body.model, body.theme))
    except ValueError as exc:
        raise HTTPException(422, str(exc))


@router.get("")
def list_batches():
    return [{"id": b["id"], "created_at": b["created_at"], "collection": b["collection"],
             "n": len(b["items"]), "done": sum(1 for i in b["items"] if i["state"] in kbt.TERMINAL)}
            for b in kbt.all_batches(users.current_user_id.get())]


@router.get("/next-skus")
def next_skus(prefix: str, collection: str, n: int = 1):
    from flowboard.services import kanban_photoset as ps

    first = ps.next_code(prefix, collection)
    head, _, num = first.rpartition("_")
    try:
        k = int(num)
    except ValueError:
        return {"codes": [first]}
    return {"codes": [f"{head}_{k + j:02d}" for j in range(max(1, min(n, 60)))]}


@router.get("/{bid}")
def get(bid: str):
    return kbt.view(_get(bid))


class SkuIn(BaseModel):
    sku: str = Field(min_length=2, max_length=40)


class ApprovedIn(BaseModel):
    variant: str = Field(min_length=3, max_length=12)
    card_id: Optional[int] = None


async def _act(bid: str, fn):
    _get(bid)
    try:
        return kbt.view(await fn())
    except ValueError as exc:
        raise HTTPException(422, str(exc))


@router.post("/{bid}/items/{i}/stop")
async def stop(bid: str, i: int):
    return await _act(bid, lambda: kbt.stop(bid, i))


@router.post("/{bid}/items/{i}/retry")
async def retry(bid: str, i: int):
    return await _act(bid, lambda: kbt.retry(bid, i))


@router.patch("/{bid}/items/{i}")
async def set_sku(bid: str, i: int, body: SkuIn):
    return await _act(bid, lambda: kbt.set_sku(bid, i, body.sku))


@router.post("/{bid}/items/{i}/approved")
async def approved(bid: str, i: int, body: ApprovedIn):
    return await _act(bid, lambda: kbt.mark_approved(bid, i, body.variant, body.card_id))
