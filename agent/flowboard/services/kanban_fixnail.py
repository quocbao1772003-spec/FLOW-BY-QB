"""'Sửa móng này' — region edit of ONE nail on a product photo (Owner 09/12/2026).

Like Flow web's "select an area → Edit": the user drags a box around one nail on the result and
picks the matching nail on the white flat-lay. Flow's RPC has no mask input we can drive, so the
region is done the safe way:

1. crop the selection + context, made square (Nano Banana edits a square close-up);
2. Nano Banana 3 ``edit_image`` on the crop with the one reference nail (cut from the flat-lay
   grid, turned 180° for fingers-up shots) as the only reference;
3. paste ONLY the selected box back into the original with a feathered edge — every pixel
   outside the box is the original photo, byte for byte.

The job state lives in ``photo.reject['fix']`` (status running/done/failed + step) so the card UI
shows it without a new column.
"""
from __future__ import annotations

import asyncio
import io
import logging
from typing import Any, Optional

from flowboard.db import get_session
from flowboard.db.models import KanbanCard, KanbanComment, KanbanPhoto
from flowboard.services import kanban as kb
from flowboard.services import kanban_photoset as ps
from flowboard.services import users

logger = logging.getLogger(__name__)

_BG: set = set()
_RUNNING: set[int] = set()
EDIT_LIMIT_MSG = ("Ảnh này đã sửa 1 lần — theo luật mới chỉ được sửa 1 lần/ảnh, giờ chỉ TẠO LẠI MỚI: "
                  "bấm ✕ Từ chối ghi lý do, AI sẽ tạo lại từ đầu bằng Nano Banana 3.")
CTX = 0.6  # context around the selection, × its size, on every side


def _set_fix(photo_id: int, **kw) -> None:
    with get_session() as s:
        p = s.get(KanbanPhoto, photo_id)
        if p is None:
            return
        rej = dict(p.reject or {})
        fix = dict(rej.get("fix") or {})
        fix.update(kw, at=kb.iso(kb.now()))
        rej["fix"] = fix
        p.reject = rej
        p.updated_at = kb.now()
        s.add(p)
        c = s.get(KanbanCard, p.card_id)
        if c is not None:
            c.updated_at = kb.now()
            s.add(c)
        s.commit()


def crop_box(w: int, h: int, box: dict) -> tuple[tuple[int, int, int, int], tuple[int, int, int, int]]:
    """(selection px x0,y0,x1,y1), (square context crop px x0,y0,x1,y1) inside a w×h image."""
    x0 = int(max(0.0, min(1.0, float(box["x"]))) * w)
    y0 = int(max(0.0, min(1.0, float(box["y"]))) * h)
    x1 = int(max(0.0, min(1.0, float(box["x"]) + float(box["w"]))) * w)
    y1 = int(max(0.0, min(1.0, float(box["y"]) + float(box["h"]))) * h)
    if x1 - x0 < 8 or y1 - y0 < 8:
        raise ValueError("vùng chọn quá nhỏ")
    side = int(max(x1 - x0, y1 - y0) * (1 + 2 * CTX))
    side = min(side, w, h)
    cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    cx0 = max(0, min(w - side, cx - side // 2))
    cy0 = max(0, min(h - side, cy - side // 2))
    return (x0, y0, x1, y1), (cx0, cy0, cx0 + side, cy0 + side)


def paste_back(orig: bytes, edited: bytes, sel: tuple, ctx: tuple) -> bytes:
    """Edited square → original: only the selection box changes (feathered 0→1 inside the box)."""
    from PIL import Image, ImageFilter

    base = Image.open(io.BytesIO(orig)).convert("RGB")
    cx0, cy0, cx1, cy1 = ctx
    ed = Image.open(io.BytesIO(edited)).convert("RGB").resize((cx1 - cx0, cy1 - cy0), Image.LANCZOS)
    layer = base.copy()
    layer.paste(ed, (cx0, cy0))
    x0, y0, x1, y1 = sel
    feather = max(3, int(min(x1 - x0, y1 - y0) * 0.06))
    mask = Image.new("L", base.size, 0)
    inner = Image.new("L", (max(1, x1 - x0 - 2 * feather), max(1, y1 - y0 - 2 * feather)), 255)
    mask.paste(inner, (x0 + feather, y0 + feather))
    mask = mask.filter(ImageFilter.GaussianBlur(feather / 2))
    # hard clip: nothing outside the selection may change
    clip = Image.new("L", base.size, 0)
    clip.paste(255, (x0, y0, x1, y1))
    from PIL import ImageChops
    mask = ImageChops.multiply(mask, clip)
    out = Image.composite(layer, base, mask)
    buf = io.BytesIO()
    out.save(buf, "PNG")
    return buf.getvalue()


def fix_prompt(turned: bool, note: str = "") -> str:
    ref_dir = ("its pointed free edge is at the TOP and its cuticle end at the BOTTOM (already turned like the "
               "upright finger)" if turned else "its cuticle end is at the TOP and its pointed free edge at the BOTTOM")
    return (
        "Edit this close-up photo of a hand wearing press-on nails. Change ONLY the one nail in the centre of the "
        "photo. The reference image shows the exact target design of that single press-on nail: "
        f"{ref_dir}. Repaint the centre nail with that design: same base colour, same motifs in the same places, "
        "same line work, same 3D elements, same amount of colour. Orientation: the reference's free-edge part goes "
        "at the fingertip end of the nail and its cuticle part where the nail meets the skin; follow the nail's real "
        "angle and perspective; rotate if needed but never mirror. Keep the nail's shape and length, the finger, skin, "
        "other nails, rings, background and lighting exactly unchanged. Real glossy gel finish, photorealistic, no "
        "added text, no watermark, no sparkle icon."
        + (f" Note from the reviewer: {note.strip()[:300]}" if note and note.strip() else ""))


async def run(photo_id: int, box: dict, row: int, col: int, note: str, user_id: Optional[int],
              pick: Optional[str] = None) -> None:
    from flowboard.services import kanban_finish as fin
    from flowboard.services import nail_orient

    if photo_id in _RUNNING:
        return
    _RUNNING.add(photo_id)
    token = users.current_user_id.set(user_id)
    try:
        with get_session() as s:
            p = s.get(KanbanPhoto, photo_id)
            card = s.get(KanbanCard, p.card_id)
            meta = dict(card.photoset or {})
            src_mid, label, card_id = p.media_id, p.label, card.id
            if not kb.can_edit(p):  # Owner 11/12: mỗi ảnh chỉ sửa 1 lần, sau đó chỉ tạo lại mới
                raise RuntimeError(EDIT_LIMIT_MSG)
        white = meta.get("source_media")
        if not white:
            with get_session() as s:
                from sqlmodel import select
                r = s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == card_id,
                                                     KanbanPhoto.is_reference == True)).first()  # noqa: E712
                white = r.media_id if r else None
        if not white or not src_mid:
            raise RuntimeError("thiếu ảnh nền trắng hoặc ảnh cần sửa")
        shot = kb._shot_for(label)
        turned = bool(shot and ps.turned_shot(shot[1]))
        wpath, ppath = await ps._media_path(white), await ps._media_path(src_mid)
        if wpath is None or ppath is None:
            raise RuntimeError("không tải được ảnh")
        _set_fix(photo_id, status="running", step="Cắt vùng + móng mẫu")
        # the reference nail: from the cuticle-up flat-lay (turned automatically when shot tip-up)
        orefs = await ps.shot_refs(card_id, white, wpath, meta.get("design") or {})
        down_path = await ps._media_path(orefs.get("down") or white) or wpath
        cell = await asyncio.to_thread(nail_orient.nail_cell, down_path.read_bytes(), row, col, turned)
        if cell is None:
            raise RuntimeError("không tìm thấy móng mẫu đã chọn trên ảnh nền trắng")
        orig = ppath.read_bytes()
        from PIL import Image
        w, h = Image.open(io.BytesIO(orig)).size
        sel, ctx = crop_box(w, h, box)
        crop = Image.open(io.BytesIO(orig)).convert("RGB").crop(ctx)
        if crop.width < 1024:
            crop = crop.resize((1024, 1024), Image.LANCZOS)
        buf = io.BytesIO()
        crop.save(buf, "PNG")
        crop_mid = ps._save_local_media(buf.getvalue())
        cell_mid = ps._save_local_media(cell)
        prompt = fix_prompt(turned, note)
        _set_fix(photo_id, step="Nano Banana 3 đang sửa móng (lần sửa duy nhất)", crop=crop_mid, ref=cell_mid)
        raw_mid, used = None, ""
        last = ""
        for attempt in range(2):
            try:
                raw_mid, used = await ps._edit(card_id, photo_id, crop_mid, cell_mid, prompt, user_id, pick=pick)
                break
            except Exception as exc:  # noqa: BLE001
                last = str(exc)[:200]
                if "UNSAFE_ALL" in last:
                    break  # _edit already walked the whole UNSAFE ladder
                await asyncio.sleep(15)
        if raw_mid is None:
            raise RuntimeError(kb.friendly_error(last))
        rpath = await ps._media_path(raw_mid)
        if rpath is None:
            raise RuntimeError("không tải được ảnh sửa")
        _set_fix(photo_id, step="Ghép lại đúng vùng đã chọn")
        edited = rpath.read_bytes()
        try:  # ✦ badge sits in a corner of the square: it is outside the pasted box anyway
            edited, _n = await asyncio.to_thread(fin.clean, edited, 0.10)
        except Exception:  # noqa: BLE001
            pass
        png = await asyncio.to_thread(paste_back, orig, edited, sel, ctx)
        new_mid = ps._save_local_media(png)
        fingers = ["ngón cái", "ngón trỏ", "ngón giữa", "ngón áp út", "ngón út"]
        with get_session() as s:
            p = s.get(KanbanPhoto, photo_id)
            hist = list(p.history or [])
            hist.append({"media_id": new_mid, "at": kb.iso(kb.now()), "model": used, "kind": "edit",
                         "note": f"Sửa 1 móng ({'hàng trên' if row == 0 else 'hàng dưới'} {fingers[col] if col < 5 else col + 1}) "
                                 f"bằng {used} — chỉ vùng đã chọn"})
            p.history = hist
            p.media_id = new_mid
            if p.status in ("approved", "rejected", "failed"):
                p.status = "pending"
            rej = dict(p.reject or {})
            rej["fix"] = {"status": "done", "step": "Đã sửa xong móng đã chọn", "at": kb.iso(kb.now()),
                          "raw": raw_mid, "crop": crop_mid, "ref": cell_mid}
            p.reject = rej
            p.updated_at = kb.now()
            s.add(p)
            s.add(KanbanComment(card_id=card_id, author="Phòng Ảnh SP", is_agent=True,
                                text=f"Ảnh {label}: đã sửa 1 móng bằng {used} (chỉ vùng chọn, phần còn lại giữ nguyên)."))
            s.commit()
    except Exception as exc:  # noqa: BLE001
        logger.exception("fix-nail failed")
        _set_fix(photo_id, status="failed", step=f"Lỗi: {str(exc)[:200]}")
    finally:
        users.current_user_id.reset(token)
        _RUNNING.discard(photo_id)


def start(photo_id: int, box: dict, row: int, col: int, note: str = "", model: Optional[str] = None) -> None:
    uid = users.current_user_id.get()
    _set_fix(photo_id, status="running", step="Đang xếp hàng", box=box, row=row, col=col)
    t = asyncio.get_event_loop().create_task(run(photo_id, box, row, col, note, uid, model))
    _BG.add(t)
    t.add_done_callback(_BG.discard)


def resume_stale() -> int:
    """A restart kills the task: mark 'running' fixes failed so the button comes back."""
    from sqlmodel import select

    n = 0
    with get_session() as s:
        for p in s.exec(select(KanbanPhoto)).all():
            fix = (p.reject or {}).get("fix") or {}
            if fix.get("status") == "running":
                rej = dict(p.reject or {})
                rej["fix"] = {**fix, "status": "failed", "step": "Server khởi động lại giữa chừng — bấm sửa lại"}
                p.reject = rej
                s.add(p)
                n += 1
        s.commit()
    return n


async def picker(card_id: int) -> dict[str, Any]:
    """Cuticle-up flat-lay + its 2×5 nail cells (0..1 coords) for the UI picker."""
    from flowboard.services import nail_orient

    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        meta = dict(c.photoset or {})
    white = meta.get("source_media")
    if not white:
        raise ValueError("thẻ không có ảnh nền trắng gốc")
    wpath = await ps._media_path(white)
    if wpath is None:
        raise ValueError("không tải được ảnh nền trắng")
    orefs = await ps.shot_refs(card_id, white, wpath, meta.get("design") or {})
    mid = orefs.get("down") or white
    dpath = await ps._media_path(mid) or wpath
    cells = await asyncio.to_thread(nail_orient.cells, dpath.read_bytes())
    return {"media_id": mid, "cells": cells}


# ── Thumb guard (Owner 09/12: "vẫn ngược ngón cái") ──────────────────────
# The whole-hand QA missed flipped thumbs: the thumb is turned ~45-90° from the other
# four fingers, so "top/bottom" reasoning breaks. A separate vision check compares ONLY
# the photo's thumb nail with the reference thumb nail (cell row/col 0, cuticle up),
# describing both ends before deciding, and returns the thumb box -> NB3 region fix.
_THUMB_SYSTEM = (
    "You check ONE nail in a product photo of press-on nails. Image 2 is a single reference nail (the thumb nail "
    "design): its CUTICLE end (the end that touches the skin) is at the TOP of Image 2 and its pointed FREE EDGE "
    "(tip) is at the BOTTOM. Image 1 is a photo of a hand wearing the set. Find the THUMB in Image 1 (the short, "
    "wide finger set apart and angled differently from the other four). Look only at the thumb nail. On the thumb "
    "nail the cuticle end is where the nail meets the thumb's skin; the free edge is the pointed tip away from the "
    "hand. First describe what motif/colour is at the cuticle end and at the free edge of the reference nail, then "
    "the same for the photo's thumb nail. The design is FLIPPED when the photo's cuticle end shows what the "
    "reference has at its free edge (and the other way round). If the design is symmetric or you cannot tell, "
    "flipped=false. Also give the thumb nail bounding box in Image 1 as fractions of the image width/height. "
    'Reply JSON only: {"ref_cuticle": "...", "ref_tip": "...", "photo_cuticle": "...", "photo_tip": "...", '
    '"flipped": true|false, "confidence": 0-1, "box": {"x": 0-1, "y": 0-1, "w": 0-1, "h": 0-1}}'
)
THUMB_MAX_FIX = 2


async def qa_thumb(photo_path: str, thumb_ref_path: str) -> dict:
    import json
    import re

    from flowboard.services.llm.registry import run_llm

    try:
        text = await run_llm("vision", "Check the thumb nail direction.", system_prompt=_THUMB_SYSTEM,
                             attachments=[photo_path, thumb_ref_path], timeout=150.0)
        m = re.search(r"\{.*\}", text or "", re.S)
        d = json.loads(m.group(0)) if m else {}
    except Exception as exc:  # noqa: BLE001
        logger.warning("thumb QA failed: %s", exc)
        return {"flipped": None}
    box = d.get("box") if isinstance(d.get("box"), dict) else None
    try:
        if box:
            x, y, w, h = (float(box[k]) for k in ("x", "y", "w", "h"))
            if max(x, y, w, h) > 1.5:  # model answered in pixels/percent
                return {**d, "flipped": bool(d.get("flipped")), "box": None}
            mx, my = w * 0.15, h * 0.15  # margin so the whole nail edge is inside the box
            x0, y0 = max(0.0, x - mx), max(0.0, y - my)
            box = {"x": x0, "y": y0, "w": min(1.0 - x0, w + 2 * mx), "h": min(1.0 - y0, h + 2 * my)}
    except Exception:  # noqa: BLE001
        box = None
    conf = d.get("confidence")
    try:
        conf = float(conf)
    except Exception:  # noqa: BLE001
        conf = 1.0
    return {**d, "flipped": bool(d.get("flipped")) and conf >= 0.7, "box": box}


async def thumb_guard(photo_id: int, user_id: Optional[int] = None) -> dict:
    """Check the thumb of one pending hand photo; flipped -> fresh NB3 regeneration of the
    whole shot (Owner 11/12, at most kb.AUTO_QA_REGEN_MAX times per photo). Returns the check."""
    from flowboard.services import nail_orient

    res: dict = {"flipped": None}
    for attempt in range(1):
        with get_session() as s:
            p = s.get(KanbanPhoto, photo_id)
            if p is None or p.is_reference or p.status != "pending" or not p.media_id:
                return {"skip": "status"}
            if ((p.reject or {}).get("fix") or {}).get("status") == "running":
                return {"skip": "fix running"}
            card = s.get(KanbanCard, p.card_id)
            meta = dict(card.photoset or {})
            mid, label, card_id = p.media_id, p.label, card.id
            white = meta.get("source_media")
            if not white:
                from sqlmodel import select
                r = s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == card_id,
                                                     KanbanPhoto.is_reference == True)).first()  # noqa: E712
                white = r.media_id if r else None
        shot = kb._shot_for(label)
        if not shot or shot[2] is None or not white:
            return {"skip": "no hand row"}
        row = 0 if shot[2] == "top" else 1
        wpath, ppath = await ps._media_path(white), await ps._media_path(mid)
        if wpath is None or ppath is None:
            return {"skip": "media"}
        orefs = await ps.shot_refs(card_id, white, wpath, meta.get("design") or {})
        down_path = await ps._media_path(orefs.get("down") or white) or wpath
        cell = await asyncio.to_thread(nail_orient.nail_cell, down_path.read_bytes(), row, 0, False)
        if cell is None:
            return {"skip": "no thumb cell"}
        tmp = ppath.parent / f".thumbref_{photo_id}.png"
        tmp.write_bytes(cell)
        try:
            res = await qa_thumb(str(ppath.resolve()), str(tmp.resolve()))
        finally:
            tmp.unlink(missing_ok=True)
        logger.info("thumb guard photo %s try %s: %s", photo_id, attempt, res)
        if not res.get("flipped"):
            return res
        # Owner 11/12: ảnh lỗi (QA tự động) -> ƯU TIÊN TẠO LẠI MỚI từ đầu, không sửa chồng.
        with get_session() as s:
            p = s.get(KanbanPhoto, photo_id)
            rej = dict(p.reject or {}) if p is not None else {}
            n_auto = int(rej.get("auto_regen") or 0)
            if p is not None and p.status == "pending" and n_auto < kb.AUTO_QA_REGEN_MAX:
                rej.update(reason="AI soát tự động: ngón cái ngược design so với ảnh nền trắng", chips=[],
                           by="AI soát", at=kb.iso(kb.now()), auto_regen=n_auto + 1)
                for k in ("prompt", "source", "mode", "error", "analysis"):
                    rej.pop(k, None)
                p.reject, p.status, p.request_id, p.updated_at = rej, "regenerating", None, kb.now()
                s.add(p)
                s.add(KanbanComment(card_id=card_id, author="Phòng Ảnh SP", is_agent=True,
                                    text=f"Ảnh {label}: AI soát riêng ngón cái thấy ngược design → TẠO LẠI MỚI từ đầu "
                                         f"bằng Nano Banana 3 (lần tự động {n_auto + 1}/{kb.AUTO_QA_REGEN_MAX})."))
                s.commit()
                go = True
            else:
                s.add(KanbanComment(card_id=card_id, author="Phòng Ảnh SP", is_agent=True,
                                    text=f"Ảnh {label}: AI soát riêng ngón cái vẫn thấy NGƯỢC sau {n_auto} lần tự tạo "
                                         "lại — cần người xem (Từ chối → tạo lại, hoặc 'Sửa móng này' 1 lần)."))
                s.commit()
                go = False
        if go:
            await kb.regenerate_photo(photo_id, user_id)
        return res
    return res
