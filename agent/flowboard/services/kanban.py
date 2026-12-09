"""Kanban (Owner 02/12/2026): Trello-style boards for Flowboard.

Who sees what mirrors Flow boards (services/access.py): a board belongs to
its owner, admins see every board, local mode is open.

Live progress: a card's ``node_id`` points at a Flowboard image node. Its
newest Request gives the state (queued/running → "running", done → "done",
failed/timeout → "failed"); the node's ``mediaId`` is the card cover. When
that state changes, the card moves to the list whose ``auto_status`` matches
(only on change, so a card dragged by hand is not yanked back).

Photo review: each product photo is a KanbanPhoto. Rejecting one with a
reason starts a background job: the vision LLM compares the rejected photo
with the approved reference (the card photo flagged ``is_reference``) plus
the reason, writes a fix instruction, and an ``edit_image`` request redoes
just that photo. The result lands back on the photo as "pending" so the
Owner reviews it again.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import unicodedata
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import HTTPException
from sqlmodel import select

from flowboard.db import get_session
from flowboard.db.models import (
    KanbanBoard, KanbanCard, KanbanComment, KanbanList, KanbanPhoto, Node, Request,
)
from flowboard.services import users

logger = logging.getLogger(__name__)

AUTO_STATUSES = ("running", "done", "failed", "complete")
DEFAULT_LISTS = [
    ("Ý tưởng", None), ("Đang tạo ảnh", "running"), ("Chờ duyệt", "done"),
    ("Đã duyệt", None), ("Ảnh sản phẩm", None), ("Hoàn thành", "complete"),
]
REGEN_MODEL = "NANO_BANANA_3"


def now() -> datetime:
    return datetime.now(timezone.utc)


def iso(d: Optional[datetime]) -> Optional[str]:
    if d is None:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.isoformat()


# ── access ────────────────────────────────────────────────────────────────

def me():
    if not users.auth_enabled():
        return None
    return users.get_user(users.current_user_id.get())


def actor_name() -> str:
    u = me()
    if u is None:
        return "Owner" if not users.auth_enabled() else "?"
    return u.display_name or u.username


def can_open(board: Optional[KanbanBoard]) -> bool:
    if board is None:
        return False
    if not users.auth_enabled():
        return True
    u = me()
    if u is None:
        return False
    return u.role == "admin" or board.owner_user_id == u.id


def require_board(board_id: int) -> KanbanBoard:
    with get_session() as s:
        b = s.get(KanbanBoard, board_id)
    if b is None:
        raise HTTPException(404, "kanban board not found")
    if not can_open(b):
        raise HTTPException(403, "Bảng này của người khác")
    return b


def require_card(card_id: int) -> KanbanCard:
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
    if c is None:
        raise HTTPException(404, "card not found")
    require_board(c.board_id)
    return c


def find_card(ref: str, board_id: Optional[int] = None) -> KanbanCard:
    """Card by numeric id or by code (e.g. QB_LNY27_14) among visible boards."""
    if ref.isdigit():
        return require_card(int(ref))
    with get_session() as s:
        q = select(KanbanCard).where(KanbanCard.code == ref)
        if board_id is not None:
            q = q.where(KanbanCard.board_id == board_id)
        rows = s.exec(q.order_by(KanbanCard.id.desc())).all()
        boards = {b.id: b for b in s.exec(select(KanbanBoard)).all()}
    for c in rows:
        if can_open(boards.get(c.board_id)):
            return c
    raise HTTPException(404, f"card {ref} not found")


def visible_boards(include_all: bool = False) -> list[KanbanBoard]:
    with get_session() as s:
        rows = s.exec(select(KanbanBoard).order_by(KanbanBoard.id)).all()
    u = me()
    if u is None:
        return list(rows) if not users.auth_enabled() else []
    out = []
    for b in rows:
        if b.owner_user_id == u.id or (u.role == "admin" and (include_all or b.owner_user_id is None)):
            out.append(b)
    return out


# ── live progress from Flowboard nodes/requests ───────────────────────────

def _latest_request(s, node_id: int) -> Optional[Request]:
    return s.exec(
        select(Request).where(Request.node_id == node_id).order_by(Request.id.desc())
    ).first()


def _node_media(node: Optional[Node]) -> list[str]:
    if node is None:
        return []
    data = node.data or {}
    out = [m for m in (data.get("mediaIds") or []) if isinstance(m, str) and m]
    mid = data.get("mediaId")
    if isinstance(mid, str) and mid and mid not in out:
        out.insert(0, mid)
    return out


def gen_state(s, node_id: Optional[int]) -> Optional[dict]:
    """{status, request_id, type, media_id, error, started_at, finished_at}"""
    if not node_id:
        return None
    node = s.get(Node, node_id)
    if node is None:
        return {"status": "missing", "node_id": node_id}
    req = _latest_request(s, node_id)
    status = "idle"
    if req is not None:
        status = {"queued": "running", "running": "running", "done": "done",
                  "failed": "failed", "timeout": "failed", "canceled": "idle"}.get(req.status, req.status)
    elif node.status == "done" or _node_media(node):
        status = "done"
    elif node.status == "error":
        status = "failed"
    media = _node_media(node)
    return {
        "status": status,
        "node_id": node_id,
        "node_short_id": node.short_id,
        "flow_board_id": node.board_id,
        "request_id": req.id if req else None,
        "request_status": req.status if req else None,
        "type": req.type if req else node.type,
        "variants": int((req.params or {}).get("variant_count") or (node.data or {}).get("variantCount") or 1) if req else len(media) or 1,
        "media_id": media[0] if media else None,
        "media_ids": media,
        "error": (req.error if req and status == "failed" else None) or ((node.data or {}).get("error") if status == "failed" else None),
        "started_at": iso(req.created_at) if req else None,
        "finished_at": iso(req.finished_at) if req else None,
    }


def _refresh_photo(s, p: KanbanPhoto) -> bool:
    """Pull a finished regeneration request into the photo. True if changed."""
    if p.status != "regenerating" or not p.request_id:
        return False
    req = s.get(Request, p.request_id)
    if req is None or req.status in ("queued", "running"):
        return False
    rej = dict(p.reject or {})
    if req.status == "done":
        mids = [m for m in ((req.result or {}).get("media_ids") or []) if isinstance(m, str) and m]
        if mids:
            hist = list(p.history or [])
            hist.append({"media_id": mids[0], "at": iso(now()), "note": f"Tạo lại lần {len(hist) + 1}"})
            p.history = hist
            p.media_id = mids[0]
            p.status = "pending"
            rej.pop("error", None)
        else:
            p.status = "failed"
            rej["error"] = "no_media_returned"
    else:
        p.status = "failed"
        rej["error"] = friendly_error(req.error or req.status)
    p.reject = rej
    p.updated_at = now()
    s.add(p)
    return True


def friendly_error(err: str) -> str:
    """Owner 09/12: raw Google errors ('BOQ_RPC_7_PERMISSION_DENIED — )]}'…') told him nothing."""
    e = str(err or "")
    u = e.upper()
    if "MODEL_ACCESS_DENIED" in u or "PERMISSION_DENIED" in u:
        msg = "Tài khoản Flow không được dùng model Nano Banana Pro (gói Google/extension cũ)"
    elif "QUOTA" in u or "RESOURCE_EXHAUSTED" in u:
        msg = "Tài khoản Flow hết lượt tạo ảnh hôm nay"
    elif "UNUSUAL_ACTIVITY" in u:
        msg = "Google tạm chặn vì tạo dồn dập, thử lại sau ít phút"
    elif "EXTENSION" in u or "NOT_CONNECTED" in u:
        msg = "Extension Flow mất kết nối"
    elif "RESTART" in u or "LOST" in u:
        msg = "Máy chủ khởi động lại giữa chừng"
    elif "TIMEOUT" in u:
        msg = "Quá thời gian chờ Google trả ảnh"
    else:
        return e[:200]
    return f"{msg} — bấm Thử lại. ({e[:60]})"


def resume_regenerations() -> int:
    """After a restart/deploy: photos left 'regenerating' (job lost with the
    old process) are started again instead of spinning forever."""
    todo = []
    with get_session() as s:
        for p in s.exec(select(KanbanPhoto).where(KanbanPhoto.status == "regenerating")).all():
            c = s.get(KanbanCard, p.card_id)
            if c is None or (c.photoset or {}).get("photos", {}).get("white") is not None and not p.reject:
                continue  # photo-set shots: kanban_photoset.resume_all() owns them
            req = s.get(Request, p.request_id) if p.request_id else None
            if req is not None and req.status in ("queued", "running", "done"):
                continue
            if req is not None and not any(k in (req.error or "") for k in ("restart", "lost")):
                continue  # a real failure: _refresh_photo shows it
            p.request_id = None
            s.add(p)
            todo.append(p.id)
        s.commit()
    loop = asyncio.get_event_loop()
    for pid in todo:
        loop.create_task(regenerate_photo(pid, None))
    return len(todo)


def _photo_counts(photos: list[KanbanPhoto]) -> dict:
    out = {"total": 0, "approved": 0, "pending": 0, "rejected": 0, "regenerating": 0, "failed": 0}
    for p in photos:
        if p.is_reference:
            continue
        out["total"] += 1
        out[p.status] = out.get(p.status, 0) + 1
    return out


def sync_board(board_id: int) -> None:
    """Refresh regenerations and auto-move cards whose job state changed."""
    with get_session() as s:
        lists = s.exec(select(KanbanList).where(KanbanList.board_id == board_id)).all()
        by_auto = {l.auto_status: l for l in lists if l.auto_status}
        cards = s.exec(select(KanbanCard).where(KanbanCard.board_id == board_id)).all()
        changed = False
        for c in cards:
            photos = s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == c.id)).all()
            for p in photos:
                changed |= _refresh_photo(s, p)
            key = None
            counts = _photo_counts(photos)
            if counts["total"] and counts["approved"] == counts["total"]:
                key = "complete"
            elif counts["regenerating"]:
                key = "running"
            else:
                g = gen_state(s, c.node_id)
                if g and g["status"] in ("running", "done", "failed"):
                    key = g["status"]
            if key and key != c.auto_key:
                first = c.auto_key is None
                c.auto_key = key
                # First look at a node that had already finished before it was
                # attached: just remember the state, don't yank the card.
                target = None if (first and key in ("done", "failed")) else by_auto.get(key)
                if target is not None and target.id != c.list_id:
                    c.list_id = target.id
                    c.pos = _end_pos(s, target.id)
                c.updated_at = now()
                s.add(c)
                changed = True
        if changed:
            s.commit()


def _end_pos(s, list_id: int) -> float:
    rows = s.exec(select(KanbanCard.pos).where(KanbanCard.list_id == list_id)).all()
    return (max(rows) + 1.0) if rows else 1.0


# ── serialisation ─────────────────────────────────────────────────────────

def _plain(text: str) -> str:
    t = unicodedata.normalize("NFD", (text or "").lower().replace("đ", "d"))
    return "".join(ch for ch in t if unicodedata.category(ch) != "Mn")


def is_white(p: KanbanPhoto) -> bool:
    """Owner 03/12: the white-background nail photo (card cover, first in the list).
    The flagged reference, or a photo labelled "Nen trang"/"Nen sach"/"white"
    that is not a hand/box shot ("Tay - nen trang" is a hand photo)."""
    if p.is_reference:
        return True
    t = _plain(p.label)
    return bool(re.search(r"\b(nen trang|nen sach|white)\b", t)) and not re.search(r"\b(tay|hop|hand|box)\b", t)


def sort_photos(photos: list) -> list:
    """White-background photo first (flagged reference before label match), then by position."""
    return sorted(photos, key=lambda p: (0 if p.is_reference else 1 if is_white(p) else 2, p.pos, p.id or 0))


def photo_out(p: KanbanPhoto) -> dict:
    return {
        "id": p.id, "card_id": p.card_id, "pos": p.pos, "label": p.label,
        "media_id": p.media_id, "node_id": p.node_id, "status": p.status,
        "is_reference": p.is_reference, "is_white": is_white(p), "request_id": p.request_id,
        "reject": p.reject or {}, "history": p.history or [], "updated_at": iso(p.updated_at),
    }


def _photoset_summary(c: KanbanCard) -> Optional[dict]:
    from flowboard.services import kanban_photoset

    return kanban_photoset.summary(c)


def card_out(s, c: KanbanCard, full: bool = False) -> dict:
    photos = sort_photos(s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == c.id)).all())
    g = gen_state(s, c.node_id)
    # Owner 03/12: cover = white-background photo; else the node's newest image; else the first photo.
    cover = next((p.media_id for p in photos if p.media_id and is_white(p)), None)
    if not cover:
        cover = (g or {}).get("media_id")
    if not cover:
        cover = next((p.media_id for p in photos if p.media_id), None)
    n_comments = len(s.exec(select(KanbanComment.id).where(KanbanComment.card_id == c.id)).all())
    out = {
        "id": c.id, "board_id": c.board_id, "list_id": c.list_id, "pos": c.pos,
        "code": c.code, "title": c.title, "description": c.description,
        "labels": c.labels or [], "assignees": c.assignees or [], "due": c.due,
        "checklist": c.checklist or [], "node_id": c.node_id,
        "cover_media_id": cover, "gen": g, "photo_counts": _photo_counts(photos),
        "comment_count": n_comments, "created_by": c.created_by,
        "photoset": _photoset_summary(c),
        "created_at": iso(c.created_at), "updated_at": iso(c.updated_at),
    }
    if full:
        out["photos"] = [photo_out(p) for p in photos]
        cm = s.exec(select(KanbanComment).where(KanbanComment.card_id == c.id).order_by(KanbanComment.id)).all()
        out["comments"] = [{"id": x.id, "author": x.author, "is_agent": x.is_agent, "text": x.text,
                            "created_at": iso(x.created_at)} for x in cm]
    return out


def board_out(board_id: int) -> dict:
    sync_board(board_id)
    with get_session() as s:
        b = s.get(KanbanBoard, board_id)
        lists = s.exec(select(KanbanList).where(KanbanList.board_id == board_id).order_by(KanbanList.pos, KanbanList.id)).all()
        cards = s.exec(select(KanbanCard).where(KanbanCard.board_id == board_id).order_by(KanbanCard.pos, KanbanCard.id)).all()
        return {
            "id": b.id, "name": b.name, "owner_user_id": b.owner_user_id, "flow_board_id": b.flow_board_id,
            "lists": [{"id": l.id, "name": l.name, "pos": l.pos, "auto_status": l.auto_status} for l in lists],
            "cards": [card_out(s, c) for c in cards],
        }


# ── AI analysis + regeneration of one rejected photo ──────────────────────

_ANALYSE_SYSTEM = (
    "You review AI-generated product photos of press-on nails for an online shop. "
    "Image 1 is the REJECTED photo. Image 2 (if given) is the APPROVED reference of the same nail set "
    "(white background) — the nails in the photo must match it exactly (shape, colours, art, which motif is on "
    "which nail and at which end). The owner's reason for rejecting is given. Find the concrete cause and write "
    "a short edit instruction for an image-editing model that fixes ONLY that problem and keeps everything else. "
    "Reply with JSON only: {\"analysis\": \"<1-2 sentences in Vietnamese>\", \"prompt\": \"<edit instruction in English>\"}"
)


def _parse_json(text: str) -> dict:
    m = re.search(r"\{.*\}", text or "", re.S)
    if not m:
        return {}
    try:
        return json.loads(m.group(0))
    except ValueError:
        return {}


async def _analyse(rejected_media: str, ref_media: Optional[str], reason: str, chips: list[str]) -> dict:
    from flowboard.services import media as media_service
    from flowboard.services.llm.registry import run_llm

    paths = []
    for mid in [rejected_media, ref_media]:
        if not mid:
            continue
        p = media_service.cached_path(mid)
        if p is None:
            got = await media_service.fetch_and_cache(mid)
            p = got[2] if got else None
        if p is not None:
            paths.append(str(p.resolve()))
    why = "; ".join([*chips, reason]).strip("; ")
    user = f"Owner's reason: {why or '(no reason given)'}"
    try:
        text = await run_llm("vision", user, system_prompt=_ANALYSE_SYSTEM, attachments=paths, timeout=150.0)
        out = _parse_json(text)
    except Exception as exc:  # noqa: BLE001 — fall back to a plain instruction
        logger.warning("kanban analyse failed: %s", exc)
        out = {}
    prompt = (out.get("prompt") or "").strip()
    analysis = (out.get("analysis") or "").strip()
    if not prompt:
        prompt = (f"Fix this problem: {why}. Make the nails match the reference image exactly "
                  "(shape, colours, nail art, motif positions). Keep the hand, pose, box, background, "
                  "lighting and framing unchanged.")
        analysis = analysis or "Không gọi được AI phân tích, tạo lại theo lý do của anh."
    return {"analysis": analysis, "prompt": prompt}


async def regenerate_photo(photo_id: int, user_id: Optional[int]) -> None:
    token = users.current_user_id.set(user_id)
    try:
        with get_session() as s:
            p = s.get(KanbanPhoto, photo_id)
            if p is None or not p.media_id:
                return
            ref = s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == p.card_id,
                                                   KanbanPhoto.is_reference == True)).first()  # noqa: E712
            ref_media = ref.media_id if ref and ref.id != p.id else None
            rej = dict(p.reject or {})
            source = p.media_id
        res = await _analyse(source, ref_media, rej.get("reason", ""), rej.get("chips") or [])
        params: dict[str, Any] = {
            "prompt": res["prompt"], "source_media_id": source,
            "ref_media_ids": [ref_media] if ref_media else [],
            "aspect_ratio": "IMAGE_ASPECT_RATIO_SQUARE", "image_model": REGEN_MODEL,
            "_kanban_photo_id": photo_id,
        }
        if user_id is not None:
            params["_user_id"] = user_id
        with get_session() as s:
            req = Request(node_id=None, type="edit_image", params=params, status="queued")
            s.add(req)
            s.commit()
            s.refresh(req)
            p = s.get(KanbanPhoto, photo_id)
            rej = dict(p.reject or {})
            rej.update(analysis=res["analysis"], prompt=res["prompt"])
            p.reject = rej
            p.request_id = req.id
            p.updated_at = now()
            s.add(p)
            c = s.get(KanbanCard, p.card_id)
            s.add(KanbanComment(card_id=p.card_id, author="AI", is_agent=True,
                                text=f"Ảnh {p.label or p.id}: {res['analysis']} → đang tạo lại."))
            if c:
                c.updated_at = now()
                s.add(c)
            s.commit()
            rid = req.id
        from flowboard.worker.processor import get_worker
        get_worker().enqueue(rid)
    except Exception as exc:  # noqa: BLE001
        logger.exception("kanban regenerate failed")
        with get_session() as s:
            p = s.get(KanbanPhoto, photo_id)
            if p is not None:
                rej = dict(p.reject or {})
                rej["error"] = str(exc)[:300]
                p.reject = rej
                p.status = "failed"
                s.add(p)
                s.commit()
    finally:
        users.current_user_id.reset(token)


def start_regenerate(photo_id: int) -> None:
    uid = users.current_user_id.get()
    loop = asyncio.get_event_loop()
    loop.create_task(regenerate_photo(photo_id, uid))
