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
from datetime import datetime, timedelta, timezone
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
# Owner 11/12: ảnh lỗi -> ưu tiên TẠO LẠI MỚI từ ảnh dáng chuẩn; mỗi ảnh chỉ được SỬA (edit) tối đa 1 lần.
MAX_EDITS = 1
AUTO_QA_REGEN_MAX = 2  # QA tự động (ngón cái ngược) tự tạo lại mới tối đa 2 lần / ảnh


def _hist_kind(h: dict) -> str:
    k = h.get("kind")
    if k in ("fresh", "edit"):
        return k
    n = str(h.get("note") or "")
    if n.startswith("Ảnh thô"):
        return "fresh"
    if n.startswith("Sửa 1 móng") or n.startswith("Tạo lại lần"):  # bản cũ: tạo lại = edit chồng
        return "edit"
    return ""  # làm sạch ✦ / ảnh tải lên


def edits_used(p: KanbanPhoto) -> int:
    """Số lần SỬA (edit) trên ảnh hiện tại kể từ lần tạo mới gần nhất."""
    n = 0
    for h in reversed(list(getattr(p, "history", None) or [])):
        k = _hist_kind(h if isinstance(h, dict) else {})
        if k == "fresh":
            break
        if k == "edit":
            n += 1
    return n


def can_edit(p: KanbanPhoto) -> bool:
    return edits_used(p) < MAX_EDITS


def photo_model(p: KanbanPhoto) -> Optional[str]:
    """Model đã vẽ ảnh đang hiện (mục lịch sử gần nhất có ghi model)."""
    for h in reversed(list(p.history or [])):
        if isinstance(h, dict) and h.get("model"):
            return str(h["model"])
        if isinstance(h, dict) and _hist_kind(h):
            return None  # bản vẽ gần nhất không ghi model
    return None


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
    """Owner 09/12 (final): every signed-in account may create, edit, move and
    approve on every board — one shared set of boards on the admin's resources.
    Deleting is separate: only what you created (see ``can_delete``)."""
    return can_view(board)


def my_id() -> Optional[int]:
    u = me()
    return u.id if u else None


def is_admin() -> bool:
    if not users.auth_enabled():
        return True
    u = me()
    return bool(u and u.role == "admin")


def _user_ids_by_name() -> dict[str, int]:
    from flowboard.db.models import User

    with get_session() as s:
        rows = s.exec(select(User)).all()
    out: dict[str, int] = {}
    for u in rows:
        for n in (u.username, u.display_name):
            if n:
                out.setdefault(n.strip().lower(), u.id)
    return out


def card_owner_id(c: KanbanCard, names: Optional[dict] = None) -> Optional[int]:
    """Creator of a card; older cards only stored the name (``created_by``)."""
    if c.created_by_user_id is not None:
        return c.created_by_user_id
    uid = ((c.photoset or {}).get("user_id"))
    if isinstance(uid, int):
        return uid
    names = _user_ids_by_name() if names is None else names
    return names.get((c.created_by or "").strip().lower())


def can_delete(owner_id: Optional[int]) -> bool:
    # Single-user installations have no accounts. On shared boards even admins
    # must own the item, and missing attribution fails closed.
    if not users.auth_enabled():
        return True
    me_id = my_id()
    return me_id is not None and owner_id == me_id


def require_delete(owner_id: Optional[int], what: str) -> None:
    if not can_delete(owner_id):
        raise HTTPException(403, f"Không xoá được {what} do người khác tạo — chỉ người tạo được xoá")


def photo_owner_id(p: KanbanPhoto, card_owner: Optional[int]) -> Optional[int]:
    return p.created_by_user_id if p.created_by_user_id is not None else card_owner


def comment_owner_id(x: KanbanComment, card_owner: Optional[int], names: Optional[dict] = None) -> Optional[int]:
    if x.user_id is not None:
        return x.user_id
    if x.is_agent:  # system notes on a card belong to the card's creator
        return card_owner
    names = _user_ids_by_name() if names is None else names
    return names.get((x.author or "").strip().lower())


def check_owner_id(item: dict, card_owner: Optional[int]) -> Optional[int]:
    by = item.get("by") if isinstance(item, dict) else None
    return by if isinstance(by, int) else card_owner


def log(c: KanbanCard, what: str) -> None:
    """Append to the card's activity log (who changed what); caller commits."""
    act = list(c.activity or [])
    act.append({"at": iso(now()), "by": actor_name(), "by_id": my_id(), "what": what[:300]})
    c.activity = act[-200:]


def can_view(board: Optional[KanbanBoard]) -> bool:
    """Owner 09/12: every signed-in account sees every board (read only).
    Editing still needs ``can_open`` (board owner or admin)."""
    if board is None:
        return False
    if not users.auth_enabled():
        return True
    return me() is not None


def require_board(board_id: int, view: bool = False) -> KanbanBoard:
    with get_session() as s:
        b = s.get(KanbanBoard, board_id)
    if b is None:
        raise HTTPException(404, "kanban board not found")
    if not (can_view(b) if view else can_open(b)):
        raise HTTPException(403, "Bảng này của người khác — chỉ người tạo bảng hoặc admin được sửa")
    return b


def require_card(card_id: int, view: bool = False) -> KanbanCard:
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
    if c is None:
        raise HTTPException(404, "card not found")
    require_board(c.board_id, view=view)
    return c


def find_card(ref: str, board_id: Optional[int] = None, view: bool = False) -> KanbanCard:
    """Card by numeric id or by code (e.g. QB_LNY27_14). ``view`` = read access only."""
    if ref.isdigit():
        return require_card(int(ref), view=view)
    with get_session() as s:
        q = select(KanbanCard).where(KanbanCard.code == ref)
        if board_id is not None:
            q = q.where(KanbanCard.board_id == board_id)
        rows = s.exec(q.order_by(KanbanCard.id.desc())).all()
        boards = {b.id: b for b in s.exec(select(KanbanBoard)).all()}
    ok = can_view if view else can_open
    for c in rows:
        if ok(boards.get(c.board_id)):
            return c
    if not view and any(can_view(boards.get(c.board_id)) for c in rows):
        raise HTTPException(403, "Bảng này của người khác — chỉ người tạo bảng hoặc admin được sửa")
    raise HTTPException(404, f"card {ref} not found")


def visible_boards(include_all: bool = True) -> list[KanbanBoard]:
    """Owner 09/12: every signed-in account sees every board (``include_all`` kept for old callers)."""
    with get_session() as s:
        rows = s.exec(select(KanbanBoard).order_by(KanbanBoard.id)).all()
    return [b for b in rows if can_view(b)]


def owner_name(owner_user_id: Optional[int]) -> str:
    if owner_user_id is None:
        return "Owner"
    u = users.get_user(owner_user_id)
    return (u.display_name or u.username) if u else "?"


def editable_boards() -> list[KanbanBoard]:
    return [b for b in visible_boards() if can_open(b)]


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
    if req is None:  # job row gone: nothing can finish it -> release the flag
        _release_photo(s, p, "Job tạo lại không còn trong hàng đợi")
        return True
    if req.status in ("queued", "running"):
        return False
    if p.id in _LADDER and req.status == "failed" and "UNSAFE" in str(req.error or "").upper():
        return False  # _clean_result is about to resend with a softer prompt
    rej = dict(p.reject or {})
    if req.status == "done":
        mids = [m for m in ((req.result or {}).get("media_ids") or []) if isinstance(m, str) and m]
        if mids:
            hist = list(p.history or [])
            from flowboard.services.kanban_photoset import request_model_label
            kind = "fresh" if rej.get("mode") in ("pose", "fresh") else "edit"
            mlab = request_model_label(req)
            from flowboard.services.kanban_photoset import is_nb3_label
            if is_nb3_label(mlab) is False:  # Owner 11/12: không nhận ảnh model khác NB3
                p.status = "failed"
                rej["error"] = f"WRONG_MODEL: Google trả ảnh {mlab}, không phải Nano Banana 3"
                p.reject = rej
                p.updated_at = now()
                s.add(p)
                return True
            hist.append({"media_id": mids[0], "at": iso(now()), "kind": kind, "model": mlab,
                         "note": (f"Tạo lại mới (lần {len(hist) + 1})" if kind == "fresh"
                                  else f"Sửa ảnh (lần {len(hist) + 1})") + (f" bằng {mlab}" if mlab else "")})
            rej.pop("needs_nb3", None)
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


def is_quota_text(err: Any) -> bool:
    """Out-of-quota failures (raw Google code or the friendly text) are not real errors:
    the photo waits for an account with quota instead of showing "Lỗi" (Owner 09/12)."""
    t = str(err or "")
    u = t.upper()
    return "QUOTA" in u or "RESOURCE_EXHAUSTED" in u or "hết lượt" in t.lower()


def quota_state(nb3: bool = False) -> tuple[bool, Optional[float]]:
    """(an account can generate right now, earliest time an exhausted account reopens).
    ``nb3``: only Nano Banana 3 counts (Owner 11/12: ảnh tay + hộp không hạ model)."""
    import time as _t

    from flowboard.services.flow_client import account_pool as pool

    now = _t.time()
    if nb3:
        try:
            from flowboard.worker.processor import nb3_reopen
            if not pool.connected_clients():
                return True, None  # no extension: the job reports "not connected" itself
            t = nb3_reopen(pool)
            return (True, None) if t is None else (False, t)
        except Exception:  # noqa: BLE001
            return True, None
    try:
        if any(pool.is_available(c, now) for c in pool.connected_clients()):
            return True, None
        untils = [float(i.get("until") or 0) for i in ((pool._state.get("exhausted") or {}).values())]
    except Exception:  # noqa: BLE001 - never block on the pool
        return True, None
    untils = [u for u in untils if u > now]
    return False, (min(untils) if untils else None)


def hhmm_vn(ts: Optional[float]) -> str:
    if not ts:
        return ""
    try:
        from zoneinfo import ZoneInfo
        d = datetime.fromtimestamp(ts, ZoneInfo("Asia/Ho_Chi_Minh"))
    except Exception:  # noqa: BLE001
        d = datetime.fromtimestamp(ts)
    today = datetime.now(d.tzinfo).date()
    return d.strftime("%H:%M") if d.date() == today else d.strftime("%H:%M %d/%m")


def friendly_error(err: str) -> str:
    """Owner 09/12: raw Google errors ('BOQ_RPC_7_PERMISSION_DENIED — )]}'…') told him nothing."""
    e = str(err or "")
    u = e.upper()
    if u.startswith("NB3_QUOTA_WAIT"):
        return e.split(" — ", 1)[0].split(": ", 1)[-1][:300]
    if u.startswith("WRONG_MODEL"):
        return e.split(": ", 1)[-1][:200] + " — đã bỏ ảnh, tự tạo lại bằng NB3."
    if u.startswith("MODEL_QUOTA"):
        # Owner 11/12: model chọn tay hết lượt -> báo rõ + gợi ý model khác.
        return e.split(" — ", 1)[0].split(": ", 1)[-1][:300]
    if u.startswith("ALL_ACCOUNTS_BUSY"):
        # Owner 10/12: chỉ báo khi mọi tài khoản hết lượt/bị chặn, kèm giờ có lượt lại.
        return e.split(" — ", 1)[0].split(": ", 1)[-1][:300]
    if "UNSAFE" in u:
        return ("Google chặn ảnh này vì bộ lọc nội dung (đã tự đổi câu lệnh, seed và model 3 lần vẫn bị chặn). "
                "Bấm Thử lại để chạy thêm, hoặc dùng Sửa móng này / Sửa vùng nhỏ hơn.")
    if "MODEL_ACCESS_DENIED" in u or "PERMISSION_DENIED" in u:
        msg = "Google không cho tài khoản Flow này dùng model đã chọn — đã thử model/tài khoản khác"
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


_ACTIVE_REGEN: set = set()  # photo ids whose regenerate_photo() is planning/enqueuing in THIS process
STALE_REGEN_S = 20 * 60        # 12/12: flag "regenerating" with no live job for this long -> released
STALE_TICK_S = 300


def _release_photo(s, p: KanbanPhoto, why: str) -> None:
    """Drop the 'regenerating' flag of a photo whose job is gone: status failed (reject / Tạo lại work again),
    old image kept, request link cleared. Caller commits."""
    rej = dict(p.reject or {})
    rej["error"] = f"{why} — bấm Tạo lại"
    rej["released_at"] = iso(now())
    p.reject = rej
    p.status = "failed"
    p.request_id = None
    p.updated_at = now()
    s.add(p)
    s.add(KanbanComment(card_id=p.card_id, author="AI", is_agent=True,
                        text=f"Ảnh {p.label or p.id}: {why} → đã nhả cờ 'đang tạo lại', giữ ảnh cũ, bấm Tạo lại để chạy lại."))


def _utc(d: Optional[datetime]) -> Optional[datetime]:
    if d is None:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _regen_alive(s, p: KanbanPhoto) -> bool:
    """True while something in this process can still finish the photo."""
    if p.id in _ACTIVE_REGEN or p.id in _LADDER:
        return True
    if p.request_id:
        req = s.get(Request, p.request_id)
        return req is not None and req.status in ("queued", "running")
    c = s.get(KanbanCard, p.card_id)
    meta = (c.photoset or {}) if c is not None else {}
    if p.id in set((meta.get("photos") or {}).values()):  # photo-set shot: its card job (or quota wait) owns it
        from flowboard.services import kanban_photoset as ps
        return c.id in ps._RUNNING or meta.get("status") == "waiting_quota"
    return False


def sweep_stale_regenerating(max_age_s: float = STALE_REGEN_S) -> int:
    """Release every 'regenerating' photo older than max_age_s with no live job (failed/timeout/cancelled
    request, restart that lost the task, card job died). Finished requests are pulled in first."""
    n = 0
    limit = now() - timedelta(seconds=max_age_s)
    with get_session() as s:
        for p in s.exec(select(KanbanPhoto).where(KanbanPhoto.status == "regenerating")).all():
            at = _utc(p.updated_at)
            if at is not None and at > limit:
                continue
            if _refresh_photo(s, p):
                n += 1
                continue
            if p.status != "regenerating" or _regen_alive(s, p):
                continue
            req = s.get(Request, p.request_id) if p.request_id else None
            why = (f"Job tạo lại kẹt ({friendly_error(req.error or req.status)})" if req is not None
                   else f"Job tạo lại bị mất sau {int(max_age_s // 60)} phút (khởi động lại server / hết lượt / lỗi)")
            _release_photo(s, p, why)
            n += 1
        if n:
            s.commit()
    return n


async def stale_regen_watch() -> None:
    while True:
        await asyncio.sleep(STALE_TICK_S)
        try:
            n = await asyncio.to_thread(sweep_stale_regenerating)
            if n:
                logger.info("kanban stale-regen sweep: released %d photo(s)", n)
        except Exception:  # noqa: BLE001
            logger.exception("kanban stale-regen sweep failed")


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
    out = {"total": 0, "approved": 0, "pending": 0, "rejected": 0, "regenerating": 0, "failed": 0, "waiting": 0}
    for p in photos:
        if p.is_reference:
            continue
        out["total"] += 1
        st = p.status
        if st == "failed" and is_quota_text((p.reject or {}).get("error")):
            st = "waiting"  # out of quota: waits for an account, re-queued by kanban_photoset.quota_watch
        out[st] = out.get(st, 0) + 1
    return out


def _sync_cards(s, cards: list, by_auto: dict, photos_by_card: dict) -> bool:
    changed = False
    for c in cards:
        photos = photos_by_card.get(c.id, [])
        for p in photos:
            changed |= _refresh_photo(s, p)
        key = None
        counts = _photo_counts(photos)
        if counts["total"] and counts["approved"] == counts["total"]:
            key = "complete"
        elif counts["regenerating"] or counts["failed"] or counts["waiting"]:
            # 15/12 Owner: a photo whose (re)generation failed keeps the card in
            # "Đang tạo ảnh" (auto-retried by kanban_photoset.retry_tick) instead of
            # parking it in "Chờ duyệt" with "Lỗi tạo lại".
            key = "running"
        elif (c.auto_key == "running" and counts["pending"]
              and (c.photoset or {}).get("status") not in ("running", "queued")):
            key = "done"  # 09/12: regeneration finished -> back to Cho duyet (was stuck in Dang tao anh)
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
    return changed


def _photos_by_card(s, card_ids: list) -> dict:
    out: dict = {}
    if not card_ids:
        return out
    for p in s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id.in_(card_ids))).all():
        out.setdefault(p.card_id, []).append(p)
    return out


def sync_board(board_id: int) -> None:
    """Refresh regenerations and auto-move cards whose job state changed."""
    with get_session() as s:
        lists = s.exec(select(KanbanList).where(KanbanList.board_id == board_id)).all()
        by_auto = {l.auto_status: l for l in lists if l.auto_status}
        cards = s.exec(select(KanbanCard).where(KanbanCard.board_id == board_id)).all()
        # 09/12 perf: one photo query for the whole board instead of one per card.
        if _sync_cards(s, cards, by_auto, _photos_by_card(s, [c.id for c in cards])):
            s.commit()


def sync_card(card_id: int) -> None:
    """Same as sync_board but for one card (approve/reject of a single photo)."""
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        if c is None:
            return
        lists = s.exec(select(KanbanList).where(KanbanList.board_id == c.board_id)).all()
        by_auto = {l.auto_status: l for l in lists if l.auto_status}
        if _sync_cards(s, [c], by_auto, _photos_by_card(s, [c.id])):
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
        **_model_info(p),
    }


def _model_info(p: KanbanPhoto) -> dict:
    if p.is_reference or is_white(p):
        return {}
    from flowboard.services.kanban_photoset import is_nb3_label
    m = photo_model(p)
    return {"model": m, "model_nb3": is_nb3_label(m), "edits_used": edits_used(p), "can_edit": can_edit(p),
            "needs_nb3": bool((p.reject or {}).get("needs_nb3"))}


def _photoset_summary(c: KanbanCard) -> Optional[dict]:
    from flowboard.services import kanban_photoset

    return kanban_photoset.summary(c)


def card_out(s, c: KanbanCard, full: bool = False, photos: Optional[list] = None,
             n_comments: Optional[int] = None) -> dict:
    if photos is None:
        photos = s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == c.id)).all()
    photos = sort_photos(photos)
    g = gen_state(s, c.node_id)
    # Owner 03/12: cover = white-background photo; else the node's newest image; else the first photo.
    cover = next((p.media_id for p in photos if p.media_id and is_white(p)), None)
    if not cover:
        cover = (g or {}).get("media_id")
    if not cover:
        cover = next((p.media_id for p in photos if p.media_id), None)
    if n_comments is None:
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
    if out["photo_counts"].get("waiting") or (c.photoset or {}).get("status") == "waiting_quota":
        ok, until = quota_state()
        out["quota_retry_at"] = None if ok else until  # epoch s; None = as soon as an account is free
    names = _user_ids_by_name() if full else None
    owner = card_owner_id(c, names) if full else None
    if full:
        out["can_delete"] = can_delete(owner)
        out["photos"] = [dict(photo_out(p), can_delete=can_delete(photo_owner_id(p, owner))) for p in photos]
        cm = s.exec(select(KanbanComment).where(KanbanComment.card_id == c.id).order_by(KanbanComment.id)).all()
        out["comments"] = [{"id": x.id, "author": x.author, "is_agent": x.is_agent, "text": x.text,
                            "created_at": iso(x.created_at),
                            "can_delete": can_delete(comment_owner_id(x, owner, names))} for x in cm]
        out["checklist"] = [dict(it, can_delete=can_delete(check_owner_id(it, owner))) for it in (c.checklist or [])]
        out["activity"] = list(c.activity or [])[-50:]
    return out


def board_out(board_id: int) -> dict:
    sync_board(board_id)
    with get_session() as s:
        b = s.get(KanbanBoard, board_id)
        lists = s.exec(select(KanbanList).where(KanbanList.board_id == board_id).order_by(KanbanList.pos, KanbanList.id)).all()
        cards = s.exec(select(KanbanCard).where(KanbanCard.board_id == board_id).order_by(KanbanCard.pos, KanbanCard.id)).all()
        ids = [c.id for c in cards]
        photos = _photos_by_card(s, ids)
        n_cm: dict = {}
        if ids:
            for cid in s.exec(select(KanbanComment.card_id).where(KanbanComment.card_id.in_(ids))).all():
                n_cm[cid] = n_cm.get(cid, 0) + 1
        return {
            "id": b.id, "name": b.name, "owner_user_id": b.owner_user_id, "flow_board_id": b.flow_board_id,
            "owner_name": owner_name(b.owner_user_id), "can_edit": can_open(b),
            "can_delete": can_delete(b.owner_user_id),
            "lists": [{"id": l.id, "name": l.name, "pos": l.pos, "auto_status": l.auto_status} for l in lists],
            "cards": [card_out(s, c, photos=photos.get(c.id, []), n_comments=n_cm.get(c.id, 0)) for c in cards],
        }


# ── AI analysis + regeneration of one rejected photo ──────────────────────

_ANALYSE_SYSTEM = (
    "You review AI-generated product photos of press-on nails for an online shop. "
    "Two pictures are attached. The FIRST attachment is the REJECTED product photo (a hand wearing the nails, "
    "or nails in a box — its label is given). The SECOND attachment, if present, is the white-background "
    "flat-lay of the 10 nails: it is only the DESIGN reference (shape, colours, art, which motif is on which nail "
    "and at which end). Never describe the rejected photo as a flat-lay and never ask to turn it into one. "
    "The owner's reason for rejecting is given. Find the concrete cause and write a short edit instruction for an "
    "image-editing model that fixes ONLY that problem and keeps everything else. In the instruction call the "
    "pictures 'the photo' and 'the flat-lay nail image' — never 'Image 1' / 'Image 2'. "
    "Reply with JSON only: {\"analysis\": \"<1-2 sentences in Vietnamese>\", \"prompt\": \"<edit instruction in English>\"}"
)

# Reasons that an edit cannot fix: the pose/hand itself is wrong → redo the shot
# from the official pose reference (same pipeline as the "+ Thẻ mới" popup).
_POSE_WORDS = ("dáng", "tư thế", "pose", "ngón thừa", "thừa ngón", "6 ngón", "sáu ngón", "bàn tay")
_DESIGN_CACHE: dict[int, dict] = {}
_BG: set = set()
_LADDER: set = set()  # photo ids whose UNSAFE retry ladder is running
_STAR_CHIP = "dấu ✦"


def _shot_for(label: Optional[str]):
    from flowboard.services.kanban_photoset import SHOTS
    lab = (label or "").strip().lower()
    for sh in SHOTS:
        if lab == sh[3].lower():
            return sh
    return None


def _parse_json(text: str) -> dict:
    m = re.search(r"\{.*\}", text or "", re.S)
    if not m:
        return {}
    try:
        return json.loads(m.group(0))
    except ValueError:
        return {}


async def _analyse(rejected_media: str, ref_media: Optional[str], reason: str, chips: list[str],
                   label: str = "") -> dict:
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
    user = (f"Rejected photo label: {label or '(none)'}\n"
            f"Owner's reason: {why or '(no reason given)'}")
    try:
        text = await run_llm("vision", user, system_prompt=_ANALYSE_SYSTEM, attachments=paths, timeout=150.0)
        out = _parse_json(text)
    except Exception as exc:  # noqa: BLE001 — fall back to a plain instruction
        logger.warning("kanban analyse failed: %s", exc)
        out = {}
    prompt = (out.get("prompt") or "").strip()
    analysis = (out.get("analysis") or "").strip()
    if not prompt:
        prompt = (f"Fix this problem: {why}. Make the nails match the flat-lay nail image exactly "
                  "(shape, colours, nail art, motif positions). Keep the hand, pose, box, background, "
                  "lighting and framing unchanged.")
        analysis = analysis or "Không gọi được AI phân tích, tạo lại theo lý do của anh."
    return {"analysis": analysis, "prompt": prompt}


async def _plan_regen(p: KanbanPhoto, card: Optional[KanbanCard], ref_media: Optional[str]) -> dict:
    """Decide source/prompt for one regeneration. Returns {source, prompt, analysis, mode}."""
    rej = dict(p.reject or {})
    # "Thử lại" after a failed attempt: same plan again — re-analysing gave a
    # different (sometimes wrong) instruction each time.
    if rej.get("prompt") and rej.get("error") and rej.get("source") and (rej.get("mode") != "edit" or can_edit(p)):
        return {"source": rej["source"], "prompt": rej["prompt"], "analysis": None, "mode": rej.get("mode") or "edit",
                "ref": rej.get("ref")}
    reason = " ".join([*(rej.get("chips") or []), rej.get("reason") or ""]).lower()
    shot = _shot_for(p.label)
    from flowboard.services import kanban_photoset as ps
    meta = dict((card.photoset if card else None) or {})
    # Orientation-matched reference (Owner 09/12 "ngược design móng"): fingers-up shots get the
    # flat-lay with every nail turned 180° by code, so no model has to rotate anything.
    sref, turned = ref_media, False
    if shot and ref_media and card is not None and meta.get("photos"):
        wp = await ps._media_path(ref_media)
        if wp is not None:
            orefs = await ps.shot_refs(card.id, ref_media, wp, meta.get("design") or {})
            sref, turned = ps.ref_for_shot(orefs, shot[1])
            sref = sref or ref_media
    # Owner 11/12: ảnh lỗi -> ƯU TIÊN TẠO LẠI MỚI từ ảnh dáng chuẩn (không sửa chồng). Chỉ ảnh không thuộc
    # bộ ảnh chuẩn (không có ảnh dáng) mới phải sửa, và mỗi ảnh chỉ được sửa 1 lần.
    hint = ""
    if shot and ref_media:
        try:
            res0 = await _analyse(p.media_id, sref, rej.get("reason", ""), rej.get("chips") or [], p.label or "")
        except Exception:  # noqa: BLE001
            res0 = {"analysis": "", "prompt": ""}
        hint = (res0.get("prompt") or "").strip()
        rej["_analysis"] = (res0.get("analysis") or "").strip()
    if shot and ref_media:
        key, ref, row, label, _suffix, _amin = shot
        src = ps._node_media(ps.ref_nodes()[ref])
        if src:
            name = meta.get("name") or (card.title if card else "") or "press-on nails"
            shape = meta.get("shape") or "almond"
            design = meta.get("design")
            if not (isinstance(design, dict) and design.get("top") and design.get("bottom")):
                design = (_DESIGN_CACHE.get(card.id) if card else None)  # mode-2 meta["design"] = job link, no rows
            if row is not None and not design:
                wp = await ps._media_path(ref_media)
                design = await ps.read_design(str(wp.resolve()), name) if wp else ps._fallback_design()
                if card:
                    _DESIGN_CACHE[card.id] = design
            extra = (("A previous render of this photo was rejected. Avoid that mistake: " + hint[:600]) if hint else "")
            prompt = (ps.box_prompt(name, shape) + (" " + extra if extra else "")) if row is None else                 ps.hand_prompt(name, shape, design, ref, row, ready=turned, extra=extra)
            why = rej.get("_analysis") or ""
            return {"source": src, "prompt": prompt, "mode": "fresh", "ref": sref,
                    "analysis": (why + " " if why else "") + f"→ TẠO LẠI MỚI từ ảnh dáng chuẩn (ref {ref}) + ảnh nền trắng "
                                "bằng Nano Banana 3 (không sửa chồng lên ảnh lỗi)."}
    if not can_edit(p):
        raise RuntimeError("EDIT_LIMIT: Ảnh này đã được sửa 1 lần và không có ảnh dáng chuẩn để tạo lại mới — "
                           "tải ảnh khác lên thay.")
    res = await _analyse(p.media_id, sref, rej.get("reason", ""), rej.get("chips") or [], p.label or "")
    prompt = res["prompt"]
    if turned:
        prompt += (" The flat-lay nail image is already turned like the upright fingers: on each reference nail the "
                   "pointed free edge is at the top. Copy every nail as it appears there; do not rotate or flip designs.")
    return {"source": p.media_id, "prompt": prompt, "analysis": res["analysis"] + " (sửa 1 lần duy nhất)",
            "mode": "edit", "ref": sref}


async def _clean_result(photo_id: int, rid: int, amin: float) -> None:
    """Wait for the request, then strip the ✦ / AI badge like the photoset pipeline."""
    from flowboard.services import kanban_finish as fin
    from flowboard.services import kanban_photoset as ps
    _LADDER.add(photo_id)
    try:
        await _clean_result_inner(photo_id, rid, amin, fin, ps)
    finally:
        _LADDER.discard(photo_id)
        with get_session() as s:  # pull the final state now (marks failed with the friendly text)
            p = s.get(KanbanPhoto, photo_id)
            if p is not None and _refresh_photo(s, p):
                s.commit()
    try:  # Owner 09/12: thumb checked on its own after every regeneration
        from flowboard.services import kanban_fixnail as fx
        await fx.thumb_guard(photo_id, users.current_user_id.get())
    except Exception:  # noqa: BLE001
        logger.exception("thumb guard failed")


async def _clean_result_inner(photo_id: int, rid: int, amin: float, fin, ps) -> None:
    t0 = asyncio.get_event_loop().time()
    step = 0
    while asyncio.get_event_loop().time() - t0 < 2400:
        await asyncio.sleep(5)
        with get_session() as s:
            r = s.get(Request, rid)
            if r is not None and r.status == "failed" and ps.is_unsafe(r.error) and step < len(ps.UNSAFE_LADDER):
                # Owner 09/12: UNSAFE_GENERATION -> softer prompt / new seed / NB2.1, automatically.
                level, model = ps.UNSAFE_LADDER[step]
                step += 1
                p = s.get(KanbanPhoto, photo_id)
                if p is None or p.request_id != rid:
                    return
                params = dict(r.params or {})
                params["prompt"] = ps.safe_prompt((p.reject or {}).get("prompt") or params.get("prompt") or "", level)
                params["image_model"], params["_nb3_only"] = ps.MODEL, True  # Owner 11/12: chỉ NB3
                nreq = Request(node_id=None, type="edit_image", params=params, status="queued")
                s.add(nreq)
                s.commit()
                s.refresh(nreq)
                rid = nreq.id
                p.request_id = rid
                s.add(p)
                s.add(KanbanComment(card_id=p.card_id, author="AI", is_agent=True,
                                    text=f"Ảnh {p.label or p.id}: Google chặn (bộ lọc nội dung) → tự đổi câu lệnh "
                                         f"(vẫn Nano Banana 3), thử lại lần {step}."))
                s.commit()
                from flowboard.worker.processor import get_worker
                get_worker().enqueue(rid)
                continue
            if r is None or r.status in ("failed", "timeout", "canceled"):
                return
            if r.status != "done":
                continue
            mids = [m for m in ((r.result or {}).get("media_ids") or []) if isinstance(m, str) and m]
        if not mids:
            return
        raw = mids[0]
        path = await ps._media_path(raw)
        if path is None:
            return
        try:
            png, note = await asyncio.to_thread(fin.clean, path.read_bytes(), amin)
        except Exception as exc:  # noqa: BLE001
            logger.warning("kanban clean failed: %s", exc)
            return
        clean = ps._save_local_media(png)
        with get_session() as s:
            p = s.get(KanbanPhoto, photo_id)
            if p is None or p.request_id != rid:
                return
            _refresh_photo(s, p)  # pull the raw result first if the board has not yet
            if p.media_id != raw:
                s.commit()
                return
            hist = list(p.history or [])
            hist.append({"media_id": clean, "at": iso(now()), "note": "Đã làm sạch: " + note})
            p.history = hist
            p.media_id = clean
            p.updated_at = now()
            s.add(p)
            s.commit()
        if STAR_LEFT in note or LOW_RES in note:
            _star_left(photo_id, clean, low=LOW_RES in note)
            return
        try:
            await _auto_qa(photo_id, clean, ps)
        except Exception:  # noqa: BLE001
            logger.exception("auto QA after regenerate failed")
        return


QA_RETRY_MAX = 2
STAR_LEFT = "CÒN ✦"
STAR_ERR = "STAR_LEFT: còn dấu ✦ sau khi làm sạch"
LOW_RES = "ẢNH THÔ NHỎ"
LOW_ERR = "LOW_RES: ảnh thô Flow < 1024px (bản xem trước 512 nhiễu) - không phóng 2048, không tự tạo lại"


def _star_left(photo_id: int, media_id: str, low: bool = False) -> None:
    """A photo that still carries the Nano Banana ✦ after clean-up must not reach the Owner:
    fail it with a retry marker so retry_tick redraws it (max RETRY_MAX tries)."""
    with get_session() as s:
        p = s.get(KanbanPhoto, photo_id)
        if p is None or p.media_id != media_id:
            return
        rej = dict(p.reject or {})
        rej["error"] = LOW_ERR if low else STAR_ERR
        p.reject, p.status, p.updated_at = rej, "failed", now()
        s.add(p)
        s.add(KanbanComment(card_id=p.card_id, author="AI", is_agent=True,
                            text=(f"Ảnh {p.label or p.id}: ảnh thô Flow chỉ <1024px (bản xem trước nhiễu) → không phóng 2048, không gửi duyệt, KHÔNG tự tạo lại; bấm Tạo lại nếu muốn (cập nhật extension 0.2.20 trước)."
                                  if low else f"Ảnh {p.label or p.id}: còn dấu ✦ sau khi làm sạch → không gửi duyệt, tự tạo lại.")))
        s.commit()


def _needs_clean(p: KanbanPhoto) -> bool:
    """The newest history entry is a raw model result (kind fresh/edit) that no clean-up note followed."""
    h = list(p.history or [])
    return bool(h) and h[-1].get("kind") in ("fresh", "edit") and h[-1].get("media_id") == p.media_id


async def clean_tick() -> int:
    """Safety net (16/12/2026): a regenerated photo whose _clean_result task died (server restart,
    media not readable yet, race with the board sync) stayed raw with the ✦ on it. Clean up to
    2 such photos per tick, then run the QA like the normal path."""
    from flowboard.services import kanban_finish as fin
    from flowboard.services import kanban_photoset as ps

    cutoff = now() - timedelta(seconds=120)
    with get_session() as s:
        rows = [p for p in s.exec(select(KanbanPhoto).where(KanbanPhoto.status == "pending")).all()
                if not p.is_reference and p.media_id and _needs_clean(p) and p.updated_at and p.updated_at < cutoff
                and p.id not in _LADDER and p.id not in _ACTIVE_REGEN]
        todo = [(p.id, p.media_id, p.label) for p in rows[:2]]
    done = 0
    for pid, raw_mid, label in todo:
        try:
            path = await ps._media_path(raw_mid)
            if path is None:
                continue
            shot = _shot_for(label)
            png, note = await asyncio.to_thread(fin.clean, path.read_bytes(), shot[5] if shot else 0.10)
            clean = ps._save_local_media(png)
            with get_session() as s:
                p = s.get(KanbanPhoto, pid)
                if p is None or p.media_id != raw_mid or p.status != "pending":
                    continue
                hist = list(p.history or [])
                hist.append({"media_id": clean, "at": iso(now()), "note": "Đã làm sạch (bù): " + note})
                p.history, p.media_id, p.updated_at = hist, clean, now()
                s.add(p)
                s.commit()
            done += 1
            if STAR_LEFT in note or LOW_RES in note:
                _star_left(pid, clean, low=LOW_RES in note)
            else:
                await _auto_qa(pid, clean, ps)
        except Exception:  # noqa: BLE001
            logger.exception("clean_tick failed for photo %s", pid)
    return done


async def _auto_qa(photo_id: int, media_id: str, ps) -> None:
    """Owner 15/12: the reject->regenerate path had NO grader. Check french/band ratio (>10% off the flat-lay)
    and, for the box shot, tilt/offset vs the official box photo; bad -> regenerate again (max QA_RETRY_MAX)."""
    with get_session() as s:
        p = s.get(KanbanPhoto, photo_id)
        if p is None or p.media_id != media_id:
            return
        card = s.get(KanbanCard, p.card_id)
        ref = s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == p.card_id,
                                               KanbanPhoto.is_reference == True)).first()  # noqa: E712
        white = ((card.photoset or {}) if card else {}).get("source_media") or (ref.media_id if ref else None)
        label, rej, cid = p.label, dict(p.reject or {}), p.card_id
    shot = _shot_for(label)
    if not shot or not white:
        return
    row = shot[2]
    if (rej.get("qa_n") or 0) >= QA_RETRY_MAX:
        return
    photo_path, white_path = await ps._media_path(media_id), await ps._media_path(white)
    if photo_path is None or white_path is None:
        return
    box_ref = None
    if row is None:
        nid = ps.ref_nodes().get(shot[1])
        bp = await ps._media_path(ps._node_media(nid)) if nid else None
        box_ref = str(bp.resolve()) if bp else None
    qa = await ps.qa_photo(str(photo_path.resolve()), str(white_path.resolve()), row, False, box_ref)
    bad = []
    if qa.get("band_wrong"):
        bad.append("tỷ lệ french/đường chia lệch >10% (" + ", ".join(qa["band_wrong"]) + ")")
    if qa.get("box_off"):
        bad.append("hộp nghiêng/lệch so với ảnh hộp chuẩn")
    if not bad:
        return
    n = (rej.get("qa_n") or 0) + 1
    hint = ""
    if qa.get("band_wrong"):
        hint += ("Copy the exact position of every French tip / band / dividing line from the flat-lay nail image: "
                 "a tip that ends mid-nail (about 50% of the length from the free edge) must end mid-nail, like the thumb. ")
    if qa.get("box_off"):
        hint += ("Keep the box, tray and lid straight, same position, size and camera angle as the official box photo. ")
    with get_session() as s:
        p = s.get(KanbanPhoto, photo_id)
        if p is None or p.media_id != media_id:
            return
        r2 = dict(p.reject or {})
        r2["qa_n"] = n
        r2["reason"] = ((r2.get("reason") or "") + " | AI soát: " + "; ".join(bad) + ". " + hint).strip()[:900]
        p.reject, p.status, p.updated_at = r2, "regenerating", now()
        s.add(p)
        s.add(KanbanComment(card_id=cid, author="AI", is_agent=True,
                            text=f"Ảnh {label}: AI soát thấy " + "; ".join(bad) + f" → tự tạo lại ({n}/{QA_RETRY_MAX})."))
        s.commit()
    start_regenerate(photo_id, None)


async def regenerate_photo(photo_id: int, user_id: Optional[int], model: Optional[str] = None) -> None:
    token = users.current_user_id.set(user_id)
    _ACTIVE_REGEN.add(photo_id)
    try:
        with get_session() as s:
            p = s.get(KanbanPhoto, photo_id)
            if p is None or not p.media_id:
                return
            ref = s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == p.card_id,
                                                   KanbanPhoto.is_reference == True)).first()  # noqa: E712
            ref_media = ref.media_id if ref and ref.id != p.id else None
            card = s.get(KanbanCard, p.card_id)
            # photo 1 may now be the Canva thumbnail: shots keep the original sample as reference
            src0 = ((card.photoset or {}) if card is not None else {}).get("source_media")
            if src0 and ref_media:
                ref_media = src0
            s.expunge(p)
            if card is not None:
                s.expunge(card)
        shot = _shot_for(p.label)
        amin = shot[5] if shot else 0.10
        if await _star_only_fix(p, amin):
            return
        plan = await _plan_regen(p, card, ref_media)
        params: dict[str, Any] = {
            "prompt": _ps().safe_prompt(plan["prompt"]), "source_media_id": plan["source"],
            "ref_media_ids": [plan.get("ref") or ref_media] if (plan.get("ref") or ref_media) else [],
            "aspect_ratio": "IMAGE_ASPECT_RATIO_SQUARE", "image_model": REGEN_MODEL,
            "image_resolution": "2k", "thinking_level": "medium", "strict_model": True,
            "_kanban_photo_id": photo_id, "_nb3_only": True,  # Owner 11/12: chỉ NB3, bỏ ô chọn model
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
            rej.update(prompt=plan["prompt"], source=plan["source"], mode=plan["mode"], ref=plan.get("ref"))
            rej.pop("error", None)
            if plan["analysis"]:
                rej["analysis"] = plan["analysis"]
            p.reject = rej
            p.request_id = req.id
            p.updated_at = now()
            s.add(p)
            c = s.get(KanbanCard, p.card_id)
            text = (f"Ảnh {p.label or p.id}: {plan['analysis']} → đang tạo lại." if plan["analysis"]
                    else f"Ảnh {p.label or p.id}: thử lại theo đúng hướng sửa trước.")
            s.add(KanbanComment(card_id=p.card_id, author="AI", is_agent=True, text=text))
            if c:
                c.updated_at = now()
                s.add(c)
            s.commit()
            rid = req.id
        from flowboard.worker.processor import get_worker
        get_worker().enqueue(rid)
        t = asyncio.get_running_loop().create_task(_clean_result(photo_id, rid, amin))
        _BG.add(t)
        t.add_done_callback(_BG.discard)
    except Exception as exc:  # noqa: BLE001
        logger.exception("kanban regenerate failed")
        with get_session() as s:
            p = s.get(KanbanPhoto, photo_id)
            if p is not None and p.status == "regenerating":
                rej = dict(p.reject or {})
                rej["error"] = str(exc)[:300]
                p.reject = rej
                p.status = "failed"
                s.add(p)
                s.commit()
    finally:
        _ACTIVE_REGEN.discard(photo_id)
        users.current_user_id.reset(token)


def _ps():
    from flowboard.services import kanban_photoset as ps
    return ps


async def _star_only_fix(p: KanbanPhoto, amin: float) -> bool:
    """Owner 09/12: reject only for the ✦ mark -> don't redraw the photo. Strip it by
    code (crop/inpaint of the known badge spot). False -> fall back to the model edit."""
    rej = dict(p.reject or {})
    chips = [str(c).lower() for c in (rej.get("chips") or [])]
    if (rej.get("reason") or "").strip() or not chips or not all(_STAR_CHIP in c for c in chips) or rej.get("error"):
        return False
    from flowboard.services import kanban_finish as fin
    ps = _ps()
    path = await ps._media_path(p.media_id)
    if path is None:
        return False
    try:
        png, note = await asyncio.to_thread(fin.clean, path.read_bytes(), amin)
    except Exception:  # noqa: BLE001
        return False
    if not note.startswith("xoá"):
        return False  # mark not at the usual spot (e.g. over a nail) -> NB3 edit
    mid = ps._save_local_media(png)
    with get_session() as s:
        q = s.get(KanbanPhoto, p.id)
        hist = list(q.history or [])
        hist.append({"media_id": mid, "at": iso(now()), "note": "Xoá dấu ✦ bằng code: " + note})
        q.history, q.media_id, q.status, q.updated_at = hist, mid, "pending", now()
        rej.pop("error", None)
        q.reject = rej
        s.add(q)
        s.add(KanbanComment(card_id=q.card_id, author="AI", is_agent=True,
                            text=f"Ảnh {q.label or q.id}: chỉ lỗi dấu ✦ → đã xoá bằng code, không tạo lại ảnh."))
        s.commit()
    return True


def start_regenerate(photo_id: int, model: Optional[str] = None) -> None:
    uid = users.current_user_id.get()
    loop = asyncio.get_event_loop()
    loop.create_task(regenerate_photo(photo_id, uid, model))
