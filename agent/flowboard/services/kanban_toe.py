"""Kanban "Thẻ mới" · Tạo ảnh mẫu — chế độ C "Móng chân matching" (Owner 18/12/2026).

The user drops ONE white-background photo of a FINGERNAIL set (the original design). The AI repaints the fixed
Handora toenail tray (``assets/toe_base/toe_base_square.png``: 2 identical rows, each = 1 big toenail + 4 small
ones) so that the toe set MATCHES the hand set: the big toenail gets a simplified flat 2D version of the hero
motif, the 4 small toenails stay simple (solid colours / french / tiny dot). Two results (GPT Image via the
Codex queue + Nano Banana 3 on Flow), the user picks one -> a toe card.

No form-reading AI step (the job has an empty form) and NO fitting / cutting by code: the model's image is only
scaled to 1080 (same as kanban_theme.place_raw). Self-check (vision) retries at most twice, the best attempt wins.

Jobs share the store / view / region edit / history / pick routes of services/kanban_design.py (``mode: "toe"``).
"""
from __future__ import annotations

import asyncio
import json
import logging
import random
import re
import secrets
from pathlib import Path
from typing import Optional

from flowboard.config import STORAGE_DIR
from flowboard.services import kanban as kb
from flowboard.services import kanban_design as kd
from flowboard.services import kanban_photoset as ps
from flowboard.services import kanban_theme as kt
from flowboard.services import users

logger = logging.getLogger(__name__)

BASE_PATH = Path(__file__).resolve().parents[1] / "assets" / "toe_base" / "toe_base_square.png"
BASE_CACHE = STORAGE_DIR / "kanban_design" / "_toe_base.json"
VARIANTS = ("gpt", "nb3")
CANVAS = 1080
NOTE_MAX = 400
MAX_RETRY = 2

TOE_PROMPT = (
    "Photo 1 (the image to edit) is the Handora TOENAIL tray: 2 identical rows, each row = 1 big toenail + 4 small "
    "toenails, short square shape, glossy, on a light background with the text @Handoranails.com. Photo 2 is a "
    "Handora FINGERNAIL set on white — the original design this toenail set must MATCH.\n"
    "Repaint ONLY the nail surfaces of photo 1 so the toenails become the simple, wearable matching version of photo 2:\n"
    "- Keep EXACTLY photo 1's layout, nail count, sizes, shapes, spacing, highlights, background colour and the "
    "@Handoranails.com text. Do not add, remove, move or resize any nail. Both rows identical.\n"
    "- Colours and finish: use only the colours of photo 2 (base, accent, tip colours) and the same finish "
    "(jelly/sheer, glossy cream, chrome, glitter, cat-eye) as photo 2.\n"
    "- BIG toenail: take the main hero motif of photo 2 and redraw it as a simplified flat 2D version, centred and "
    "sized to the big nail, in photo 2's colours, so a shopper instantly sees the hand set and toe set match. If "
    "photo 2 has no figurative motif, use its signature pattern (e.g. french tip, swirl, heart, dots) on the big nail.\n"
    "- 4 SMALL toenails: simple — solid colours from photo 2 or its simplest secondary detail (french tip, single "
    "tiny dot, thin line), arranged like a matching pedicure (e.g. alternating 2 colours). No complex motif on small nails.\n"
    "- Hand-painted look: slightly uneven brush strokes, softly imperfect edges, natural gel surface. No 3D charms "
    "or rhinestones unless photo 2 has them (then at most 1 small one on the big toenail).\n"
    "- No new objects, no other text, no shadows, no hands or feet."
)


def clean_note(note: Optional[str]) -> str:
    return re.sub(r"\s+", " ", str(note or "")).strip()[:NOTE_MAX]


def toe_prompt(job: dict, fix: str = "") -> str:
    out = TOE_PROMPT
    note = clean_note(job.get("note"))
    if note:
        out += f"\nExtra request from the designer (follow it, but never break the rules above): {note}"
    if fix.strip():
        out += f"\nFix from the previous attempt: {fix.strip()[:600]}"
    return out


# ── base tray media ───────────────────────────────────────────────────────

def base_media() -> str:
    """Local media id of the fixed toenail tray (saved once, re-saved when the cache file is gone)."""
    from flowboard.services import media as media_service

    try:
        mid = json.loads(BASE_CACHE.read_text(encoding="utf-8")).get("base")
    except Exception:  # noqa: BLE001
        mid = None
    if mid and media_service.cached_path(mid) is not None:
        return mid
    mid = ps._save_local_media(BASE_PATH.read_bytes(), "image/png")
    BASE_CACHE.parent.mkdir(parents=True, exist_ok=True)
    BASE_CACHE.write_text(json.dumps({"base": mid}), encoding="utf-8")
    return mid


# ── job ───────────────────────────────────────────────────────────────────

def create(media_id: str, collection_key: str, collection_name: str, note: str = "") -> dict:
    jid = secrets.token_hex(6)
    job = {"id": jid, "mode": "toe", "created_at": kb.iso(kb.now()), "user_id": users.current_user_id.get(),
           "collection": {"key": collection_key.strip().upper(), "name": collection_name.strip()},
           "inputs": [media_id], "note": clean_note(note), "form": {}, "base_media_id": base_media(),
           "analysis": {"status": "done", "step": "Không cần đọc form (móng chân matching)"}, "variants": {}}
    kd._save(job)
    return job


def valid_v(v: str) -> bool:
    return v in VARIANTS


async def _make(job_id: str, job: dict, v: str, fix: str) -> tuple[str, str, str, dict]:
    base = job.get("base_media_id") or base_media()
    hand = list(job["inputs"])[:1]
    prompt = toe_prompt(job, fix)
    if v == "nb3":
        await kd._set_var(job_id, v, status="running", step="Nano Banana 3 đang vẽ móng chân (Flow)", rid=None)
        raw_mid, used = await kd._flow_image(prompt, hand, source=base)
    elif v == "gpt":
        await kd._set_var(job_id, v, status="running", step="ChatGPT đang vẽ móng chân (hàng đợi Codex)", rid=None)
        params = {"prompt": prompt, "source_media_id": base, "ref_media_ids": hand,
                  "aspect_ratio": "IMAGE_ASPECT_RATIO_SQUARE", "image_model": kd.GPT_MODEL, "quality": "high",
                  "background": "opaque"}
        watch = asyncio.get_event_loop().create_task(kd.watch_gpt(job_id, v))
        try:
            raw_mid, used = await kd._request("edit_image", params, timeout_s=3600)
        finally:
            watch.cancel()
        used = kd.gpt_label(used)
    else:
        raise RuntimeError(f"bản không hợp lệ: {v}")
    await kd._set_var(job_id, v, step="Xoá dấu ✦ / nhãn AI (kanban_finish)")
    raw_mid = await kd._clean_star(raw_mid)  # both models: Flow badge at the bottom-right, GPT marks too
    await kd._set_var(job_id, v, step="Giữ nguyên ảnh model vẽ (chỉ đưa về 1080)")
    p = await ps._media_path(raw_mid)
    if p is None:
        raise RuntimeError("không tải được ảnh vừa tạo")
    png, info = await asyncio.to_thread(place_raw, p.read_bytes())
    mid = ps._save_local_media(png)
    return mid, used, "Vẽ lên base móng chân · giữ nguyên ảnh model vẽ", {"raw_media_id": raw_mid, "fit": info}


def place_raw(raw: bytes) -> tuple[bytes, dict]:
    """No cutting / fitting: only scale to the 1080 canvas (same as kanban_theme.place_raw)."""
    import io

    from PIL import Image

    im = Image.open(io.BytesIO(raw)).convert("RGB")
    if im.size != (CANVAS, CANVAS):
        im = im.resize((CANVAS, CANVAS), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=True)
    return buf.getvalue(), {"fit": "none"}


# ── self check ────────────────────────────────────────────────────────────

_QA = (
    "You are the strict QA of a press-on nail shop. Photo 1 is the ORIGINAL FINGERNAIL set (white background). "
    "Photo 2 is the fixed empty Handora TOENAIL tray (the layout to keep). Photo 3 is the generated toenail set "
    "that must MATCH photo 1 (a shopper must see the hand set and the toe set belong together).\n"
    "layout_ok: photo 3 keeps photo 2's layout: 2 identical rows, each = 1 big toenail + 4 small toenails at the "
    "same places and sizes, same square short shape, same background.\n"
    "colors_ok: only colours (and finish) that exist on photo 1.\n"
    "motif_ok: the BIG toenail of both rows shows a simplified flat 2D version of photo 1's hero motif (or its "
    "signature pattern when photo 1 has no figurative motif), centred and recognisable.\n"
    "small_ok: the 4 small toenails are simple (solid colours / french tip / one tiny dot / thin line), no complex motif.\n"
    "text_ok: the text '@Handoranails.com' is still there, unchanged.\n"
    "clean_ok: no new object, no other text, no hand / foot, no drop shadow, no 3D charm (unless photo 1 has one, "
    "max 1 small on the big nail), looks hand-painted (not vector-crisp).\n"
    "ai_mark: true when a star / sparkle mark (the Nano Banana four-point star, usually near the bottom-right corner) or any AI watermark / label is still visible anywhere.\n"
    "Reply JSON only: {{\"score\": 0-10, \"layout_ok\": bool, \"colors_ok\": bool, \"motif_ok\": bool, "
    "\"small_ok\": bool, \"text_ok\": bool, \"clean_ok\": bool, \"ai_mark\": bool, "
    "\"issues\": [\"<short English fix instruction>\", ...]}}"
)
_OKS = ("layout_ok", "colors_ok", "motif_ok", "small_ok", "text_ok", "clean_ok")


def parse_qa(text: str) -> dict:
    """Vision JSON -> {pass, score, issues, ...}; every flag is forced to a plain bool (JSON-safe)."""
    m = re.search(r"\{.*\}", text or "", re.S)
    d = json.loads(m.group(0)) if m else {}
    oks = {k: bool(d.get(k, True)) for k in _OKS}
    ai_mark = bool(d.get("ai_mark", False))
    try:
        score = float(d.get("score") or 0)
    except (TypeError, ValueError):
        score = 0.0
    issues = [str(x)[:200] for x in (d.get("issues") or []) if str(x).strip()][:6]
    if ai_mark:
        issues.append("remove the star / sparkle / AI watermark mark (bottom-right corner)")
    ok = bool(all(oks.values()) and not ai_mark and score >= 7)
    return {"pass": ok, "score": score, **oks, "ai_mark": ai_mark, "issues": issues}


async def qa_check(job: dict, mid: str) -> dict:
    from flowboard.services import llm_queue
    from flowboard.services.llm.registry import run_llm

    try:
        hand = (await kd._input_paths(job))[:1]
        base = await ps._media_path(job.get("base_media_id") or base_media())
        p = await ps._media_path(mid)
        if not hand or p is None or base is None:
            return {"pass": True, "skipped": "no image"}
        text = await run_llm("vision", "Check photo 3 against photos 1 and 2.", system_prompt=_QA,
                             attachments=hand + [str(base.resolve()), str(p.resolve())], timeout=180.0)
        qa = parse_qa(text)
        qa["source"] = llm_queue.SOURCE.get()
        return qa
    except Exception as exc:  # noqa: BLE001
        logger.warning("toe qa failed: %s", exc)
        return {"pass": True, "skipped": str(exc)[:120]}


def _qa_note(qa: dict) -> str:
    if qa.get("skipped"):
        return "chưa tự chấm được"
    bad = [lbl for k, lbl in (("layout_ok", "bố cục"), ("colors_ok", "màu"), ("motif_ok", "motif ngón cái"),
                              ("small_ok", "4 móng nhỏ"), ("text_ok", "chữ"), ("clean_ok", "độ sạch"))
           if not qa.get(k, True)]
    if qa.get("ai_mark"):
        bad.append("dấu AI")
    src = f" · AI chấm: {qa['source']}" if qa.get("source") else ""
    return f"tự chấm {qa.get('score', 0):g}/10" + (f" (lỗi: {', '.join(bad)})" if bad else " đạt") + src


async def _run_variant(job_id: str, v: str) -> None:
    kd._CUR.set((job_id, v))
    try:
        job = kd.load(job_id)
        mid, used, note, extra = await _make(job_id, job, v, "")
        await kd._set_var(job_id, v, step="AI tự chấm (bố cục 2 hàng, màu, motif ngón cái, 4 móng nhỏ, chữ)")
        qa = await qa_check(job, mid)
        tries = []
        for k in range(MAX_RETRY):
            if qa.get("pass"):
                break
            tries.append(qa)
            fix = "; ".join(qa.get("issues") or []) or "keep the tray layout, match the hand set colours and motif"
            await kd._set_var(job_id, v, step=f"Tự chấm trượt ({_qa_note(qa)}) — tạo lại lần {k + 1}/{MAX_RETRY}",
                              qa_first=tries[0])
            if v != "gpt":
                await asyncio.sleep(random.uniform(30, 60))  # Flow anti-abuse pacing (same as theme mode)
            try:
                mid2, used2, note2, extra2 = await _make(job_id, kd.load(job_id), v, fix)
                await kd._set_var(job_id, v, step=f"AI tự chấm lần {k + 2}")
                qa2 = await qa_check(job, mid2)
                if kt._better(qa2, qa):
                    mid, used, note, extra, qa = mid2, used2, note2 + f" · tạo lại {k + 1} lần sau tự chấm", extra2, qa2
            except Exception as exc:  # noqa: BLE001
                logger.warning("toe retry %s/%s failed: %s", job_id, v, exc)
                break
        note = f"{note} · {_qa_note(qa)}"

        def f(j):
            kd._push_result(j, v, mid, used, note)
            j["variants"][v].update(extra, qa=qa, qa_tries=tries)
        await kd._update(job_id, f)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.exception("toe variant %s/%s", job_id, v)
        await kd._set_var(job_id, v, status="failed", step="Lỗi", error=kd._friendly(str(exc)))


def generate(job_id: str, variants: list[str], model: Optional[str] = None) -> dict:
    job = kd.load(job_id)
    if job.get("mode") != "toe":
        raise ValueError("phiên này không phải Móng chân matching")
    variants = kd.pick_variants(job, variants, model)
    for v in variants:
        if not valid_v(v):
            raise ValueError(f"bản không hợp lệ: {v}")
        cur = dict(job["variants"].get(v) or {})
        cur.update(status="running", step="Đang xếp hàng", at=kb.iso(kb.now()))
        cur.pop("error", None)
        job["variants"][v] = cur
    kd._save(job)
    for v in variants:
        kd._spawn(job_id, v, _run_variant(job_id, v))
    return job


def resume(job: dict) -> int:
    """Startup: re-run a variant a deploy cut off (a request already queued is waited on again by id)."""
    n = 0
    jid = job["id"]
    for v, cur in (job.get("variants") or {}).items():
        if (cur or {}).get("status") != "running" or not valid_v(v):
            continue
        if str(cur.get("step", "")).startswith(("Cắt vùng", "Nano Banana 3 đang sửa vùng", "Đang xếp hàng sửa vùng")):
            cur.update(status="done" if cur.get("media_id") else "failed", step="Sửa vùng bị ngắt do deploy",
                       error="Server khởi động lại giữa lúc sửa vùng — bấm Sửa vùng lại")
            kd._save(job)
            continue
        kd._spawn(jid, v, _run_variant(jid, v)); n += 1
    return n
