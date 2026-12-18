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
import os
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
VARIANTS = ("gpt",)  # Owner 18/12 v2: toenail photos only by ChatGPT (NB3 drew opaque pink + flat cherries)
CANVAS = 1080
NOTE_MAX = 400
MAX_RETRY = 2

_PROMPT_HEAD = (
    "Photo 1 (the image to edit) is the Handora TOENAIL tray: 2 identical rows, each row = 1 big toenail + 4 small "
    "toenails, short square shape, glossy, on a light background with the text @Handoranails.com. Photo 2 is a "
    "Handora FINGERNAIL set on white: the ORIGINAL design. The toenail set must be a faithful COPY of it, not a "
    "reinterpretation.\n"
    "Repaint ONLY the nail surfaces of photo 1:\n"
    "- Keep EXACTLY photo 1's layout, nail count, sizes, shapes, spacing, highlights, background colour and the "
    "@Handoranails.com text. Do not add, remove, move or resize any nail. Both rows identical.\n"
    "- BIG toenail = copy the design of the hero nail of photo 2 (by default the THUMB nail: the leftmost, biggest "
    "nail of the TOP row) exactly: same base colour and transparency, same motif drawn the same way (same shapes, "
    "same 3D glossy look if photo 2 has 3D domes / hearts / cherries, same line style, same gold script), only "
    "re-fitted to the wider toenail. Do NOT reinterpret, restyle, flatten or recolour it.\n"
    "- 4 SMALL toenails (Owner 18/12): ONLY flat finishes, NOTHING attached or drawn on top - each small nail is one "
    "of: (a) a solid glossy colour from photo 2 (its nail base or an accent colour), (b) a cat-eye / magnetic shimmer "
    "in a colour from photo 2, (c) a french tip: the nail base of photo 2 with a tip in an accent colour of photo 2. "
    "NO pearls, NO 3D domes, NO rhinestones, NO charms, NO stickers, NO dots, NO motifs on the small nails. "
    "Arrange them like a matching pedicure with the colours alternating.\n"
    "- Hand-painted look: slightly uneven brush strokes, softly imperfect edges, natural gel surface. No 3D charms or "
    "rhinestones unless photo 2 has them.\n"
    "- No new objects, no other text, no shadows, no hands or feet."
)
EXAMPLE_LINE = (
    "Photos 3-4 are an EXAMPLE pair showing how closely the toe set must copy the hand set (style reference only, "
    "do not copy their reindeer / colours)."
)
TOE_PROMPT = _PROMPT_HEAD


def colour_rule(pal: list) -> str:
    if not pal:
        return ""
    parts = [f"{c['hex']} ({'nail base' if i == 0 else 'accent'}, {round(c['ratio'] * 100)}% of the nail area)"
             for i, c in enumerate(pal)]
    return ("Colours: use ONLY these colours measured from photo 2: " + ", ".join(parts) +
            ". Never shift hue, never darken or desaturate; the toe set and the hand set must look like the same "
            "product line side by side.")


def clean_note(note: Optional[str]) -> str:
    return re.sub(r"\s+", " ", str(note or "")).strip()[:NOTE_MAX]


def toe_prompt(job: dict, fix: str = "", examples: bool = False) -> str:
    out = TOE_PROMPT
    rule = colour_rule(job.get("palette") or [])
    if rule:
        out += "\n" + rule
    if examples:
        out += "\n" + EXAMPLE_LINE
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


EX_DIR = BASE_PATH.parent


def example_media() -> list[str]:
    """Media ids of the EXAMPLE pair (hand reindeer, toe reindeer) used as style refs 3-4."""
    from flowboard.services import media as media_service

    try:
        cache = json.loads(BASE_CACHE.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        cache = {}
    out = []
    for key, fn in (("ex_hand", "example_hand_reindeer.png"), ("ex_toe", "example_toe_reindeer.png")):
        mid = cache.get(key)
        if not (mid and media_service.cached_path(mid) is not None):
            mid = ps._save_local_media((EX_DIR / fn).read_bytes(), "image/png")
            cache[key] = mid
            BASE_CACHE.parent.mkdir(parents=True, exist_ok=True)
            BASE_CACHE.write_text(json.dumps(cache), encoding="utf-8")
        out.append(mid)
    return out


# ── colours (code) ────────────────────────────────────────────────────────

def hand_palette(raw: bytes, k: int = 6) -> list[dict]:
    """Nail colours of the hand photo: k-means on nail pixels (plain background near the corner colour and white
    glare dropped) -> [{hex, ratio}] by area, the biggest cluster first (= nail base)."""
    import io

    import numpy as np
    from PIL import Image

    im = Image.open(io.BytesIO(raw)).convert("RGB")
    im.thumbnail((400, 400))
    a = np.asarray(im).astype(np.float32)
    h, w = a.shape[:2]
    c = max(2, min(h, w) // 20)
    corners = np.concatenate([a[:c, :c].reshape(-1, 3), a[:c, -c:].reshape(-1, 3),
                              a[-c:, :c].reshape(-1, 3), a[-c:, -c:].reshape(-1, 3)])
    bg = np.median(corners, axis=0)
    px = a.reshape(-1, 3)
    keep = np.linalg.norm(px - bg, axis=1) > 14
    glare = (px.min(axis=1) > 244)  # blown-out white highlight
    px = px[keep & ~glare]
    if len(px) < 50:
        return []
    if len(px) > 20000:
        px = px[np.random.default_rng(0).choice(len(px), 20000, replace=False)]
    import cv2

    kk = max(1, min(k, len(px)))
    crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.5)
    cv2.setRNGSeed(0)
    _, lab, cen = cv2.kmeans(px.astype(np.float32), kk, None, crit, 3, cv2.KMEANS_PP_CENTERS)
    cnt = np.bincount(lab.ravel(), minlength=kk)
    out = []
    for i in np.argsort(-cnt):
        if cnt[i] == 0:
            continue
        r, g, b = (int(round(x)) for x in cen[i])
        out.append({"hex": f"#{r:02X}{g:02X}{b:02X}", "ratio": round(float(cnt[i]) / float(cnt.sum()), 3)})
    return out


def _lab(rgb):
    import numpy as np

    c = np.asarray(rgb, dtype=np.float64) / 255.0
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92)
    m = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]])
    xyz = (m @ c) / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 216 / 24389, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    return 116 * f[1] - 16, 500 * (f[0] - f[1]), 200 * (f[1] - f[2])


def delta_e00(rgb1, rgb2) -> float:
    """CIEDE2000 between two sRGB colours."""
    import math

    L1, a1, b1 = _lab(rgb1)
    L2, a2, b2 = _lab(rgb2)
    C1, C2 = math.hypot(a1, b1), math.hypot(a2, b2)
    Cm = (C1 + C2) / 2
    G = 0.5 * (1 - math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)))
    a1p, a2p = (1 + G) * a1, (1 + G) * a2
    C1p, C2p = math.hypot(a1p, b1), math.hypot(a2p, b2)
    h1 = math.degrees(math.atan2(b1, a1p)) % 360
    h2 = math.degrees(math.atan2(b2, a2p)) % 360
    dL, dC = L2 - L1, C2p - C1p
    if C1p * C2p == 0:
        dh = 0.0
    else:
        dh = h2 - h1
        dh = dh - 360 if dh > 180 else dh + 360 if dh < -180 else dh
    dH = 2 * math.sqrt(C1p * C2p) * math.sin(math.radians(dh / 2))
    Lp, Cp = (L1 + L2) / 2, (C1p + C2p) / 2
    if C1p * C2p == 0:
        hp = h1 + h2
    elif abs(h1 - h2) <= 180:
        hp = (h1 + h2) / 2
    else:
        hp = (h1 + h2 + 360) / 2 if h1 + h2 < 360 else (h1 + h2 - 360) / 2
    T = (1 - 0.17 * math.cos(math.radians(hp - 30)) + 0.24 * math.cos(math.radians(2 * hp))
         + 0.32 * math.cos(math.radians(3 * hp + 6)) - 0.20 * math.cos(math.radians(4 * hp - 63)))
    SL = 1 + 0.015 * (Lp - 50) ** 2 / math.sqrt(20 + (Lp - 50) ** 2)
    SC, SH = 1 + 0.045 * Cp, 1 + 0.015 * Cp * T
    RT = -2 * math.sqrt(Cp ** 7 / (Cp ** 7 + 25 ** 7)) * math.sin(math.radians(60 * math.exp(-(((hp - 275) / 25) ** 2))))
    return math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dH / SH) * (dC / SC))


DE_MAX = 12.0
# nail centres on toe_base_square.png (1080 canvas): big nail + 4 small ones, rows at y 299-500 / 607-811
_BIG = (300, 435)
_SMALL = [(458 + i * 90, 458 + (i + 1) * 90) for i in range(4)]
_ROWS = [(380, 480), (690, 790)]


def toe_nail_colours(png: bytes) -> list[tuple[str, tuple[int, int, int]]]:
    """Median colour of the centre of every toenail (the tray layout is fixed): [(name, rgb)] x 10."""
    import io

    import numpy as np
    from PIL import Image

    im = Image.open(io.BytesIO(png)).convert("RGB")
    if im.size != (1080, 1080):
        im = im.resize((1080, 1080))
    a = np.asarray(im)
    out = []
    for r, (y0, y1) in enumerate(_ROWS):
        boxes = [("big", _BIG)] + [(f"small{i + 1}", sp) for i, sp in enumerate(_SMALL)]
        for nm, (x0, x1) in boxes:
            w = x1 - x0
            sx0, sx1 = x0 + w // 4, x1 - w // 4
            patch = a[y0:y1, sx0:sx1].reshape(-1, 3)
            out.append((f"row{r + 1} {nm}", tuple(int(v) for v in np.median(patch, axis=0))))
    return out


def colour_issues(png: bytes, pal: list) -> list[str]:
    """Every toenail's median colour must be within DE_MAX (CIEDE2000) of some hand colour; else an issue."""
    if not pal:
        return []
    rgbs = [tuple(int(c["hex"][i:i + 2], 16) for i in (1, 3, 5)) for c in pal]
    bad = []
    for nm, rgb in toe_nail_colours(png):
        d, best = min((delta_e00(rgb, p), p) for p in rgbs)
        if d > DE_MAX:
            bad.append(f"colour of {nm} #{rgb[0]:02X}{rgb[1]:02X}{rgb[2]:02X} is off by dE {d:.0f} from the hand set "
                       f"colours; repaint it with the nearest hand colour #{best[0]:02X}{best[1]:02X}{best[2]:02X}")
    return bad[:6]


# ── job ───────────────────────────────────────────────────────────────────

def kd_path(media_id: str):
    from flowboard.services import media as media_service

    return media_service.cached_path(media_id)


def create(media_id: str, collection_key: str, collection_name: str, note: str = "") -> dict:
    jid = secrets.token_hex(6)
    job = {"id": jid, "mode": "toe", "created_at": kb.iso(kb.now()), "user_id": users.current_user_id.get(),
           "collection": {"key": collection_key.strip().upper(), "name": collection_name.strip()},
           "inputs": [media_id], "note": clean_note(note), "form": {}, "base_media_id": base_media(),
           "analysis": {"status": "done", "step": "Không cần đọc form (móng chân matching)"}, "variants": {}}
    try:
        hp = Path(kd_path(media_id))
        job["palette"] = hand_palette(hp.read_bytes())
    except Exception as exc:  # noqa: BLE001
        logger.warning("toe hand palette failed: %s", exc)
        job["palette"] = []
    kd._save(job)
    return job


def valid_v(v: str) -> bool:
    return v in VARIANTS


async def _make(job_id: str, job: dict, v: str, fix: str) -> tuple[str, str, str, dict]:
    base = job.get("base_media_id") or base_media()
    hand = list(job["inputs"])[:1]
    if v != "gpt":
        raise RuntimeError(f"bản không hợp lệ: {v} (móng chân chỉ làm bằng ChatGPT)")
    try:  # photos 3-4 = reindeer example pair (style reference); dropped when the files are missing
        ex = example_media()
    except Exception as exc:  # noqa: BLE001
        logger.warning("toe example refs skipped: %s", exc)
        ex = []
    prompt = toe_prompt(job, fix, examples=bool(ex))
    await kd._set_var(job_id, v, status="running", step="ChatGPT đang vẽ móng chân (gói ChatGPT · hàng đợi Codex)", rid=None)
    params = {"prompt": prompt, "source_media_id": base, "ref_media_ids": hand + ex,
              "aspect_ratio": "IMAGE_ASPECT_RATIO_SQUARE", "image_model": kd.GPT_MODEL, "quality": "high",
              "background": "opaque",
              # Owner 18/12: móng chân chạy qua gói ChatGPT (hàng đợi Codex), không tốn API key.
              # FLOWBOARD_TOE_GPT_BACKEND=api để quay lại API trả phí.
              "openai_backend": (os.environ.get("FLOWBOARD_TOE_GPT_BACKEND") or "codex").strip().lower(),
              "openai_sub_only": (os.environ.get("FLOWBOARD_TOE_GPT_BACKEND") or "codex").strip().lower() == "codex"}
    watch = asyncio.get_event_loop().create_task(kd.watch_gpt(job_id, v))
    try:
        # Owner 18/12: hàng đợi gói ChatGPT tuần tự, lô 10 bộ chờ >1h → cho chờ 6h khi chạy Codex
        raw_mid, used = await kd._request("edit_image", params, timeout_s=(6 * 3600 if params.get("openai_backend") == "codex" else 3600))
    finally:
        watch.cancel()
    used = kd.gpt_label(used)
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
    "faithful_ok: the BIG toenail is a faithful COPY of the hero (thumb) nail of photo 1: same motif, same rendering (3D glossy domes stay 3D glossy, not flat), same nail base colour and transparency (milky / sheer stays milky / sheer, not opaque).\n"
    "motif_ok: the BIG toenail of both rows shows the hero motif of photo 1 (or its signature pattern when there is no figurative motif), centred and recognisable, drawn the same way as on the hand nail.\n"
    "small_ok: each of the 4 small toenails is ONLY a solid colour, a cat-eye shimmer or a french tip, in colours of photo 1 - false if any small nail has a pearl, 3D dome, rhinestone, charm, dot or any drawn motif.\n"
    "text_ok: the text '@Handoranails.com' is still there, unchanged.\n"
    "clean_ok: no new object, no other text, no hand / foot, no drop shadow, no 3D charm (unless photo 1 has one, "
    "max 1 small on the big nail), looks hand-painted (not vector-crisp).\n"
    "ai_mark: true when a star / sparkle mark (the Nano Banana four-point star, usually near the bottom-right corner) or any AI watermark / label is still visible anywhere.\n"
    "Reply JSON only: {{\"score\": 0-10, \"layout_ok\": bool, \"colors_ok\": bool, \"motif_ok\": bool, \"faithful_ok\": bool, "
    "\"small_ok\": bool, \"text_ok\": bool, \"clean_ok\": bool, \"ai_mark\": bool, "
    "\"issues\": [\"<short English fix instruction>\", ...]}}"
)
_OKS = ("layout_ok", "colors_ok", "motif_ok", "faithful_ok", "small_ok", "text_ok", "clean_ok")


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
        try:
            de_issues = await asyncio.to_thread(colour_issues, p.read_bytes(), job.get("palette") or [])
        except Exception as exc:  # noqa: BLE001
            logger.warning("toe colour check failed: %s", exc)
            de_issues = []
        qa["de_ok"] = bool(not de_issues)
        if de_issues:
            qa["pass"] = False
            qa["issues"] = (de_issues + qa["issues"])[:8]
        qa["source"] = llm_queue.SOURCE.get()
        return qa
    except Exception as exc:  # noqa: BLE001
        logger.warning("toe qa failed: %s", exc)
        return {"pass": True, "skipped": str(exc)[:120]}


def _qa_note(qa: dict) -> str:
    if qa.get("skipped"):
        return "chưa tự chấm được"
    bad = [lbl for k, lbl in (("layout_ok", "bố cục"), ("colors_ok", "màu"), ("motif_ok", "motif ngón cái"), ("faithful_ok", "chưa chép đúng móng cái tay"), ("de_ok", "lệch màu ΔE"),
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
    if any(v != "gpt" for v in variants):
        raise ValueError("Móng chân chỉ tạo bằng ChatGPT (bỏ Nano Banana 3)")
    variants = ["gpt"]
    job["model_pick"] = "gpt"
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
