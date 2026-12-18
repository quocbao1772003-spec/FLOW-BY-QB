"""Kanban REST API (Owner 02/12/2026). See services/kanban.py.

Cards can be addressed by numeric id or by code (``QB_LNY27_14``) so agents
can upsert/move cards without remembering ids.
"""
from __future__ import annotations

import logging
import re
from typing import Any, List, Optional

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlmodel import select

from flowboard.db import get_session
from flowboard.db.models import (
    KanbanBoard, KanbanCard, KanbanComment, KanbanList, KanbanPhoto, Node,
)
from flowboard.services import access
from flowboard.services import kanban as kb
from flowboard.services import kanban_photoset as ps

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/kanban", tags=["kanban"])


def _uid():
    u = kb.me()
    return u.id if u else None


def _list_in_board(s, board_id: int, ref: Any) -> KanbanList:
    """List by id, or by name (case-insensitive) — agents pass names."""
    lists = s.exec(select(KanbanList).where(KanbanList.board_id == board_id)).all()
    if isinstance(ref, int) or (isinstance(ref, str) and ref.isdigit()):
        for l in lists:
            if l.id == int(ref):
                return l
    if isinstance(ref, str):
        for l in lists:
            if l.name.strip().lower() == ref.strip().lower():
                return l
    raise HTTPException(404, f"list {ref!r} not found in board {board_id}")


def _check_node(node_id: Optional[int]) -> None:
    if node_id:
        access.require_node(node_id)


# ── boards ────────────────────────────────────────────────────────────────

class BoardCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    lists: Optional[list[dict]] = None  # [{name, auto_status}]
    flow_board_id: Optional[int] = None


class BoardUpdate(BaseModel):
    name: Optional[str] = None
    flow_board_id: Optional[int] = None


@router.get("/boards")
def list_boards(all: bool = False):
    out = []
    with get_session() as s:
        for b in kb.visible_boards(all):
            n = len(s.exec(select(KanbanCard.id).where(KanbanCard.board_id == b.id)).all())
            out.append({"id": b.id, "name": b.name, "owner_user_id": b.owner_user_id,
                        "owner_name": kb.owner_name(b.owner_user_id), "can_edit": kb.can_open(b),
                        "can_delete": kb.can_delete(b.owner_user_id),
                        "card_count": n, "created_at": kb.iso(b.created_at)})
    return out


@router.post("/boards")
def create_board(body: BoardCreate):
    if body.flow_board_id:
        access.require_board(body.flow_board_id)
    with get_session() as s:
        b = KanbanBoard(name=body.name.strip(), owner_user_id=_uid(), flow_board_id=body.flow_board_id)
        s.add(b)
        s.commit()
        s.refresh(b)
        spec = body.lists if body.lists is not None else [{"name": n, "auto_status": a} for n, a in kb.DEFAULT_LISTS]
        for i, l in enumerate(spec):
            auto = l.get("auto_status") if l.get("auto_status") in kb.AUTO_STATUSES else None
            s.add(KanbanList(board_id=b.id, name=str(l.get("name") or f"Cột {i + 1}"), pos=float(i + 1), auto_status=auto))
        s.commit()
        bid = b.id
    return kb.board_out(bid)


@router.get("/boards/{board_id}")
def get_board(board_id: int):
    kb.require_board(board_id, view=True)
    return kb.board_out(board_id)


@router.patch("/boards/{board_id}")
def update_board(board_id: int, body: BoardUpdate):
    kb.require_board(board_id)
    if body.flow_board_id:
        access.require_board(body.flow_board_id)
    with get_session() as s:
        b = s.get(KanbanBoard, board_id)
        if body.name is not None and body.name.strip():
            b.name = body.name.strip()
        if body.flow_board_id is not None:
            b.flow_board_id = body.flow_board_id or None
        s.add(b)
        s.commit()
    return kb.board_out(board_id)


def _trash(s, item):
    item.deleted_at = kb.now()
    item.deleted_by = kb.my_id()
    s.add(item)


def _trash_card(s, card):
    kb.require_delete(kb.card_owner_id(card), "thẻ")
    if card.id in ps._RUNNING:
        raise HTTPException(409, "Thẻ đang tạo ảnh")
    for model in (KanbanPhoto, KanbanComment):
        for item in s.exec(select(model).where(model.card_id == card.id)).all():
            _trash(s, item)
    _trash(s, card)


@router.delete("/boards/{board_id}")
def delete_board(board_id: int):
    b0 = kb.require_board(board_id)
    kb.require_delete(b0.owner_user_id, "bảng")
    logger.info("kanban: %s deletes board %s (%s)", kb.actor_name(), board_id, b0.name)
    with get_session() as s:
        cards = s.exec(select(KanbanCard).where(KanbanCard.board_id == board_id)).all()
        for c in cards:
            _trash_card(s, c)
        for column in s.exec(select(KanbanList).where(KanbanList.board_id == board_id)).all():
            _trash(s, column)
        _trash(s, s.get(KanbanBoard, board_id))
        s.commit()
    return {"ok": True}


# ── lists ─────────────────────────────────────────────────────────────────

class ListCreate(BaseModel):
    board_id: int
    name: str = Field(min_length=1, max_length=80)
    auto_status: Optional[str] = None


class ListUpdate(BaseModel):
    name: Optional[str] = None
    pos: Optional[float] = None
    auto_status: Optional[str] = None  # "" clears


@router.post("/lists")
def create_list(body: ListCreate):
    kb.require_board(body.board_id)
    with get_session() as s:
        rows = s.exec(select(KanbanList.pos).where(KanbanList.board_id == body.board_id)).all()
        l = KanbanList(board_id=body.board_id, name=body.name.strip(), pos=(max(rows) + 1.0) if rows else 1.0,
                       auto_status=body.auto_status if body.auto_status in kb.AUTO_STATUSES else None)
        s.add(l)
        s.commit()
        s.refresh(l)
        return {"id": l.id, "name": l.name, "pos": l.pos, "auto_status": l.auto_status}


@router.patch("/lists/{list_id}")
def update_list(list_id: int, body: ListUpdate):
    with get_session() as s:
        l = s.get(KanbanList, list_id)
        if l is None:
            raise HTTPException(404, "list not found")
        kb.require_board(l.board_id)
        if body.name is not None and body.name.strip():
            l.name = body.name.strip()
        if body.pos is not None:
            l.pos = body.pos
        if body.auto_status is not None:
            new = body.auto_status if body.auto_status in kb.AUTO_STATUSES else None
            if new:  # one list per auto state
                for o in s.exec(select(KanbanList).where(KanbanList.board_id == l.board_id,
                                                         KanbanList.auto_status == new)).all():
                    if o.id != l.id:
                        o.auto_status = None
                        s.add(o)
            l.auto_status = new
        s.add(l)
        s.commit()
        return {"id": l.id, "name": l.name, "pos": l.pos, "auto_status": l.auto_status}


@router.delete("/lists/{list_id}")
def delete_list(list_id: int):
    with get_session() as s:
        l = s.get(KanbanList, list_id)
        if l is None:
            raise HTTPException(404, "list not found")
        b0 = kb.require_board(l.board_id)
        kb.require_delete(b0.owner_user_id, "cột")
        if s.exec(select(KanbanCard.id).where(KanbanCard.list_id == list_id)).first():
            raise HTTPException(409, "Cột còn thẻ, chuyển thẻ đi trước khi xoá")
        _trash(s, l)
        s.commit()
    return {"ok": True}


# ── cards ─────────────────────────────────────────────────────────────────

class PhotoIn(BaseModel):
    label: str = ""
    media_id: Optional[str] = None
    node_id: Optional[int] = None
    status: Optional[str] = None
    is_reference: bool = False


class CardUpsert(BaseModel):
    model_config = {"populate_by_name": True}
    board_id: Optional[int] = None
    list_ref: Optional[Any] = Field(default=None, alias="list")  # list id or list name
    code: Optional[str] = None
    title: Optional[str] = None
    description: Optional[str] = None
    labels: Optional[list] = None     # [{text,color}] or ["text"]
    assignees: Optional[list[str]] = None
    due: Optional[str] = None
    checklist: Optional[list] = None  # [{text,done}] or ["text"]
    node_id: Optional[int] = None
    photos: Optional[list[PhotoIn]] = None  # replaces the photo list when given
    pos: Optional[float] = None


def _norm_labels(v: list) -> list:
    out = []
    for x in v:
        if isinstance(x, str) and x.strip():
            out.append({"text": x.strip(), "color": ""})
        elif isinstance(x, dict) and str(x.get("text") or "").strip():
            out.append({"text": str(x["text"]).strip(), "color": str(x.get("color") or "")})
    return out


def _norm_check(v: list) -> list:
    out = []
    for x in v:
        if isinstance(x, str) and x.strip():
            out.append({"text": x.strip(), "done": False})
        elif isinstance(x, dict) and str(x.get("text") or "").strip():
            it = {"text": str(x["text"]).strip(), "done": bool(x.get("done"))}
            if isinstance(x.get("by"), int):
                it["by"] = x["by"]
            out.append(it)
    return out


def _merge_checklist(c: KanbanCard, new: list) -> list:
    """New checklist from the client: items keep their creator; items that
    disappear must be the caller's own (Owner 09/12: delete = creator only)."""
    old = list(c.checklist or [])
    owner = kb.card_owner_id(c)
    pool = {}
    for it in old:
        pool.setdefault(it.get("text"), []).append(it)
    out = []
    for it in new:
        prev = pool.get(it["text"]) or []
        if prev:
            it.setdefault("by", prev.pop(0).get("by"))
            if it.get("by") is None:
                it.pop("by")
        else:
            it["by"] = kb.my_id()
            if it["by"] is None:
                it.pop("by")
        out.append(it)
    for left in pool.values():
        for it in left:
            kb.require_delete(kb.check_owner_id(it, owner), "mục checklist")
    return out


def _apply(s, c: KanbanCard, body: CardUpsert) -> None:
    for f in ("title", "description", "due"):
        v = getattr(body, f)
        if v is not None:
            setattr(c, f, v or ("" if f != "due" else None))
    if body.code is not None:
        c.code = body.code.strip() or None
    if body.labels is not None:
        c.labels = _norm_labels(body.labels)
    if body.assignees is not None:
        c.assignees = [a.strip() for a in body.assignees if isinstance(a, str) and a.strip()]
    if body.checklist is not None:
        c.checklist = _merge_checklist(c, _norm_check(body.checklist))
    if body.node_id is not None:
        _check_node(body.node_id or None)
        c.node_id = body.node_id or None
        c.auto_key = None
    if body.list_ref is not None:
        l = _list_in_board(s, c.board_id, body.list_ref)
        if l.id != c.list_id:
            c.list_id = l.id
            c.pos = kb._end_pos(s, l.id)
    if body.pos is not None:
        c.pos = body.pos
    c.updated_at = kb.now()


def _set_photos(s, card_id: int, photos: list[PhotoIn]) -> None:
    card = s.get(KanbanCard, card_id)
    owner = kb.card_owner_id(card) if card else None
    for p in s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == card_id)).all():
        kb.require_delete(kb.photo_owner_id(p, owner), "ảnh")
        _trash(s, p)
    s.flush()
    for i, p in enumerate(photos):
        _add_photo(s, card_id, p, float(i + 1))


def _add_photo(s, card_id: int, p: PhotoIn, pos: float) -> KanbanPhoto:
    media = p.media_id
    if p.node_id:
        _check_node(p.node_id)
        if not media:
            media = next(iter(kb._node_media(s.get(Node, p.node_id))), None)
    status = p.status if p.status in ("pending", "approved", "rejected", "regenerating", "failed") else (
        "approved" if p.is_reference else "pending")
    row = KanbanPhoto(card_id=card_id, pos=pos, label=p.label, media_id=media, node_id=p.node_id,
                      status=status, is_reference=p.is_reference, created_by_user_id=kb.my_id(),
                      history=[{"media_id": media, "at": kb.iso(kb.now()), "note": "Ảnh gốc"}] if media else [])
    s.add(row)
    return row


@router.post("/cards")
def upsert_card(body: CardUpsert):
    """Create a card, or update the existing card with the same ``code`` on
    that board (idempotent for agents)."""
    if body.board_id is None:
        raise HTTPException(422, "board_id required")
    kb.require_board(body.board_id)
    with get_session() as s:
        c = None
        if body.code:
            c = s.exec(select(KanbanCard).where(KanbanCard.board_id == body.board_id,
                                                KanbanCard.code == body.code.strip())).first()
        created = c is None
        if created:
            if body.list_ref is not None:
                l = _list_in_board(s, body.board_id, body.list_ref)
            else:
                l = s.exec(select(KanbanList).where(KanbanList.board_id == body.board_id)
                           .order_by(KanbanList.pos, KanbanList.id)).first()
                if l is None:
                    raise HTTPException(409, "board has no list")
            c = KanbanCard(board_id=body.board_id, list_id=l.id, pos=kb._end_pos(s, l.id),
                           created_by=kb.actor_name(), created_by_user_id=kb.my_id())
            body = body.model_copy(update={"list_ref": None})
        _apply(s, c, body)
        if not c.title:
            c.title = c.code or "Thẻ mới"
        s.add(c)
        s.commit()
        s.refresh(c)
        if body.photos is not None:
            _set_photos(s, c.id, body.photos)
            s.commit()
        cid = c.id
    kb.sync_board(body.board_id)
    with get_session() as s:
        out = kb.card_out(s, s.get(KanbanCard, cid), full=True)
    out["created"] = created
    return out


@router.get("/cards/{ref}")
def get_card(ref: str, board_id: Optional[int] = None):
    c = kb.find_card(ref, board_id, view=True)
    kb.sync_card(c.id)
    with get_session() as s:
        return kb.card_out(s, s.get(KanbanCard, c.id), full=True)


@router.patch("/cards/{ref}")
def update_card(ref: str, body: CardUpsert):
    c0 = kb.find_card(ref, body.board_id)
    with get_session() as s:
        c = s.get(KanbanCard, c0.id)
        _apply(s, c, body)
        changed = [f for f in ("title", "description", "labels", "assignees", "due", "checklist", "node_id", "list_ref", "photos")
                   if getattr(body, f, None) is not None]
        if changed:
            kb.log(c, "sửa " + ", ".join(changed))
        s.add(c)
        if body.photos is not None:
            _set_photos(s, c.id, body.photos)
        s.commit()
    kb.sync_board(c0.board_id)
    with get_session() as s:
        return kb.card_out(s, s.get(KanbanCard, c0.id), full=True)


class MoveBody(BaseModel):
    model_config = {"populate_by_name": True}
    list_ref: Any = Field(alias="list")
    index: Optional[int] = None  # position inside the target list (0 = top)
    board_id: Optional[int] = None


@router.post("/cards/{ref}/move")
def move_card(ref: str, body: MoveBody):
    c0 = kb.find_card(ref, body.board_id)
    with get_session() as s:
        c = s.get(KanbanCard, c0.id)
        l = _list_in_board(s, c.board_id, body.list_ref)
        others = [x for x in s.exec(select(KanbanCard).where(KanbanCard.list_id == l.id)
                                    .order_by(KanbanCard.pos, KanbanCard.id)).all() if x.id != c.id]
        idx = len(others) if body.index is None else max(0, min(body.index, len(others)))
        others.insert(idx, c)
        for i, x in enumerate(others):
            x.pos = float(i + 1)
            s.add(x)
        if c.list_id != l.id:
            kb.log(c, f"chuyển sang cột {l.name}")
        c.list_id = l.id
        c.updated_at = kb.now()
        s.add(c)
        s.commit()
    with get_session() as s:
        return kb.card_out(s, s.get(KanbanCard, c0.id))


@router.delete("/cards/{ref}")
def delete_card(ref: str, board_id: Optional[int] = None):
    c0 = kb.find_card(ref, board_id)
    kb.require_delete(kb.card_owner_id(c0), "thẻ")
    logger.info("kanban: %s deletes card %s (%s)", kb.actor_name(), c0.id, c0.code)
    with get_session() as s:
        _trash_card(s, s.get(KanbanCard, c0.id))
        s.commit()
    return {"ok": True}


# ── "Thẻ mới" popup: product-photo set (Owner 09/12/2026) ─────────────────

@router.get("/collections")
def list_collections():
    """Collections seen on card codes (QB_LNY27_xx → LNY27) with the next free code."""
    return {"collections": ps.collections(), "shapes": list(ps.SHAPES)}


@router.get("/next-code")
def suggest_code(prefix: str, collection: str):
    if not re.fullmatch(r"[A-Za-z]{2,4}", prefix or "") or not re.fullmatch(r"[A-Za-z0-9]{2,10}", collection or ""):
        raise HTTPException(422, "prefix 2-4 chữ cái, collection 2-10 ký tự")
    return {"code": ps.next_code(prefix, collection)}


@router.get("/code-check")
def check_code(code: str):
    """Is this product code already a Kanban card or a live Shopify SKU?"""
    return ps.code_check(code)


class SuggestIn(BaseModel):
    media_id: str = Field(min_length=8)


_AI_LABEL = {"name": "tên SP", "collection": "collection", "code": "mã SP", "shape": "dáng móng"}


@router.post("/suggest")
async def suggest_fields(body: SuggestIn):
    """AI looks at the dropped white photo and proposes name / collection / code / shape."""
    from flowboard.services import media as media_service

    p = media_service.cached_path(body.media_id)
    if p is None:
        raise HTTPException(422, "Chưa có ảnh (tải ảnh lên lại)")
    return await ps.suggest(str(p.resolve()))


class PhotosetCreate(BaseModel):
    board_id: int
    name: str = Field(default="", max_length=60)
    code: str = Field(default="", max_length=30)
    collection_key: str = ""
    collection_name: str = ""
    shape: str = ""
    white_media_id: str = Field(min_length=8)
    ai_guessed: List[str] = []   # fields the popup filled from /suggest and the user left as is
    # mode 2 "Tạo ảnh mẫu" (Owner 10/12): palette (hex) + design form + which result was chosen
    palette: List[dict] = []
    design_job: str = Field(default="", max_length=24)
    design_variant: str = Field(default="", max_length=12)
    # chế độ C "Móng chân matching" (Owner 18/12): thẻ móng chân, KHÔNG chạy luồng ảnh tay/hộp/thumbnail
    kind: str = Field(default="", max_length=8)


@router.post("/cards/photoset")
async def create_photoset(body: PhotosetCreate):
    # viewing someone else's board is fine: the card goes to a board this account may edit
    kb.require_board(body.board_id, view=True)
    from flowboard.services import media as media_service

    if media_service.cached_path(body.white_media_id) is None:
        raise HTTPException(422, "Chưa có ảnh nền trắng (tải ảnh lên lại)")
    guessed = [g for g in body.ai_guessed if g in _AI_LABEL]
    empty = {"name": not body.name.strip(), "collection": not body.collection_key.strip(),
             "code": not body.code.strip(), "shape": not body.shape.strip()}
    if any(empty.values()):  # Owner 09/12: every field may stay empty — AI fills it from the photo
        sg = await ps.suggest(str(media_service.cached_path(body.white_media_id).resolve()))
        if empty["name"]:
            body.name = sg["name"]
        if empty["collection"]:
            parts = ps.code_parts(body.code) if not empty["code"] else None
            if parts:  # a typed code already names its collection
                known = next((c for c in ps.collections() if c["key"] == parts[1]), None)
                body.collection_key = parts[1]
                body.collection_name = (known or {}).get("name") or (sg["collection_name"] if sg["collection_key"] == parts[1] else "")
            else:
                body.collection_key, body.collection_name = sg["collection_key"], sg["collection_name"]
        if empty["code"]:
            if empty["collection"]:
                body.code = sg["code"]
            elif re.fullmatch(r"[A-Za-z0-9]{2,10}", body.collection_key.strip()):
                same = next((c for c in ps.collections() if c["key"] == body.collection_key.strip().upper()), None)
                body.code = ps.next_code(same["prefix"] if same else sg["prefix"], body.collection_key)
        if empty["shape"]:
            body.shape = sg["shape"] or "almond"
        guessed += [k for k, v in empty.items() if v and k not in guessed]
        if not body.name:
            raise HTTPException(422, "AI chưa đoán được tên từ ảnh — nhập tên (tối đa 2 từ tiếng Anh)")
        if not body.code:
            raise HTTPException(422, "AI chưa đoán được collection/mã — chọn collection hoặc nhập mã")
    name = re.sub(r"\s+", " ", body.name).strip()
    name = " ".join(w[:1].upper() + w[1:] for w in name.split(" "))
    errs = ps.name_errors(name)
    if errs:
        raise HTTPException(422, "; ".join(errs))
    code = body.code.strip().upper()
    if not ps.code_parts(code):
        raise HTTPException(422, "Mã dạng XX_COLL_01 (vd QB_LNY27_21)")
    shape = body.shape.strip().lower()
    if shape not in ps.SHAPES:
        raise HTTPException(422, f"Dáng móng: {', '.join(ps.SHAPES)}")
    white_media = body.white_media_id
    try:  # Owner 09/12: the sample may carry a star mark; clean it once, both lanes use the clean copy
        from flowboard.services import kanban_finish as fin

        png, note = fin.clean_source(media_service.cached_path(white_media).read_bytes())
        if note.startswith("xoá"):
            white_media = ps._save_local_media(png, "image/png")
    except Exception:  # noqa: BLE001 - never block the card on the cleaner
        pass
    chk = ps.code_check(code)
    if chk["used"]:
        raise HTTPException(409, f"Mã {code} đã dùng ({'; '.join(chk['where'])}) — chọn mã khác")
    from flowboard.services import shopify_sku

    if chk["shopify"] is None and shopify_sku.configured():
        raise HTTPException(503, "Chưa kiểm được SKU trên Shopify, thử lại sau ít phút")
    toe, hand_media = body.kind.strip().lower() == "toe", ""
    if toe:
        try:
            from flowboard.services import kanban_design as kd

            tj = kd.load(body.design_job)
        except Exception:  # noqa: BLE001
            tj = {}
        if tj.get("mode") != "toe" or not tj.get("inputs"):
            raise HTTPException(422, "Thẻ móng chân cần chọn 1 ảnh kết quả của chế độ C · Móng chân matching")
        hand_media = tj["inputs"][0]
        shape = "square"
    target = ps.board_for_collection(body.board_id, body.collection_key, body.collection_name)
    kb.require_board(target)  # never write onto a board this account can only view
    cid = ps.create_card(board_id=target, list_id=None, code=code, name=name,
                         collection_key=body.collection_key.strip().upper(),
                         collection_name=body.collection_name.strip(), shape=shape,
                         white_media=white_media, ai_guessed=[_AI_LABEL[g] for g in guessed], kind="toe" if toe else "")
    pal = [{"hex": str(p.get("hex", ""))[:7].upper(), "name": str(p.get("name", ""))[:40]}
           for p in body.palette[:8] if isinstance(p, dict) and re.fullmatch(r"#[0-9A-Fa-f]{6}", str(p.get("hex", "")))]
    if (pal or body.design_job) and not toe:
        extra: dict = {"palette": pal}
        if body.design_job:
            try:
                from flowboard.services import kanban_design as kd

                j = kd.load(body.design_job)
                extra["design"] = {"job": j["id"], "variant": body.design_variant, "inputs": j["inputs"],
                                   "form": j.get("form"), "mode": "tao-anh-mau"}
            except Exception:  # noqa: BLE001
                extra["design"] = {"job": body.design_job, "variant": body.design_variant, "mode": "tao-anh-mau"}
        ps._set_meta(cid, **extra)
        if pal:
            ps._comment(cid, "Bảng màu: " + ", ".join(f"{p['hex']}{(' ' + p['name']) if p['name'] else ''}" for p in pal))
    if guessed:
        ps._comment(cid, "AI tự đoán từ ảnh: " + ", ".join(_AI_LABEL[g] for g in guessed)
                    + f" → tên {name}, mã {code}, collection {body.collection_name or body.collection_key}, dáng {shape}.")
    if toe:
        ps.finish_toe_card(cid, hand_media)
    else:
        ps.start(cid)
    with get_session() as s:
        return kb.card_out(s, s.get(KanbanCard, cid), full=True)


@router.post("/cards/{ref}/photoset/retry")
async def retry_photoset(ref: str):
    c0 = kb.find_card(ref)
    if not (c0.photoset or {}):
        raise HTTPException(409, "Thẻ này không tạo từ popup bộ ảnh SP")
    if c0.id in ps._RUNNING:
        raise HTTPException(409, "Bộ ảnh đang chạy")
    if (c0.photoset or {}).get("kind") == "toe":  # toe card: never the hand pipeline
        from flowboard.services import kanban_toe_photos as ktp

        ktp.start(c0.id)
        return {"ok": True, "retry": 0}
    n = ps.retry_failed(c0.id)
    ps.start(c0.id)
    return {"ok": True, "retry": n}


class ToePhotosIn(BaseModel):
    refs: Optional[List[str]] = None


@router.post("/photoset/{card_id}/toe-photos")
async def toe_photos(card_id: int, body: Optional[ToePhotosIn] = None):
    """(Re)run the 3 foot photos of a toe card (stored random pick + 05); optional ``refs`` overrides, e.g. ["02", "05"]."""
    from flowboard.services import kanban_toe_photos as ktp

    c0 = kb.find_card(str(card_id))
    if (c0.photoset or {}).get("kind") != "toe":
        raise HTTPException(409, "Chỉ thẻ móng chân mới có bộ ảnh chân")
    if c0.id in ps._RUNNING:
        raise HTTPException(409, "Bộ ảnh đang chạy")
    refs = [r for r in ((body.refs if body else None) or []) if r in ktp.REF_KEYS]
    if body and body.refs and not refs:
        raise HTTPException(422, f"refs phải thuộc {list(ktp.REF_KEYS)}")
    ktp.start(c0.id, refs or None)
    return {"ok": True, "refs": refs or ktp.chosen_refs(c0.id)}


@router.get("/thumb-jobs")
def thumb_jobs():
    """Cards whose Canva thumbnail (lane a) waits for the main-machine poller."""
    access.require_admin()
    return {"jobs": ps.thumb_jobs()}


class ThumbStatus(BaseModel):
    status: str = Field(pattern=r"^(pending|retry|running|failed|canva_down)$")
    step: str = ""
    error: str = ""


@router.post("/cards/{ref}/thumb-status")
def thumb_status(ref: str, body: ThumbStatus):
    access.require_admin()
    c0 = kb.find_card(ref)
    if not (c0.photoset or {}).get("source_media"):
        raise HTTPException(409, "Thẻ này chưa có luồng thumbnail")
    return ps.thumb_update(c0.id, body.status, body.step, body.error)


class ThumbIn(BaseModel):
    image_b64: str = Field(min_length=100)
    qa: Optional[dict] = None
    canva: Optional[dict] = None


@router.post("/cards/{ref}/thumb")
def thumb_upload(ref: str, body: ThumbIn):
    access.require_admin()
    import base64

    c0 = kb.find_card(ref)
    if not (c0.photoset or {}).get("source_media"):
        raise HTTPException(409, "Thẻ này chưa có luồng thumbnail")
    raw = base64.b64decode(body.image_b64)
    if raw[:3] != b"\xff\xd8\xff":
        raise HTTPException(422, "thumbnail phải là JPEG")
    return ps.thumb_set(c0.id, raw, {"qa": body.qa, "canva": body.canva})


@router.post("/cards/{ref}/thumb/retry")
def thumb_retry(ref: str):
    c0 = kb.find_card(ref)
    if not (c0.photoset or {}).get("source_media"):
        raise HTTPException(409, "Thẻ này chưa có luồng thumbnail")
    return ps.thumb_update(c0.id, "retry", "Chờ máy chính tách nền Canva (chạy lại)")


@router.get("/cards/{ref}/photoset.zip")
def photoset_zip(ref: str):
    c0 = kb.find_card(ref, view=True)
    try:
        data, fname = ps.zip_bytes(c0.id)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc))
    return Response(content=data, media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{fname}"', "Cache-Control": "no-store"})


# ── comments ──────────────────────────────────────────────────────────────

class CommentIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    author: Optional[str] = None   # agents name themselves ("Phòng Ý tưởng")
    is_agent: bool = False
    board_id: Optional[int] = None


@router.post("/cards/{ref}/comments")
def add_comment(ref: str, body: CommentIn):
    # Owner 09/12: anyone who can see a card may comment on it
    c0 = kb.find_card(ref, body.board_id, view=True)
    with get_session() as s:
        x = KanbanComment(card_id=c0.id, user_id=kb.my_id(), author=(body.author or kb.actor_name())[:80],
                          is_agent=body.is_agent, text=body.text.strip())
        s.add(x)
        c = s.get(KanbanCard, c0.id)
        c.updated_at = kb.now()
        s.add(c)
        s.commit()
        s.refresh(x)
        return {"id": x.id, "author": x.author, "is_agent": x.is_agent, "text": x.text,
                "created_at": kb.iso(x.created_at)}


@router.delete("/comments/{comment_id}")
def delete_comment(comment_id: int):
    with get_session() as s:
        x = s.get(KanbanComment, comment_id)
        if x is None:
            raise HTTPException(404, "comment not found")
        card = kb.require_card(x.card_id, view=True)
        kb.require_delete(kb.comment_owner_id(x, kb.card_owner_id(card)), "bình luận")
        _trash(s, x)
        s.commit()
    return {"ok": True}


# ── photos ────────────────────────────────────────────────────────────────

class PhotoAdd(PhotoIn):
    board_id: Optional[int] = None


@router.post("/cards/{ref}/photos")
def add_photo(ref: str, body: PhotoAdd):
    c0 = kb.find_card(ref, body.board_id)
    if not body.media_id and not body.node_id:
        raise HTTPException(422, "media_id or node_id required")
    with get_session() as s:
        rows = s.exec(select(KanbanPhoto.pos).where(KanbanPhoto.card_id == c0.id)).all()
        p = _add_photo(s, c0.id, body, (max(rows) + 1.0) if rows else 1.0)
        c = s.get(KanbanCard, c0.id)
        kb.log(c, f"thêm ảnh {body.label or ''}".strip())
        s.add(c)
        s.commit()
        s.refresh(p)
        return kb.photo_out(p)


class PhotoUpdate(BaseModel):
    label: Optional[str] = None
    media_id: Optional[str] = None
    is_reference: Optional[bool] = None
    pos: Optional[float] = None


def _photo(photo_id: int) -> KanbanPhoto:
    with get_session() as s:
        p = s.get(KanbanPhoto, photo_id)
    if p is None:
        raise HTTPException(404, "photo not found")
    kb.require_card(p.card_id)
    return p


@router.patch("/photos/{photo_id}")
def update_photo(photo_id: int, body: PhotoUpdate):
    _photo(photo_id)
    with get_session() as s:
        p = s.get(KanbanPhoto, photo_id)
        if body.label is not None:
            p.label = body.label
        if body.pos is not None:
            p.pos = body.pos
        if body.media_id:
            c = s.get(KanbanCard, p.card_id)
            kb.log(c, f"thay ảnh {p.label or p.id}")
            s.add(c)
            hist = list(p.history or [])
            hist.append({"media_id": body.media_id, "at": kb.iso(kb.now()), "note": f"Thay ảnh ({kb.actor_name()})"})
            p.history = hist
            p.media_id = body.media_id
            p.status = "pending"
        if body.is_reference is not None:
            if body.is_reference:
                for o in s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == p.card_id)).all():
                    if o.id != p.id and o.is_reference:
                        o.is_reference = False
                        s.add(o)
            p.is_reference = body.is_reference
        p.updated_at = kb.now()
        s.add(p)
        s.commit()
        s.refresh(p)
        return kb.photo_out(p)


@router.delete("/photos/{photo_id}")
def delete_photo(photo_id: int):
    p0 = _photo(photo_id)
    with get_session() as s:
        card = s.get(KanbanCard, p0.card_id)
        kb.require_delete(kb.photo_owner_id(p0, kb.card_owner_id(card)), "ảnh")
        kb.log(card, f"xoá ảnh {p0.label or p0.id}")
        s.add(card)
        _trash(s, s.get(KanbanPhoto, photo_id))
        s.commit()
    return {"ok": True}


@router.post("/photos/{photo_id}/approve")
def approve_photo(photo_id: int):
    _photo(photo_id)
    with get_session() as s:
        p = s.get(KanbanPhoto, photo_id)
        p.status = "approved"
        p.updated_at = kb.now()
        s.add(p)
        card0 = s.get(KanbanCard, p.card_id)
        kb.log(card0, f"duyệt ảnh {p.label or p.id}")
        s.add(card0)
        s.commit()
        s.refresh(p)
        card = s.get(KanbanCard, p.card_id)
        out = kb.photo_out(p)
    kb.sync_card(card.id)  # 09/12 perf: only this card, not the whole board
    return out


class RejectBody(BaseModel):
    reason: str = ""
    chips: list[str] = Field(default_factory=list)
    regenerate: bool = True
    model: Optional[str] = None  # Owner 11/12: ô chọn model ("auto" | key | "GPT")


class ModelBody(BaseModel):
    model: Optional[str] = None


@router.post("/photos/{photo_id}/reject")
async def reject_photo(photo_id: int, body: RejectBody):
    p0 = _photo(photo_id)
    if not body.reason.strip() and not body.chips:
        raise HTTPException(422, "Cần ghi lý do từ chối")
    if not p0.media_id:
        raise HTTPException(409, "Ảnh chưa có file để tạo lại")
    if p0.status == "regenerating":
        raise HTTPException(409, "Ảnh này đang được tạo lại, chờ kết quả rồi duyệt tiếp")
    toe_ref = _toe_regen_ref(p0) if body.regenerate else None
    with get_session() as s:
        p = s.get(KanbanPhoto, photo_id)
        p.reject = {"reason": body.reason.strip(), "chips": body.chips, "by": kb.actor_name(),
                    "at": kb.iso(kb.now())}
        card0 = s.get(KanbanCard, p.card_id)
        kb.log(card0, f"từ chối ảnh {p.label or p.id}")
        s.add(card0)
        p.status = "regenerating" if body.regenerate and not toe_ref else "rejected"
        p.request_id = None
        p.updated_at = kb.now()
        s.add(p)
        s.add(KanbanComment(card_id=p.card_id, author=kb.actor_name(),
                            text=f"Từ chối ảnh {p.label or p.id}: " + "; ".join([*body.chips, body.reason.strip()]).strip("; ")))
        s.commit()
        s.refresh(p)
        out = kb.photo_out(p)
    if body.regenerate and toe_ref:
        from flowboard.services import kanban_toe_photos as ktp

        ktp.start(p.card_id, [toe_ref], body.reason.strip())
    elif body.regenerate:
        kb.start_regenerate(photo_id, body.model)
    return out


def _toe_regen_ref(p0) -> Optional[str]:
    """Photo of a toe card: regenerate goes to kanban_toe_photos (GPT), never the NB3 hand pipeline."""
    from flowboard.services import kanban_toe_photos as ktp

    is_toe, ref = ktp.toe_photo_ref(p0.id)
    if not is_toe:
        return None
    if ref is None:
        raise HTTPException(400, "Ảnh nền trắng móng chân không tạo lại ở đây — tạo lại bằng chế độ C · Móng chân matching")
    if p0.card_id in ps._RUNNING:
        raise HTTPException(409, "Bộ ảnh chân đang chạy")
    return ref


@router.post("/photos/{photo_id}/regenerate")
async def regenerate_photo(photo_id: int, body: Optional[ModelBody] = None):
    p0 = _photo(photo_id)
    toe_ref = _toe_regen_ref(p0)
    if p0.status != "failed" and not (p0.reject or {}).get("reason") and not (p0.reject or {}).get("chips"):
        raise HTTPException(409, "Chưa có lý do từ chối")  # failed = job died: retry needs no reason
    if p0.status == "regenerating":
        raise HTTPException(409, "Ảnh này đang được tạo lại")
    if toe_ref:
        from flowboard.services import kanban_toe_photos as ktp

        ktp.start(p0.card_id, [toe_ref], str((p0.reject or {}).get("reason") or "").strip())
        return kb.photo_out(p0)
    with get_session() as s:
        p = s.get(KanbanPhoto, photo_id)
        p.status = "regenerating"
        p.request_id = None
        s.add(p)
        s.commit()
        s.refresh(p)
        out = kb.photo_out(p)
    kb.start_regenerate(photo_id, body.model if body else None)
    return out


@router.post("/audit-models")
async def audit_models(dry_run: bool = False):
    """Owner 11/12: rà ảnh tay + hộp đã tạo bằng model khác NB3 -> đánh dấu cần tạo lại bằng NB3."""
    from flowboard.services import kanban_photoset as ps

    if not kb.is_admin():
        raise HTTPException(403, "Chỉ admin")
    return ps.audit_models(dry_run=dry_run)


# ── "Sửa móng này": region edit of one nail (Owner 09/12/2026) ────────────

@router.get("/cards/{ref}/nail-picker")
async def nail_picker(ref: str):
    from flowboard.services import kanban_fixnail as fx

    c0 = kb.find_card(ref, None, view=True)
    try:
        return await fx.picker(c0.id)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


class FixNailBody(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    w: float = Field(gt=0, le=1)
    h: float = Field(gt=0, le=1)
    row: int = Field(ge=0, le=1)
    col: int = Field(ge=0, le=4)
    note: str = ""
    model: Optional[str] = None


@router.post("/photos/{photo_id}/fix-nail")
async def fix_nail(photo_id: int, body: FixNailBody):
    from flowboard.services import kanban_fixnail as fx

    p0 = _photo(photo_id)
    if not p0.media_id or p0.is_reference:
        raise HTTPException(409, "Ảnh này không sửa móng được")
    if p0.status == "regenerating" or ((p0.reject or {}).get("fix") or {}).get("status") == "running":
        raise HTTPException(409, "Ảnh này đang được tạo lại / sửa, chờ xong rồi sửa tiếp")
    if not kb.can_edit(p0):  # Owner 11/12: mỗi ảnh sửa tối đa 1 lần, sau đó chỉ tạo lại mới
        raise HTTPException(409, fx.EDIT_LIMIT_MSG)
    fx.start(photo_id, {"x": body.x, "y": body.y, "w": body.w, "h": body.h}, body.row, body.col, body.note,
             model=body.model)
    with get_session() as s:
        return kb.photo_out(s.get(KanbanPhoto, photo_id))
