"""Product-photo set from one white-background nail photo (Owner 09/12/2026).

The "Thẻ mới" popup on the Kanban page uploads the approved white-background
tray photo + name/code/collection/shape and starts this job. It runs the SAME
flow the Owner approved for QB_PT27 / QB_LNY27 v2 (Team-ý-tưởng-2:
research/ref-official/QUY-TRINH.md + PROMPTS.md, scripts/pt27_set.py,
scripts/lny27_finish.py) instead of a new pipeline:

1. vision reads the 10 nails (2 rows × thumb→pinky, motif at cuticle vs
   pointed free edge) — the per-nail text pt27_set.py had typed by hand;
2. Nano Banana 3 (falls back to 2.1) ``edit_image`` on the official reference photos
   (02 silver ring + 03 gold pearl = TOP row, 06 close-up + 01 deep skin =
   BOTTOM row, 04 box = both rows), one at a time (parallel edit_image trips
   Google's UNUSUAL_ACTIVITY), up to 3 tries each;
3. remove the ✦ / "AI" pill (kanban_finish), store the clean PNG as the card
   photo (status "pending" → Owner reviews), write SEO-named JPGs to
   ``<storage>/product_sets/<CODE>/``;
4. card: "Đang tạo ảnh" while running → "Chờ duyệt" when done.

Fingers pointing UP (02, 03): the design must be rotated 180° along the nail
(never mirrored). Asking the model to do that in its head failed (Owner 09/12
"ngược design móng"): it copies the reference in image space, and the per-nail
text said "top half / lower half". Now the code turns every nail of the
flat-lay 180° in its own cell (``nail_orient``), the 02/03 shots get that
tips-up reference + per-nail text written as cuticle / free edge, and after
each shot a vision QA checks every nail's direction and re-runs the shot when
one is upside down.
"""
from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import random
import re
import time
import unicodedata
import uuid
import zipfile
from pathlib import Path
from typing import Any, Optional

from sqlmodel import select

from flowboard.config import STORAGE_DIR
from flowboard.db import get_session
from flowboard.db.models import Asset, KanbanBoard, KanbanCard, KanbanComment, KanbanList, KanbanPhoto, Node, Request
from flowboard.services import kanban as kb
from flowboard.services import users

logger = logging.getLogger(__name__)

MODEL = "NANO_BANANA_3"
SETS_DIR = STORAGE_DIR / "product_sets"
SHAPES = ("almond", "square", "coffin", "stiletto", "oval", "round")

# Official reference photos (ref-official/clean, uploaded to Flow board 36).
_DEFAULT_REFS = {"02": 942, "03": 943, "06": 944, "01": 945, "04": 946}


def ref_nodes() -> dict[str, int]:
    raw = os.getenv("FLOWBOARD_PHOTOSET_REFS", "")
    out = dict(_DEFAULT_REFS)
    for part in raw.split(","):
        if ":" in part:
            k, v = part.split(":", 1)
            if k.strip() in out and v.strip().isdigit():
                out[k.strip()] = int(v)
    return out


# key, ref, row, card label, SEO suffix, unstar AMIN (lny27_finish.SHOT)
SHOTS = [
    ("2_hand02", "02", "top", "2 Tay nhẫn bạc", "02-hand-silver-ring", 0.10),
    ("3_hand03", "03", "top", "3 Tay nhẫn vàng", "03-hand-gold-pearl", 0.29),
    ("4_hand06", "06", "bottom", "4 Tay cận", "04-hand-closeup", 0.10),
    ("5_hand01", "01", "bottom", "5 Tay da đen", "05-hand-deep-skin", 0.29),
    ("6_box", "04", None, "6 Hộp", "06-box", 0.10),
]
WHITE_LABEL = "1 Nền sạch"

# ── prompts: verbatim from scripts/pt27_set.py (ref-official/PROMPTS.md) ──

SCENE = {
    "02": "a LEFT hand, back of hand to camera, fingers spread pointing up, cream knit sweater cuff, chunky silver ring on the ring finger, soft light-grey wall.",
    "03": "a LEFT hand flat on a white surface, back of hand to camera, fingers pointing up, gold rings with a pearl, cream cable-knit sweater at the bottom left.",
    "06": "a RIGHT hand, palm toward camera, fingers curled into a loose fist so the nail tops face the lens, thumb raised along the left side.",
    "01": "a RIGHT hand with deep brown skin, palm toward camera, four fingers bent toward the lens, thumb horizontal at the left, gold script name rings and gold rings, soft white seamless background.",
}
READ = {
    "02": "The thumb is the single nail at the lower right. The four upright nails from RIGHT to LEFT are index, middle (tallest), ring, pinky (far left).",
    "03": "The thumb is the single nail at the lower right. The four upright nails from RIGHT to LEFT are index, middle (tallest), ring, pinky (far left).",
    "06": "The thumb is the single nail pointing up at the top left. The four curled nails from top to bottom are index, middle, ring, pinky.",
    "01": "Thumb nail is the horizontal one at the lower left (tip pointing right). The four curled nails from the top-left one down to the lowest right one are index, middle, ring, pinky.",
}
ORIENT_UP = ("The fingers point UP, so each nail's pointed free edge is at the TOP: rotate each design 180 degrees "
             "along the nail axis (do not mirror) so the free-edge motif sits at the top.")
ORIENT_DN = ("The fingers curl toward the camera, so each nail's pointed free edge points DOWN-LEFT; keep the same "
             "up/down orientation as Image 1.")
ORIENT = {"02": ORIENT_UP, "03": ORIENT_UP, "06": ORIENT_DN, "01": ORIENT_DN}
# Used when the reference was already turned by code (nail_orient.turn_cells): nothing to rotate.
ORIENT_UP_READY = ("The fingers point UP and the flat-lay nail image was prepared the same way: on every reference nail "
                   "the pointed free edge is at the TOP and the cuticle end at the BOTTOM, exactly like the fingers. "
                   "Copy each nail exactly as it appears in the flat-lay nail image - what is at the top of a reference "
                   "nail goes at the fingertip end, what is at its bottom goes at the cuticle. Do not rotate, flip or "
                   "mirror any design.")

_POS_WORDS = [  # image words -> nail words (the design is read on a cuticle-up flat-lay)
    (r"\b(?:top|upper) half\b", "cuticle half"), (r"\b(?:bottom|lower) half\b", "free-edge half"),
    (r"\b(?:the )?(?:top|upper) (?:part|third|portion|area|section)\b", "the cuticle area"),
    (r"\b(?:the )?(?:bottom|lower) (?:part|third|portion|area|section)\b", "the free-edge area"),
    (r"\bnear the top\b", "near the cuticle"), (r"\bnear the bottom\b", "near the free edge"),
    (r"\bat the top\b", "at the cuticle end"), (r"\bat the bottom\b", "at the free edge"),
    (r"\bupper\b", "cuticle-side"), (r"\blower\b", "free-edge-side"),
]


def orient_text(t: str, turned: bool = False) -> str:
    """Per-nail text without image words (top/bottom/upper/lower). ``turned`` = the reference nails
    were rotated 180° for a fingers-up hand, so left and right swap as well (rotation, not mirror)."""
    out = t or ""
    for pat, new in _POS_WORDS:
        out = re.sub(pat, new, out, flags=re.I)
    if turned:
        out = re.sub(r"\b(left|right)\b", lambda m: "right" if m.group(1).lower() == "left" else "left", out, flags=re.I)
    return out


def turned_shot(ref: str) -> bool:
    """Shots whose fingers point UP: their reference is the flat-lay with every nail turned 180°."""
    return ref in ("02", "03")


def _nm(t: str) -> str:
    """'Image 1/2' in a prompt made the model edit the wrong picture (lesson 03/12)."""
    return (t.replace("Image 2's", "the edited photo's").replace("Image 2 is the photo to edit:", "Edit this photo:")
            .replace("in Image 2", "in the photo").replace("of Image 2", "of the photo")
            .replace("Image 1", "the flat-lay nail image").replace("Image 2", "the photo")
            .replace(". the flat-lay", ". The flat-lay"))


def _shape_line(shape: str) -> str:
    if shape == "almond":
        return "keep the almond shape and length of Image 2's nails."
    return f"give every nail the same {shape} shape and length as the nails in Image 1 (natural, realistic)."


def hand_prompt(name: str, shape: str, design: dict, ref: str, row: str, ready: bool = False,
                extra: str = "") -> str:
    """``ready`` = the flat-lay sent with this prompt was already turned for a fingers-up shot."""
    turned = ready and turned_shot(ref)
    n = [orient_text(x, turned) for x in design[row]]
    orient = ORIENT_UP_READY if turned else ORIENT[ref]
    return _nm(
        f'Image 2 is the photo to edit: {SCENE[ref]} Image 1 shows the target press-on nails "{name}" ({shape}).\n'
        f"Only change the nails in Image 2 so they wear the {row} row of Image 1, thumb to pinky:\n"
        f"thumb = {n[0]}; index = {n[1]}; middle = {n[2]}; ring = {n[3]}; pinky = {n[4]}.\n{READ[ref]}\n{orient}\n"
        + (f"{extra}\n" if extra else "") +
        "THUMB: the thumb nail wears exactly nail 1 of Image 1, with the motif at the same end (cuticle or pointed tip) as in Image 1; do not flip it end-to-end.\n"
        "Copy each design faithfully from Image 1: same base colour, same motifs in the same places, same line work, same 3D elements, same amount of colour (a pale nail stays pale). Do not redesign, add, remove, simplify, mirror or swap designs between nails.\n"
        f"Keep the hand, pose, fingers, skin, rings, sleeve, background, framing and lighting of Image 2 unchanged; {_shape_line(shape)}\n"
        "Photorealism: real glossy gel top coat, nails sit flush on the nail bed with a clean cuticle line, realistic skin texture and knuckle creases on every finger including the thumb, same skin tone on all fingers. Natural, soft, not over-sharpened, not oversaturated.\n"
        "No added text, no watermark, no sparkle icon.")


_BOX_SHAPE = {
    "almond": "ALMOND: soft pointed oval tip, sides taper gently to a rounded point.",
    "square": "SQUARE: a perfectly straight, flat free edge with sharp square corners; the sides run straight - NO point, NO taper to a tip.",
    "oval": "OVAL: a smoothly rounded free edge like an egg, no point, no flat edge, no corners.",
    "round": "ROUND: short nails with a gently rounded free edge, no point, no corners.",
    "coffin": "COFFIN (ballerina): sides taper to a NARROW FLAT squared-off tip; never a point, never rounded.",
    "stiletto": "STILETTO: long nails with sides tapering to a sharp pointed tip.",
}


def box_prompt(name: str, shape: str = "almond", extra: str = "") -> str:
    """Box shot, always generated FRESH (first pass and regeneration): Image 2 is only the box/props template,
    the nails are re-drawn from Image 1 (shape, length, designs) - never 'keep the old nails' (Owner 12/12:
    square/oval/coffin cards came out almond and too big, bottom row covering the Handora Nails text)."""
    sh = _BOX_SHAPE.get(shape, f"{shape.upper()}: exactly the outline of the nails in Image 1.")
    out = _nm(
        f'Image 1 is the flat-lay of the target press-on nails "{name}" ({shape}), two rows of five. '
        'Image 2 is only a TEMPLATE for the packaging: a clear plastic box with a white insert tray, lid, props, '
        'the "Handora Nails" text, background and lighting.\n'
        "Create this box photo fresh: erase the ten nails that are in the tray of Image 2 and draw ten NEW nails copied "
        "from Image 1 - the tray's top row = Image 1 top row, left to right; the tray's bottom row = Image 1 bottom row, "
        "left to right (biggest on the left, smallest on the right), cuticle end up and pointed tip down exactly as in Image 1.\n"
        "NAIL SHAPE AND LENGTH: take the outline and length from the nails of Image 1, NOT from the old nails of Image 2 "
        f"(those may be a different shape). Every nail is {sh} Same length-to-width proportion as Image 1.\n"
        "LAYOUT: draw the nails SMALL and neat. The two rows of ten nails together fill at most about 75% of the white tray, "
        "with a clear empty margin all round and a visible gap between neighbouring nails (no overlap). "
        'Each nail is no bigger than the old nails in Image 2. The bottom row must stay clearly above the "Handora Nails" text '
        "printed on the tray: do not touch, cover or overlap the text, it stays fully sharp and readable.\n"
        "Copy every design faithfully: same colours, motifs in the same places, same 3D elements, same amount of colour. "
        "Do not add, remove or mirror anything.\n"
        "Keep the box, lid, props, tray, background and lighting of Image 2 unchanged. "
        "Natural, soft, not over-sharpened, not oversaturated. No added text, no watermark, no sparkle icon."
        + (chr(10) + extra if extra else ""))
    return out[:1].upper() + out[1:].replace(". the photo", ". The photo")


# ── design read-out (the per-nail text pt27_set.py had typed by hand) ─────

_DESIGN_SYSTEM = (
    "You describe press-on nail designs so an image-editing model can copy them onto a hand. "
    "The image is a flat-lay of ten press-on nails on a white background in two rows of five. On every nail the "
    "CUTICLE end (wide, rounded) is normally at the TOP and the POINTED FREE EDGE at the BOTTOM - check it and report "
    "it as \"tips\": \"down\" when the pointed free edges are at the bottom of the image, \"up\" when at the top. In each "
    "row nail 1 (left, biggest) is the thumb and nail 5 (right, smallest) is the pinky. For EACH nail write one short "
    "English description (12-35 words): base colour and finish, then every motif and exactly where it sits on the NAIL "
    "(near the cuticle / mid-nail / at the pointed free edge / left or right side as seen in the image). Never use the "
    "image words top, bottom, upper or lower for a position on a nail. Mention 3D elements, crystals, pearls, gold or "
    "silver lines. Describe only what "
    "you see; never invent elements; a pale nail stays pale. Never write the words cat-eye, magnetic, velvet or chrome "
    "band: for a shimmer or glow finish write '<colour> fine shimmer finish with the same soft glow as Image 1, no "
    "diagonal band'. Reply with JSON only: "
    '{"tips": "down"|"up", "top": ["thumb", "index", "middle", "ring", "pinky"], "bottom": [same 5], '
    '"summary_vi": "<1 câu tiếng Việt tóm tắt mẫu>"}'
)


def _fallback_design() -> dict:
    out = {}
    for row in ("top", "bottom"):
        out[row] = [f"exactly the design of nail {i} of the {row} row of Image 1" for i in range(1, 6)]
    out["summary_vi"] = "Không đọc được design bằng AI — prompt chép theo vị trí móng."
    out["fallback"] = True
    return out


def _parse_design(text: str) -> Optional[dict]:
    m = re.search(r"\{.*\}", text or "", re.S)
    if not m:
        return None
    try:
        d = json.loads(m.group(0))
    except ValueError:
        return None
    out: dict[str, Any] = {}
    for row in ("top", "bottom"):
        v = d.get(row)
        if not isinstance(v, list) or len(v) != 5 or not all(isinstance(x, str) and x.strip() for x in v):
            return None
        out[row] = [re.sub(r"\s+", " ", x).strip().rstrip(".;") for x in v]
    out["summary_vi"] = str(d.get("summary_vi") or "").strip()
    out["tips"] = "up" if str(d.get("tips") or "").strip().lower() == "up" else "down"
    return out


async def read_design(white_path: str, name: str) -> dict:
    from flowboard.services.llm.registry import run_llm

    user = f'Product name: "{name}". Describe the ten nails as instructed.'
    for _ in range(2):
        try:
            text = await run_llm("vision", user, system_prompt=_DESIGN_SYSTEM, attachments=[white_path], timeout=180.0)
            d = _parse_design(text)
            if d:
                return d
        except Exception as exc:  # noqa: BLE001
            logger.warning("photoset design read failed: %s", exc)
    return _fallback_design()


_QA_SYSTEM = (
    "You QA an AI product photo of press-on nails for an online shop. Image 1 is the generated photo, Image 2 is the "
    "approved flat-lay. {ref_dir} Left = thumb. {what} Check: every nail wears "
    "the right design in the right order; no element added, removed or "
    "mirrored; colours not shifted; no AI text/watermark/sparkle (the brand words \"Handora Nails\" on the "
    "gold name ring or embossed on the box come from the official reference photos and are CORRECT — never flag them); skin looks real (texture on every finger).\n"
    "MOST IMPORTANT - the direction of every nail design. On each finger the cuticle end is where the nail meets the "
    "skin and the free edge is the pointed end. A nail is FLIPPED when a motif that sits at the cuticle end of the "
    "flat-lay nail sits at the free edge in the photo, or the other way round (e.g. a polka-dot or French tip that "
    "belongs at the free edge appears at the cuticle). Check thumb, index, middle, ring and pinky one by one.\n"
    "ALSO CHECK the POSITION of any dividing line across the nail: French/tip colour, ombre/gradient band, "
    "horizontal stripe or border, pearl/dot line. Measure where that line crosses the nail as a fraction of the nail "
    "length from the free edge (e.g. French tip = 50% of the length, line in the middle of the nail) in Image 2 and in "
    "the photo. If the photo's line is more than 10% of the nail length away from the flat-lay's line (a French tip "
    "pushed up toward the cuticle, or a band that is much thicker/thinner), list that finger in band_wrong.\n"
    "{boxrule}"
    'Reply JSON only: {{"flipped": [<names of fingers (thumb/index/middle/ring/pinky) whose design is upside down; '
    'empty if none>], "band_wrong": [<fingers whose dividing line sits >10% of nail length off the flat-lay; empty if '
    'none>], "ok": true|false, "issues_vi": "<ngắn, tiếng Việt; rỗng nếu ok>"}}'
)
_REF_CUT_UP = "On every flat-lay nail the cuticle end is at the TOP and the pointed free edge at the BOTTOM."
_REF_TIP_UP = ("The flat-lay was turned to match upright fingers: on every flat-lay nail the pointed free edge is at "
               "the TOP and the cuticle end at the BOTTOM.")
FINGERS = ("thumb", "index", "middle", "ring", "pinky")


_BOX_RULE = ("BOX CHECK (Image 3 is the OFFICIAL reference box photo): compare the box in Image 1 with Image 3. Set box_off=true "
             "when the box/tray/lid is tilted, rotated, skewed in perspective, cropped, scaled or shifted by more than ~5% of the "
             "frame compared with Image 3 (it must sit straight and in the same position/size as in Image 3), or when the nails "
             "touch/cover the \"Handora Nails\" text or overflow the tray. Otherwise box_off=false."
             + chr(10))


async def qa_photo(photo_path: str, white_path: str, row: Optional[str], ref_turned: bool = False,
                   box_ref_path: Optional[str] = None) -> dict:
    """{ok, issues, flipped[]}; ``white_path`` is the reference AS SENT to that shot (turned or not)."""
    from flowboard.services.llm.registry import run_llm

    what = ("The photo is a box holding both rows (top row = Image 2 top row, cuticle end up)." if row is None
            else f"The hand must wear the {'TOP' if row == 'top' else 'BOTTOM'} row of Image 2, thumb to pinky.")
    sysp = _QA_SYSTEM.format(what=what, ref_dir=_REF_TIP_UP if ref_turned else _REF_CUT_UP,
                             boxrule=_BOX_RULE if (row is None and box_ref_path) else "")
    try:
        text = await run_llm("vision", "QA this photo.", system_prompt=sysp,
                             attachments=[photo_path, white_path] + ([box_ref_path] if row is None and box_ref_path else []),
                             timeout=150.0)
        m = re.search(r"\{.*\}", text or "", re.S)
        d = json.loads(m.group(0)) if m else {}
        fl = [str(x).lower() for x in (d.get("flipped") or []) if isinstance(x, (str, int))]
        flipped = [f for f in FINGERS if any(f in x for x in fl)] if row else fl[:10]
        issues = str(d.get("issues_vi") or "").strip()
        if flipped and "ngược" not in issues.lower():
            issues = (f"ngược design móng: {', '.join(flipped)}. " + issues).strip()
        bw = [str(x).lower() for x in (d.get("band_wrong") or []) if isinstance(x, (str, int))]
        band_wrong = [f for f in FINGERS if any(f in x for x in bw)] if row else bw[:10]
        if band_wrong and "french" not in issues.lower():
            issues = (f"tỷ lệ french/đường chia lệch so với thumb: {', '.join(band_wrong)}. " + issues).strip()
        box_off = bool(d.get("box_off")) and row is None and bool(box_ref_path)
        if box_off and "hộp" not in issues.lower():
            issues = ("hộp bị nghiêng/lệch vị trí so với ảnh hộp chuẩn. " + issues).strip()
        return {"ok": bool(d.get("ok")) and not flipped and not band_wrong and not box_off, "issues": issues,
                "flipped": flipped, "band_wrong": band_wrong, "box_off": box_off}
    except Exception as exc:  # noqa: BLE001
        logger.warning("photoset QA failed: %s", exc)
        return {"ok": None, "issues": "", "flipped": []}


async def shot_refs(card_id: int, white: str, white_path: Path, design: dict) -> dict:
    """{'down': media id of the cuticle-up flat-lay, 'up': tips-up one or None} — built once per card."""
    from flowboard.services import nail_orient

    with get_session() as s:
        meta = dict((s.get(KanbanCard, card_id).photoset or {}))
    cached = meta.get("refs") or {}
    if cached.get("src") == white and cached.get("down"):
        return cached
    raw = white_path.read_bytes()
    out: dict[str, Any] = {"src": white, "down": white, "up": None}
    try:
        turned, info = await asyncio.to_thread(nail_orient.turn_cells, raw)
        tmid = _save_local_media(turned)
        if (design or {}).get("tips") == "up":  # flat-lay shot tip-up: the turned one is the cuticle-up ref
            out.update(down=tmid, up=white)
        else:
            out.update(up=tmid)
    except Exception as exc:  # noqa: BLE001 — keep the old (model-rotates) prompt
        out["error"] = str(exc)[:200]
        logger.warning("photoset turn_cells failed: %s", exc)
    _set_meta(card_id, refs=out)
    return out


def ref_for_shot(refs: dict, ref: Optional[str]) -> tuple[str, bool]:
    """(reference media for that shot, whether it is the turned tips-up one)."""
    if ref is not None and turned_shot(ref) and refs.get("up"):
        return refs["up"], True
    return refs.get("down"), False


# ── naming ────────────────────────────────────────────────────────────────

def slugify(text: str) -> str:
    t = unicodedata.normalize("NFKD", (text or "").replace("đ", "d").replace("Đ", "D"))
    t = "".join(ch for ch in t if not unicodedata.combining(ch)).lower()
    return re.sub(r"[^a-z0-9]+", "-", t).strip("-")


def seo_base(code: str, name: str, collection_name: str, shape: str) -> str:
    """QB_LNY27_11_jade-koi-blossom-lunar-new-year-press-on-nails-almond_ (lny27_finish / pt27_finish)."""
    coll = slugify(re.sub(r"\b(19|20)\d{2}\b", "", collection_name or ""))
    parts = [slugify(name)] + ([coll] if coll and coll not in slugify(name) else [])
    return f"{code}_{'-'.join(p for p in parts if p)}-press-on-nails-{shape}_"


def name_errors(name: str) -> list[str]:
    """Handora product name: max 2 meaningful English words, no tech words (lesson 03/12)."""
    errs = []
    words = name.split()
    if not 1 <= len(words) <= 2:
        errs.append("Tên tối đa 2 từ tiếng Anh")
    if not re.fullmatch(r"[A-Za-z][A-Za-z' -]*", name or ""):
        errs.append("Tên chỉ dùng chữ cái tiếng Anh")
    if re.search(r"\b(cat-?eye|polka|french|3d|chrome)\b", name, re.I):
        errs.append("Không dùng từ kỹ thuật (Cat-Eye/Polka/French/3D)")
    return errs


TEST_PREFIX = "TST"  # codes for sample cards — never a real Shopify SKU


def code_parts(code: str) -> Optional[tuple[str, str, int]]:
    m = re.fullmatch(r"([A-Z]{2,4})_([A-Z0-9]{2,10})_(\d{1,3})", (code or "").strip().upper())
    return (m.group(1), m.group(2), int(m.group(3))) if m else None


def collections() -> list[dict]:
    """Collections seen on Kanban cards: code part (LNY27) + name (first label) + next code."""
    with get_session() as s:
        cards = s.exec(select(KanbanCard)).all()
    seen: dict[str, dict] = {}
    for c in cards:
        p = code_parts(c.code or "")
        if not p:
            continue
        pre, coll, n = p
        if pre == TEST_PREFIX:  # sample/test cards never steer real codes
            continue
        d = seen.setdefault(coll, {"key": coll, "name": "", "prefix": pre, "max": 0, "count": 0, "_last": 0})
        d["count"] += 1
        d["max"] = max(d["max"], n)
        if c.id > d["_last"]:
            d["_last"], d["prefix"] = c.id, pre
        if not d["name"]:
            lab = next((l.get("text") for l in (c.labels or []) if isinstance(l, dict) and l.get("text")), "")
            d["name"] = (c.photoset or {}).get("collection_name") or lab or ""
    out = []
    for d in seen.values():
        d.pop("_last", None)
        d["next_code"] = next_code(d["prefix"], d["key"])
        out.append(d)
    return sorted(out, key=lambda d: -d["count"])


def _card_codes() -> dict[str, int]:
    with get_session() as s:
        return {(c.code or "").strip().upper(): c.id for c in s.exec(select(KanbanCard)).all() if c.code}


def next_code(prefix: str, coll: str) -> str:
    """Next free number for PREFIX_COLL_NN across Kanban cards AND live Shopify SKUs."""
    from flowboard.services import shopify_sku

    prefix, coll = prefix.strip().upper(), coll.strip().upper()
    mx = 0
    for code in _card_codes():
        p = code_parts(code)
        if p and p[1] == coll and p[0] == prefix:
            mx = max(mx, p[2])
    for sku in (shopify_sku.skus_with_stem(f"{prefix}_{coll}_") or {}):
        p = code_parts(shopify_sku.base_code(sku))
        if p and p[1] == coll and p[0] == prefix:
            mx = max(mx, p[2])
    return f"{prefix}_{coll}_{mx + 1:02d}"


def code_check(code: str) -> dict:
    """{used, where[], shopify: true|false|None} — None means Shopify could not be checked."""
    from flowboard.services import shopify_sku

    code = (code or "").strip().upper()
    where: list[str] = []
    cid = _card_codes().get(code)
    if cid:
        where.append(f"thẻ Kanban #{cid}")
    p = code_parts(code)
    shop = None
    if p:
        skus = shopify_sku.skus_with_stem(f"{p[0]}_{p[1]}_")
        if skus is not None:
            hits = [(k, v) for k, v in skus.items() if shopify_sku.base_code(k) == code]
            shop = bool(hits)
            if hits:
                v = hits[0][1]
                where.append(f"SKU Shopify: {v['title']} ({v['status']})")
    return {"code": code, "used": bool(where), "where": where, "shopify": shop}


# ── AI fill-in for empty popup fields (Owner 09/12/2026) ──────────────────

_SEASONS = ("SPR=Spring, SUM=Summer, FAL=Fall, WIN=Winter, VAL=Valentine, LNY=Lunar New Year, "
            "XMS=Christmas, HLW=Halloween, EST=Easter, STP=St Patrick, NYE=New Year, BRD=Bridal, EVD=Everyday")

_SUGGEST_SYSTEM = (
    "You name press-on nail sets for the shop Handora Nails. The image is a flat-lay of ten press-on nails on a "
    "white background (cuticle at the top, pointed free edge at the bottom). Reply with JSON only:\n"
    '{{"name": "<2 English words>", "collection_key": "<key>", "collection_name": "<name>", '
    '"shape": "<almond|square|coffin|stiletto|oval|round>", "why_vi": "<1 câu tiếng Việt>"}}\n'
    "Name rules: exactly 1-2 meaningful English words that evoke the design (colour + motif or mood, e.g. "
    "Bluebell Mist, Jade Koi, Sakura Mist); letters only; never technical words (Cat-Eye, Cat Eye, Magnetic, "
    "French, Polka, 3D, Chrome, Ombre, Gel, Nails, Set); never a collection or season word alone.\n"
    "Collection: pick the existing collection whose season/motif fits best: {existing}. Only if none fits, invent "
    "one: key = season code + 2-digit year ({seasons}), name = '<Season> 20YY'. Today is {today}: products are "
    "made ahead, so use the year of the NEXT time that season comes (e.g. in December a spring set is the next "
    "year's spring).\n"
    "Shape: judge from the free edge — pointed oval tip = almond, flat tip = square, flat tip with tapered sides = "
    "coffin, very sharp long point = stiletto, rounded wide tip = oval, short rounded = round."
)


def _ai_name(name: str) -> str:
    name = re.sub(r"[^A-Za-z' -]", " ", name or "")
    name = re.sub(r"\s+", " ", name).strip()
    return " ".join(w[:1].upper() + w[1:].lower() for w in name.split(" ")[:2])


def _prefix_for_new(key: str, cols: list[dict]) -> str:
    """A collection not on Kanban yet may already be on Shopify (PA_SPR27_01..08): reuse that prefix."""
    from flowboard.services import shopify_sku

    if not re.fullmatch(r"[A-Z0-9]{2,10}", key or ""):
        return "PA"
    best, n = "PA", 0
    for pre in dict.fromkeys(["PA", "QB"] + [c["prefix"] for c in cols]):
        got = len(shopify_sku.skus_with_stem(f"{pre}_{key}_") or {})
        if got > n:
            best, n = pre, got
    return best


async def suggest(image_path: str) -> dict:
    """AI look at the white photo -> {name, collection_key, collection_name, prefix, code, shape, why}.
    Fields it could not guess come back empty. The code skips Kanban + Shopify codes (next_code)."""
    from flowboard.services.llm.registry import run_llm

    cols = collections()
    existing = "; ".join(f"{c['key']} = {c['name'] or c['key']}" for c in cols) or "(none yet)"
    sysp = _SUGGEST_SYSTEM.format(existing=existing, seasons=_SEASONS, today=time.strftime("%Y-%m-%d"))
    d: dict = {}
    for _ in range(2):
        try:
            text = await run_llm("vision", "Name this nail set.", system_prompt=sysp, attachments=[image_path], timeout=150.0)
            m = re.search(r"\{.*\}", text or "", re.S)
            d = json.loads(m.group(0)) if m else {}
            if _ai_name(d.get("name", "")) and not name_errors(_ai_name(d.get("name", ""))):
                break
        except Exception as exc:  # noqa: BLE001
            logger.warning("photoset suggest failed: %s", exc)
    name = _ai_name(d.get("name", ""))
    if name_errors(name):
        name = ""
    key = re.sub(r"[^A-Z0-9]", "", str(d.get("collection_key", "")).upper())[:10]
    known = next((c for c in cols if c["key"] == key), None)
    cname = (known or {}).get("name") or str(d.get("collection_name") or "").strip()[:40]
    prefix = (known or {}).get("prefix") or _prefix_for_new(key, cols)
    shape = str(d.get("shape", "")).strip().lower()
    if shape not in SHAPES:
        shape = ""
    code = ""
    if re.fullmatch(r"[A-Z0-9]{2,10}", key or ""):
        try:
            code = next_code(prefix, key)
        except Exception:  # noqa: BLE001
            code = ""
    return {"name": name, "collection_key": key if code else "", "collection_name": cname if code else "",
            "collection_new": known is None and bool(code), "prefix": prefix, "code": code, "shape": shape,
            "why": str(d.get("why_vi") or "")[:300]}


# ── job ───────────────────────────────────────────────────────────────────

_RUNNING: set[int] = set()


SEM_SETTLE_S = 0.5


class _PrioSem:
    """Semaphore that wakes waiters by priority (not arrival order).

    Owner 14/12: PA_ cards (Owner priority) must run before QB_ cards, also when a PA card is queued later.
    Key = (0 if PA_ else 1, list pos, card id, arrival seq); lowest key goes first."""

    def __init__(self, n: int) -> None:
        self._free = n
        self._waiters: list[tuple[tuple, "asyncio.Future[None]"]] = []
        self._seq = 0

    def acquire(self, key: tuple = ()):  # -> awaitable context manager
        return _PrioCtx(self, key)

    async def _get(self, key: tuple) -> None:
        self._seq += 1
        fut: "asyncio.Future[None]" = asyncio.get_event_loop().create_future()
        item = ((*key, self._seq), fut)
        self._waiters.append(item)
        # Grant on a short delay, never on the spot: after a restart resume_all() starts every card in DB order and
        # the first arrival would otherwise take a free lock before a PA_ card had even registered.
        asyncio.get_event_loop().call_later(SEM_SETTLE_S, self._grant)
        try:
            await fut
        except BaseException:
            if item in self._waiters:
                self._waiters.remove(item)
            elif fut.done() and not fut.cancelled():
                self._put()  # was granted just as we were cancelled
            raise

    def _grant(self) -> None:
        while self._free > 0 and self._waiters:
            self._waiters.sort(key=lambda w: w[0])
            _k, fut = self._waiters.pop(0)
            if not fut.done():
                self._free -= 1
                fut.set_result(None)

    def _put(self) -> None:
        self._free += 1
        self._grant()

    def waiting(self) -> list[tuple]:
        return sorted(k for k, _f in self._waiters)


class _PrioCtx:
    def __init__(self, sem: _PrioSem, key: tuple) -> None:
        self._sem, self._key = sem, key

    async def __aenter__(self) -> None:
        await self._sem._get(self._key)

    async def __aexit__(self, *exc) -> None:
        self._sem._put()


def card_priority(code: str, list_pos: float = 0.0, card_id: int = 0) -> tuple:
    """PA_ codes first (all boards, Valentine and Spring), then the card's board position."""
    return (0 if (code or "").upper().startswith("PA_") else 1, float(list_pos or 0), int(card_id or 0))


def _card_key(card_id: int) -> tuple:
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        return card_priority(c.code, c.pos, c.id) if c is not None else (1, 0.0, card_id)


_GEN_SEM: Optional[_PrioSem] = None


def parallel_cards() -> int:
    """Owner 12/12: Valentine sets took 3-5 h one card after another. Up to N cards run side by side (default 3 =
    FLOWBOARD_FLOW_LANES_PER_USER): every Flow request of a card goes through the worker's per-user lanes
    (processor._UserLanes -> account_pool.lane_slot), so each running card ends up on its own Flow account and the
    30-60 s pacing stays per account (processor._pace_image_send). NB3 only, no model downgrade (kd._nb3_only)."""
    try:
        return max(1, min(6, int(os.environ.get("FLOWBOARD_PHOTOSET_PARALLEL", "3"))))
    except ValueError:
        return 3


def _lock() -> _PrioSem:
    global _GEN_SEM
    if _GEN_SEM is None:
        _GEN_SEM = _PrioSem(parallel_cards())
    return _GEN_SEM


def _set_meta(card_id: int, **kw) -> dict:
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        meta = dict(c.photoset or {})
        meta.update(kw)
        c.photoset = meta
        c.updated_at = kb.now()
        s.add(c)
        s.commit()
        return meta


def _comment(card_id: int, text: str) -> None:
    with get_session() as s:
        s.add(KanbanComment(card_id=card_id, author="Phòng Ảnh SP", is_agent=True, text=text[:4000]))
        s.commit()


def _move(card_id: int, auto: str) -> None:
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        l = s.exec(select(KanbanList).where(KanbanList.board_id == c.board_id,
                                            KanbanList.auto_status == auto)).first()
        if l is not None and l.id != c.list_id:
            c.list_id = l.id
            c.pos = kb._end_pos(s, l.id)
        c.auto_key = auto
        c.updated_at = kb.now()
        s.add(c)
        s.commit()


def _save_local_media(raw: bytes, mime: str = "image/png") -> str:
    from flowboard.services import media as media_service

    mid = str(uuid.uuid4())
    ext = ".png" if mime == "image/png" else ".jpg"
    path = media_service.MEDIA_CACHE_DIR / f"{mid}{ext}"
    path.write_bytes(raw)
    with get_session() as s:
        s.add(Asset(uuid_media_id=mid, kind="image", local_path=str(path), mime=mime))
        s.commit()
    try:  # 11/12: thumbnail tạo sẵn lúc lưu -> thẻ Kanban không phải chờ resize
        from flowboard.routes.media import pregen_thumbs
        pregen_thumbs(path, mid)
    except Exception:  # noqa: BLE001
        logger.debug("pregen thumbs failed", exc_info=True)
    return mid


async def _media_path(mid: str) -> Optional[Path]:
    from flowboard.services import media as media_service

    p = media_service.cached_path(mid)
    if p is None:
        got = await media_service.fetch_and_cache(mid)
        p = got[2] if got else None
    return p


def _node_media(node_id: int) -> Optional[str]:
    with get_session() as s:
        n = s.get(Node, node_id)
        m = kb._node_media(n)
    return m[0] if m else None


# Owner 09/12: product photos = Nano Banana 3 only (no quiet fallback), square 2k.
MAX_FLIP_RETRIES = int(os.getenv("FLOWBOARD_PHOTOSET_FLIP_RETRIES", "2"))
NB3_PARAMS: dict[str, Any] = {"image_resolution": "2k", "thinking_level": "medium", "strict_model": True}
_MODEL_LABELS = {"BELUGA_THINKING_MED": "Nano Banana 3", "BELUGA_THINKING_LOW": "Nano Banana 3",
                 "BELUGA_THINKING_HIGH": "Nano Banana 3", "BELUGA": "Nano Banana 2.1", "NARWHAL": "Nano Banana 2",
                 "HARBOR_SEAL": "Nano Banana 2 Lite", "GEM_PIX_2": "Nano Banana Pro"}


def is_nb3_label(label: Optional[str]) -> Optional[bool]:
    """True = Nano Banana 3; False = model khác (2.1/2/Pro/GPT, hoặc NB3 bị hạ); None = không rõ."""
    t = str(label or "")
    if not t or "chưa báo model" in t or t.lower().startswith("không rõ"):
        return None
    if "→" in t and "2.1" in t:  # "NB3 hết lượt → chạy bằng 2.1"
        return False
    if t.startswith("Nano Banana 3") or t.upper().startswith(("NANO_BANANA_3", "BELUGA_THINKING")):
        return True
    if t.startswith(("Nano Banana 2", "Nano Banana Pro", "Nano Banana PRO", "GPT")) or t.upper().startswith("OPENAI"):
        return False
    return None  # tag lạ: không đoán


def request_model_label(req: Optional[Request]) -> str:
    """Model đã vẽ ảnh của 1 request (media_entries > image_model_used > params)."""
    if req is None:
        return ""
    res, prm = dict(req.result or {}), dict(req.params or {})
    ents = [e for e in (res.get("media_entries") or []) if isinstance(e, dict) and e.get("model_used")]
    if ents:
        lab = model_label(ents[0]["model_used"])
    elif res.get("image_model_used"):
        lab = model_label("BELUGA" if res["image_model_used"] == "NANO_BANANA_2_1" else str(res["image_model_used"]))
    else:
        m = str(prm.get("image_model") or "")
        if m.upper().startswith("OPENAI") or res.get("via"):
            lab = "GPT Image" + (f" ({m.split(':', 1)[-1]})" if ":" in m else "")
        elif m in ("NANO_BANANA_3", ""):
            lab = "Nano Banana 3" if m else ""
        else:
            from flowboard.services import model_pick
            lab = model_pick.label(m) or m
    return lab + (f" · {res['model_note']}" if res.get("model_note") else "")


def _requests_by_photo(s) -> dict[int, list]:
    out: dict[int, list] = {}
    for r in s.exec(select(Request).where(Request.type.in_(("edit_image", "gen_image")))
                    .order_by(Request.id.desc())).all():
        prm = r.params or {}
        pid = prm.get("_kanban_photo_id") or prm.get("_kanban_photoset_photo")
        if isinstance(pid, int):
            out.setdefault(pid, []).append(r)
    return out


def audit_models(dry_run: bool = False) -> dict:
    """Owner 11/12: ghi bù model vào lịch sử ảnh (từ request), đánh dấu ảnh tay/hộp KHÔNG phải NB3
    (needs_nb3) + bình luận trên thẻ để tạo lại bằng NB3. Không tự tạo lại (tốn lượt)."""
    labels = {sh[3] for sh in SHOTS}
    out: dict[str, Any] = {"checked": 0, "nb3": 0, "other": [], "unknown": [], "backfilled": 0}
    with get_session() as s:
        photos = s.exec(select(KanbanPhoto).where(KanbanPhoto.is_reference == False)).all()  # noqa: E712
        cards: dict[int, list[str]] = {}
        by_photo = _requests_by_photo(s)
        for p in photos:
            if (p.label or "") not in labels or not p.media_id:
                continue
            out["checked"] += 1
            m = kb.photo_model(p)
            if not m:  # bản cũ không ghi model: tìm request đã vẽ ảnh này
                hist = list(p.history or [])
                draw = next((i for i in range(len(hist) - 1, -1, -1)
                             if isinstance(hist[i], dict) and kb._hist_kind(hist[i])), None)
                mid = hist[draw]["media_id"] if draw is not None else None
                req = None
                if mid:
                    for r in by_photo.get(p.id, []):
                        if mid in ((r.result or {}).get("media_ids") or []):
                            req = r
                            break
                m = request_model_label(req) if req is not None else ""
                if m and draw is not None:
                    hist[draw] = {**hist[draw], "model": m}
                    p.history = hist
                    out["backfilled"] += 1
            ok = is_nb3_label(m)
            c = s.get(KanbanCard, p.card_id)
            item = {"card": c.code if c else p.card_id, "photo": p.id, "label": p.label, "model": m or None,
                    "status": p.status}
            if ok:
                out["nb3"] += 1
                continue
            (out["other"] if ok is False else out["unknown"]).append(item)
            if ok is False:
                rej = dict(p.reject or {})
                if not rej.get("needs_nb3"):
                    rej["needs_nb3"] = True
                    p.reject = rej
                    cards.setdefault(p.card_id, []).append(f"{p.label} ({m})")
            s.add(p)
        if not dry_run:
            for cid, items in cards.items():
                s.add(KanbanComment(card_id=cid, author="AI", is_agent=True,
                                    text="Rà model (Owner 11/12: ảnh tay + hộp chỉ Nano Banana 3): ảnh tạo bằng model "
                                         "khác → cần tạo lại bằng NB3: " + "; ".join(items)))
            s.commit()
        else:
            s.rollback()
    out["marked_cards"] = len(cards)
    return out


def model_label(tag: str) -> str:
    """'Nano Banana 3 (BELUGA_THINKING_MED)'; unknown when an old extension did not report it."""
    if not tag:
        return "Nano Banana (extension chưa báo model)"
    return f"{_MODEL_LABELS.get(tag, tag)} ({tag})"


def _note_model(card_id: int, key: str, label: str) -> None:
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        if c is None:
            return
        meta = dict(c.photoset or {})
        models = dict(meta.get("models") or {})
        models[key] = label
        meta["models"] = models
        c.photoset = meta
        s.add(c)
        s.commit()


# ── Google content filter (PUBLIC_ERROR_UNSAFE_GENERATION) ───────────────
# Owner 09/12: "Thử lại" on a ✦-only reject failed with UNSAFE_GENERATION. Prompts
# that ask to "remove the watermark" or describe skin/fingers in detail trip the
# filter. Every edit is sent through safe_prompt(); on UNSAFE we soften further,
# then switch to Nano Banana 2.1, before giving up with a Vietnamese message.
# Owner 11/12: ảnh tay + hộp CHỈ Nano Banana 3 — thang UNSAFE chỉ đổi câu lệnh/seed, không đổi model.
UNSAFE_LADDER: tuple[tuple[int, str], ...] = ((1, MODEL), (2, MODEL), (2, MODEL))
_WM = re.compile(r"\s*\(?\s*(?:✦\s*)?(?:AI[- ]?)?watermarks?(?:\s+of\s+the\s+AI\s+tool)?\s*\)?", re.I)


def is_unsafe(err: Optional[str]) -> bool:
    u = str(err or "").upper()
    return "UNSAFE_GENERATION" in u or "PUBLIC_ERROR_UNSAFE" in u


def safe_prompt(prompt: str, level: int = 0) -> str:
    """level 0: never say 'watermark'; 1: also neutral body words; 2: short generic edit."""
    t = re.sub(r"\s*\([^)]*watermark[^)]*\)", "", prompt or "", flags=re.I)
    t = t.replace("\u2726", "four-point star")
    t = _WM.sub(" mark", t)
    t = re.sub(r"\bremov(e|ing)\b", "clean up", t, flags=re.I)
    t = re.sub(r"\s{2,}", " ", t).strip()
    if level >= 1:
        for a_, b_ in ((r"\bskin\b", "surface"), (r"\bknuckles?\b", "joints"), (r"\bnaked\b", "bare"),
                       (r"\bbody\b", "item"), (r"\bflesh\b", "natural")):
            t = re.sub(a_, b_, t, flags=re.I)
    if level >= 2:
        first = " ".join(re.split(r"(?<=[.!?])\s+", t)[:2])
        t = (first + " Keep everything else in the product photo unchanged. Photorealistic e-commerce photo of "
             "press-on nails, clean, natural light.")
    return t


async def _edit(card_id: int, photo_id: int, src: str, white: str, prompt: str, user_id: Optional[int],
                model: str = MODEL, pick: Optional[str] = None) -> tuple[str, str]:
    """edit_image with the UNSAFE ladder: safe prompt first, softer prompt, then NB2.1."""
    last: Optional[Exception] = None
    for level, mdl in ((0, model),) + UNSAFE_LADDER:
        try:
            return await _edit_once(card_id, photo_id, src, white, safe_prompt(prompt, level), user_id, mdl, pick)
        except RuntimeError as exc:
            if not is_unsafe(str(exc)):
                raise
            last = exc
            logger.warning("photo %s: Google UNSAFE at level %s/%s -> softer prompt", photo_id, level, mdl)
    raise RuntimeError(f"UNSAFE_ALL: {last}")


async def _edit_once(card_id: int, photo_id: int, src: str, white: str, prompt: str, user_id: Optional[int],
                     model: str = MODEL, pick: Optional[str] = None) -> tuple[str, str]:
    """One edit_image request, waited on. Returns (raw media id, model that really rendered it)."""
    from flowboard.worker.processor import get_worker

    params: dict[str, Any] = {
        "prompt": prompt, "source_media_id": src, "ref_media_ids": [white],
        "aspect_ratio": "IMAGE_ASPECT_RATIO_SQUARE", "image_model": model,
        **NB3_PARAMS,
        "_kanban_photoset": card_id, "_kanban_photoset_photo": photo_id,
    }
    # Owner 11/12: ảnh tay + hộp chỉ NB3 — bỏ ô chọn model, worker không hạ model (_nb3_only):
    # hết lượt thì đổi tài khoản còn NB3, hết cả thì thẻ "Chờ NB3".
    params["image_model"], params["_nb3_only"] = MODEL, True
    if user_id is not None:
        params["_user_id"] = user_id
    with get_session() as s:
        req = Request(node_id=None, type="edit_image", params=params, status="queued")
        s.add(req)
        s.commit()
        s.refresh(req)
        rid = req.id
    get_worker().enqueue(rid)
    t0 = time.time()
    while True:
        await asyncio.sleep(4)
        with get_session() as s:
            r = s.get(Request, rid)
            st, res, err = r.status, dict(r.result or {}), r.error
        if st == "done":
            mids = [m for m in (res.get("media_ids") or []) if isinstance(m, str) and m]
            if not mids:
                raise RuntimeError("no_media_returned")
            ents = [e for e in (res.get("media_entries") or []) if isinstance(e, dict)]
            used = next((e.get("model_used") for e in ents if e.get("media_id") == mids[0] and e.get("model_used")), "")
            label = model_label(used or ("BELUGA" if res.get("image_model_used") else ""))
            label += (f" · {res['model_note']}" if res.get("model_note") else "")
            if is_nb3_label(label) is False:  # không bao giờ nhận ảnh model khác (Owner 11/12)
                raise RuntimeError(f"WRONG_MODEL: Google trả ảnh {label}, không phải Nano Banana 3")
            return mids[0], label
        if st in ("failed", "timeout", "canceled"):
            raise RuntimeError(f"{st}: {(err or '')[:200]}")
        if time.time() - t0 > 1500:
            raise RuntimeError("timeout_25min")


RETRY_GAPS = (30, 120)  # s between the 3 tries of a real (non-quota) error


class QuotaWait(RuntimeError):
    """Every Flow account is out of quota: the card waits instead of failing."""

    def __init__(self, until: Optional[float], err: str = "") -> None:
        super().__init__(f"quota until {until}: {err}")
        self.until, self.err = until, err


def _wait_step(until: Optional[float]) -> str:
    at = kb.hhmm_vn(until)
    return (f"Chờ NB3: hết lượt Nano Banana 3 mọi tài khoản, tự tạo lại lúc {at} (không hạ model)" if at
            else "Chờ NB3: tự tạo lại khi có tài khoản Flow còn lượt Nano Banana 3 (không hạ model)")


def _wait_quota(card_id: int, until: Optional[float]) -> None:
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        was = (c.photoset or {}).get("status") if c else None
    step = _wait_step(until)
    _set_meta(card_id, status="waiting_quota", step=step, retry_at=until, current=None, error=None)
    if was != "waiting_quota":
        _comment(card_id, f"Hết lượt Nano Banana 3 trên mọi tài khoản Flow → {step} "
                          "(tự đổi sang tài khoản khác còn lượt NB3 nếu có kết nối; không dùng model khác).")


def _release_card_photos(card_id: int, why: str) -> int:
    """The card job died: its shots must not stay 'regenerating' (12/12: flag stuck, reject/Tạo lại got 409)."""
    n = 0
    with get_session() as s:
        for p in s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == card_id,
                                                  KanbanPhoto.status == "regenerating")).all():
            kb._release_photo(s, p, why)
            n += 1
        s.commit()
    return n


_valentine_lock = _PrioSem(parallel_cards())  # 14/12 Owner: PA_VLT27 3 cards side by side (3 lanes max, one account per lane); PA before QB via card_priority
_valentine_ready = 0.0


def max_run_s() -> float:
    """A single Valentine card may hold the one-at-a-time lock this long (14/12: QB_VLT_46 sat on it for hours,
    every shot timing out 3x on dead Flow tabs, while 12 PA cards waited)."""
    try:
        return max(600.0, float(os.environ.get("FLOWBOARD_PHOTOSET_MAX_MIN", "40")) * 60)
    except ValueError:
        return 2400.0


async def _requeue_later(card_id: int, user_id: Optional[int], delay: float = 5.0) -> None:
    await asyncio.sleep(delay)
    await run(card_id, user_id)


async def _run_paced(card_id: int, user_id: Optional[int]) -> None:
    """One Valentine set at a time (PA_ before QB_), including automatic quota retries and restarts."""
    global _valentine_ready
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        if c is None:
            return
        valentine = (c.code or "").startswith(("PA_VLT27_", "QB_VLT_"))
        key = card_priority(c.code, c.pos, c.id)
    if not valentine:
        return await _run(card_id, user_id)
    async with _valentine_lock.acquire(key):
        await asyncio.sleep(max(0, _valentine_ready - time.monotonic()))
        ok, until = kb.quota_state(nb3=True)
        if not ok:
            _wait_quota(card_id, until)
            return
        try:
            await asyncio.wait_for(_run(card_id, user_id), max_run_s())
        except asyncio.TimeoutError:
            # Free the lock for the next card; unfinished shots stay 'regenerating' and are resumed later.
            _set_meta(card_id, status="queued", step="Chờ tạo lại · NB3 · nhường thẻ khác (thẻ chạy quá lâu)",
                      current=None)
            _comment(card_id, f"Thẻ chạy quá {int(max_run_s() // 60)} phút (Flow timeout liên tục) → nhường hàng "
                              "cho thẻ khác, tự chạy lại sau.")
            asyncio.get_event_loop().create_task(_requeue_later(card_id, user_id, 30))
        finally:
            _valentine_ready = time.monotonic() + random.uniform(60, 90)


async def run(card_id: int, user_id: Optional[int]) -> None:
    if card_id in _RUNNING:
        return
    _RUNNING.add(card_id)
    token = users.current_user_id.set(user_id)
    from flowboard.services import llm_queue as _lq
    _lq.PRIORITY.set(1)  # photoset LLM calls go first on the main PC and get their own 9router threads
    try:
        await _run_paced(card_id, user_id)
    except QuotaWait as qw:
        _wait_quota(card_id, qw.until)
    except Exception as exc:  # noqa: BLE001
        logger.exception("photoset job failed")
        _set_meta(card_id, status="failed", step=f"Lỗi: {str(exc)[:200]}", error=str(exc)[:300])
        _comment(card_id, f"Bộ ảnh SP dừng vì lỗi: {str(exc)[:300]}")
        _release_card_photos(card_id, f"Job bộ ảnh dừng vì lỗi: {str(exc)[:120]}")
    finally:
        users.current_user_id.reset(token)
        _RUNNING.discard(card_id)


async def _run(card_id: int, user_id: Optional[int]) -> None:
    from flowboard.services import kanban_finish as fin

    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        meta = dict(c.photoset or {})
        code = c.code or f"CARD{card_id}"
        photos = {p.id: p for p in s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == card_id)).all()}
    name, shape = meta.get("name") or code, meta.get("shape") or "almond"
    ids = meta.get("photos") or {}
    white_p = photos.get(ids.get("white"))
    if white_p is None or not white_p.media_id:
        raise RuntimeError("thiếu ảnh nền trắng")
    # Lane b keeps the original sample (star removed) as the reference even after
    # the Canva thumbnail has replaced photo 1 (Owner 09/12).
    white = meta.get("source_media") or white_p.media_id
    white_path = await _media_path(white)
    if white_path is None:
        raise RuntimeError("không đọc được file ảnh nền trắng")

    folder = SETS_DIR / re.sub(r"[^A-Za-z0-9_-]", "_", code)
    folder.mkdir(parents=True, exist_ok=True)
    base = seo_base(code, name, meta.get("collection_name") or "", shape)
    flat = folder / f"{base}01-flat-lay.jpg"
    if not flat.exists() and not any(folder.glob("*01-flat-lay.jpg")):
        flat.write_bytes(fin.to_jpg(white_path.read_bytes(), 1080))
    (folder / "07_SIZE_CHART.txt").write_text(
        "Ảnh 7 = size chart chung Shopify gid://shopify/MediaImage/27156316520544 "
        "(+ toolkit 27332952227936), gắn lúc up.\n", encoding="utf-8")
    step = ("Chờ tạo lại · NB3 · mỗi lần một thẻ Valentine" if code.startswith(("PA_VLT27_", "QB_VLT_"))
            else f"Đang xếp hàng (chạy tối đa {parallel_cards()} thẻ song song)")
    meta = _set_meta(card_id, status="queued", step=step,
                     folder=str(folder), seo_base=base)

    async with _lock().acquire(_card_key(card_id)):
        _move(card_id, "running")
        design = meta.get("design")
        # mode 2 cards store {"job", "variant", ...} under meta["design"] (routes/kanban.py) - that is NOT the
        # per-nail read-out: without top/bottom lists the card failed with KeyError 'top' (cards 51-53, 12/12).
        if not (isinstance(design, dict) and isinstance(design.get("top"), list) and isinstance(design.get("bottom"), list)):
            _set_meta(card_id, status="running", step="AI đang đọc design 10 móng")
            keep = design if isinstance(design, dict) else {}
            design = {**keep, **await read_design(str(white_path.resolve()), name)}
            _set_meta(card_id, design=design)
            rows = "\n".join(f"{'Trên' if r == 'top' else 'Dưới'} {i + 1}: {t}"
                             for r in ("top", "bottom") for i, t in enumerate(design[r]))
            _comment(card_id, f"AI đọc design ({design.get('summary_vi') or name}):\n{rows}")
        refs = ref_nodes()
        orefs = await shot_refs(card_id, white, white_path, design)
        if orefs.get("error"):
            _comment(card_id, f"Không tách được lưới 2×5 móng để xoay sẵn ảnh mẫu ({orefs['error']}) — "
                              "ảnh tay hướng lên dùng prompt xoay cũ, soi kỹ chiều móng.")
        total = len(SHOTS)
        for i, (key, ref, row, label, suffix, amin) in enumerate(SHOTS, 1):
            pid = ids.get(key)
            with get_session() as s:
                p = s.get(KanbanPhoto, pid) if pid else None
                if p is None or p.status != "regenerating":
                    continue
            src = _node_media(refs[ref])
            if not src:
                raise RuntimeError(f"không thấy ảnh ref {ref} (node {refs[ref]})")
            ref_mid, ref_turned = ref_for_shot(orefs, ref)
            ref_path = await _media_path(ref_mid) or white_path
            extra, qa, raw_mid, last_err, best = "", {"ok": None}, None, "", None
            for qa_round in range(MAX_FLIP_RETRIES + 1):
                prompt = box_prompt(name, shape, extra) if row is None else hand_prompt(name, shape, design, ref, row,
                                                                          ready=ref_turned, extra=extra)
                raw_mid = None
                attempt, hops = 0, 0
                while attempt < 3:
                    ok, until = kb.quota_state(nb3=True)
                    if not ok:  # every account is out of NB3 quota: wait, don't burn a try
                        raise QuotaWait(until, last_err or "BOQ_QUOTA_DAILY")
                    _set_meta(card_id, status="running", step=f"Tạo ảnh {i}/{total} · {label[2:]}"
                              + (f" (tạo lại vì ngược móng {qa_round})" if qa_round else "")
                              + (f" (thử lại {attempt})" if attempt else ""), current=key)
                    try:
                        raw_mid, used_model = await _edit(card_id, pid, src, ref_mid, prompt, user_id)
                        break
                    except Exception as exc:  # noqa: BLE001
                        last_err = str(exc)[:200]
                        logger.warning("photoset %s %s try %d: %s", code, key, attempt + 1, exc)
                        if kb.is_quota_text(exc):
                            ok, until = kb.quota_state(nb3=True)
                            if not ok:
                                raise QuotaWait(until, last_err)
                            hops += 1
                            if hops <= 3:  # another account still has quota: the pool switches to it
                                await asyncio.sleep(5)
                                continue
                        attempt += 1
                        if attempt < 3:  # real error: retry with a growing gap (Owner 09/12)
                            await asyncio.sleep(RETRY_GAPS[attempt - 1])
                if raw_mid is None:
                    break
                _set_meta(card_id, step=f"AI soát chiều móng ảnh {i}/{total} · {label[2:]}")
                rp = await _media_path(raw_mid)
                qa_path = rp
                if rp is not None:  # QA the photo the Owner will see: ✦ removed first (it is not an issue)
                    try:
                        png0, _n = await asyncio.to_thread(fin.clean, rp.read_bytes(), amin)
                        qa_path = folder / f".qa_{key}.png"
                        qa_path.write_bytes(png0)
                    except Exception:  # noqa: BLE001
                        qa_path = rp
                box_ref = None
                if row is None:
                    _bp = await _media_path(src)
                    box_ref = str(_bp.resolve()) if _bp else None
                qa = await qa_photo(str(qa_path.resolve()), str(ref_path.resolve()), row, ref_turned, box_ref) if qa_path else {"ok": None}
                if qa_path is not None and qa_path.name.startswith(".qa_"):
                    qa_path.unlink(missing_ok=True)
                _nbad = lambda q: len(q.get("flipped") or []) + len(q.get("band_wrong") or []) + (2 if q.get("box_off") else 0)  # noqa: E731
                if best is None or (_nbad(qa) < _nbad(best[2])):
                    best = (raw_mid, used_model, qa)
                if not _nbad(qa):
                    break
                extra = ""
                if qa.get("flipped"):
                    extra += ("IMPORTANT: a previous attempt put the design of the " + ", ".join(qa["flipped"])
                              + " nail(s) upside down. On every finger the free-edge motifs of the flat-lay nail must sit "
                              "at the fingertip end and the cuticle motifs where the nail meets the skin. ")
                if qa.get("band_wrong"):
                    extra += ("IMPORTANT: a previous attempt drew the French tip / band / dividing line of the "
                              + ", ".join(qa["band_wrong"]) + " nail(s) at the wrong height. Copy the exact position of "
                              "that line from the flat-lay nail: the same fraction of the nail length measured from the "
                              "free edge (a tip that ends mid-nail must end mid-nail, not near the cuticle).")
                if qa.get("box_off"):
                    extra += ("IMPORTANT: a previous attempt moved/tilted the box. Keep the box, tray and lid exactly as in "
                              "Image 2: straight, same position, same size and same camera angle. ")
                _comment(card_id, f"Ảnh {label}: AI soát thấy "
                                  + ("hộp nghiêng/lệch so với ảnh chuẩn " if qa.get("box_off") else "")
                                  + ("ngược design móng (" + ", ".join(qa["flipped"]) + ") " if qa.get("flipped") else "")
                                  + ("lệch tỷ lệ french/đường chia (" + ", ".join(qa["band_wrong"]) + ") " if qa.get("band_wrong") else "")
                                  + f"→ tự tạo lại ({qa_round + 1}/{MAX_FLIP_RETRIES}).")
            if best is not None:
                raw_mid, used_model, qa = best
            if raw_mid is None:
                with get_session() as s:
                    p = s.get(KanbanPhoto, pid)
                    p.status = "failed"
                    p.reject = {"error": kb.friendly_error(last_err)}
                    p.updated_at = kb.now()
                    s.add(p)
                    s.commit()
                _comment(card_id, f"Ảnh {label}: lỗi sau 3 lần thử ({last_err}).")
                continue
            _set_meta(card_id, step=f"Làm sạch ✦ ảnh {i}/{total} · {label[2:]}")
            raw_path = await _media_path(raw_mid)
            note, clean_mid = "không tải được ảnh thô để làm sạch", raw_mid
            if raw_path is not None:
                try:
                    png, note = await asyncio.to_thread(fin.clean, raw_path.read_bytes(), amin)
                    clean_mid = _save_local_media(png)
                    (folder / f"{base}{suffix}.jpg").write_bytes(await asyncio.to_thread(fin.to_jpg, png, 1600))
                except Exception as exc:  # noqa: BLE001
                    note = f"làm sạch lỗi: {exc}"
            if kb.STAR_LEFT in note or kb.LOW_RES in note:  # 16/12: never hand the Owner a photo that still has the ✦ / a 512 raw
                low = kb.LOW_RES in note
                with get_session() as s:
                    p = s.get(KanbanPhoto, pid)
                    p.status = "failed"
                    p.reject = {"error": kb.LOW_ERR if low else kb.STAR_ERR}
                    p.updated_at = kb.now()
                    s.add(p)
                    s.commit()
                _comment(card_id, f"Ảnh {label}: ảnh thô Flow chỉ <1024px (bản xem trước nhiễu) → không phóng 2048, không gửi duyệt, KHÔNG tự tạo lại; bấm Tạo lại nếu muốn (cập nhật extension 0.2.20 trước)."
                         if low else f"Ảnh {label}: còn dấu ✦ sau khi làm sạch → không gửi duyệt, tự tạo lại.")
                continue
            with get_session() as s:
                p = s.get(KanbanPhoto, pid)
                hist = list(p.history or [])
                hist.append({"media_id": raw_mid, "at": kb.iso(kb.now()), "note": f"Ảnh thô {used_model}",
                             "model": used_model, "kind": "fresh"})
                if clean_mid != raw_mid:
                    hist.append({"media_id": clean_mid, "at": kb.iso(kb.now()), "note": "Đã làm sạch: " + note})
                p.history = hist
                p.media_id = clean_mid
                p.status = "pending"
                p.reject = {k: v for k, v in (p.reject or {}).items() if k == "auto_regen"}
                p.updated_at = kb.now()
                s.add(p)
                s.commit()
            qa_txt = ("AI soát: đạt" if qa.get("ok") else f"AI soát: nghi lỗi — {qa.get('issues')}" if qa.get("ok") is False
                      else "AI soát: không chạy được")
            _comment(card_id, f"Ảnh {label}: xong bằng {used_model} ({note}). {qa_txt}.")
            _note_model(card_id, key, used_model)
            if row is not None:  # Owner 09/12: thumb checked on its own (whole-hand QA missed it)
                try:
                    from flowboard.services import kanban_fixnail as fx
                    _set_meta(card_id, step=f"AI soát riêng ngón cái ảnh {i}/{total} · {label[2:]}")
                    await fx.thumb_guard(pid, user_id)
                except Exception:  # noqa: BLE001
                    logger.exception("thumb guard failed")
        with get_session() as s:
            ps = s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == card_id)).all()
            failed = [p for p in ps if p.status == "failed"]
            n_ok = len([p for p in ps if not p.is_reference and p.status == "pending"])
        files = sorted(x.name for x in folder.iterdir() if x.is_file())
        _set_meta(card_id, status="done" if not failed else "partial",
                  step=f"Xong {n_ok}/{total} ảnh" + (f", lỗi {len(failed)}" if failed else ""),
                  current=None, files=files, finished_at=kb.iso(kb.now()))
        _move(card_id, "done")
        _comment(card_id, f"Bộ ảnh SP xong {n_ok}/{total} ảnh → cột Chờ duyệt. Thư mục: {folder} "
                          f"({len(files)} file, tên SEO {base}NN-…).")


def start(card_id: int) -> None:
    uid = users.current_user_id.get()
    asyncio.get_event_loop().create_task(run(card_id, uid))


def resume_all() -> int:
    """After a restart/deploy: continue every photoset job that had not finished."""
    with get_session() as s:
        rows = s.exec(select(KanbanCard)).all()
        todo = []
        for c in rows:
            st = (c.photoset or {}).get("status")
            if st in ("queued", "running"):
                b = s.get(kb.KanbanBoard, c.board_id)
                todo.append((c.id, (c.photoset or {}).get("user_id"), b))
    for cid, uid, _b in todo:
        asyncio.get_event_loop().create_task(run(cid, uid))
    from flowboard.services import kanban_toe_photos as ktp  # toe cards: bộ ảnh chân đang dở

    return len(todo) + ktp.resume_all()


QUOTA_TICK_S = 60


def quota_tick() -> int:
    """Owner 09/12: cards sat on "Lỗi" because the Flow account ran out of quota.
    Mark them "Chờ lượt", and once any account can generate again (another account
    connected, or the daily quota reopened) re-queue them; the photo-set lock runs
    the cards one after another. Returns how many cards/photos were re-queued."""
    ok, until = kb.quota_state(nb3=True)
    waiting: list[tuple[int, Optional[int]]] = []
    singles: list[int] = []
    with get_session() as s:
        for c in s.exec(select(KanbanCard)).all():
            m = dict(c.photoset or {})
            keys = {v for k, v in (m.get("photos") or {}).items() if k != "white"}
            failed = s.exec(select(KanbanPhoto).where(KanbanPhoto.card_id == c.id,
                                                      KanbanPhoto.status == "failed")).all()
            quota_failed = [p for p in failed if kb.is_quota_text((p.reject or {}).get("error"))]
            st = m.get("status")
            if st == "waiting_quota" and (m.get("not_before") or 0) > time.time():
                continue
            if st == "waiting_quota" or (st in ("partial", "failed", "done")
                                         and any(p.id in keys for p in quota_failed)):
                if st != "waiting_quota" and not ok:
                    m.update(status="waiting_quota", retry_at=until, step=_wait_step(until))
                    c.photoset = m
                    s.add(c)
                waiting.append((c.id, m.get("user_id")))
            singles += [p.id for p in quota_failed if p.id not in keys]
        s.commit()
    if not ok:
        return 0
    n = 0
    for cid, uid in waiting:
        if cid in _RUNNING:
            continue
        retry_failed(cid)
        _comment(cid, "Đã có tài khoản Flow còn lượt → tự tạo lại các ảnh đang chờ.")
        asyncio.get_event_loop().create_task(run(cid, uid))
        n += 1
    for pid in singles:  # single-photo "Tạo lại" (after a reject) that hit the quota
        with get_session() as s:
            p = s.get(KanbanPhoto, pid)
            if p is None or p.status != "failed":
                continue
            rej = dict(p.reject or {})
            rej.pop("error", None)
            p.reject, p.status, p.request_id = rej, "regenerating", None
            s.add(p)
            s.commit()
        asyncio.get_event_loop().create_task(kb.regenerate_photo(pid, None))
        n += 1
    return n


# 15/12 Owner: "Lỗi tạo lại" caused by a generation hiccup (BOQ_NO_MEDIA_URL, captcha,
# dead Flow tab, timeout) must retry by itself once the cause clears, not sit still.
RETRY_MARKERS = ("NO_MEDIA_URL", "CAPTCHA", "TIMEOUT", "QUÁ THỜI GIAN", "EXTENSION_DISCONNECTED",
                 "MẤT KẾT NỐI", "REF_SYNC", "NO_FLOW_TAB", "APP_NOT_READY", "NO_MEDIA_ID",
                 " 502", " 503", "FETCH_", "RPC_13", "RPC_14", "DISPATCH_FAILED", "STAR_LEFT")
RETRY_MAX = 3
RETRY_BACKOFF_S = (600, 1200, 2400)


def retry_tick() -> int:
    """Re-queue ONE transiently-failed photo per tick (so same-account jobs stay spaced).
    Up to RETRY_MAX automatic tries per photo with growing back-off; a photo that keeps
    failing stays "failed" in "Đang tạo ảnh" for a human."""
    from flowboard.services.flow_client import account_pool

    if not account_pool.connected_clients():
        return 0
    now_ts = time.time()
    pick: Optional[int] = None
    with get_session() as s:
        rows = s.exec(select(KanbanPhoto).where(KanbanPhoto.status == "failed")).all()
        rows.sort(key=lambda p: ((p.reject or {}).get("auto_retry") or {}).get("at", 0))
        for p in rows:
            if p.is_reference or not p.media_id:
                continue
            rej = dict(p.reject or {})
            err = str(rej.get("error") or "")
            if kb.is_quota_text(err) or not any(m in err.upper() for m in RETRY_MARKERS):
                continue
            ar = dict(rej.get("auto_retry") or {})
            n = int(ar.get("n") or 0)
            if n >= RETRY_MAX or now_ts - float(ar.get("at") or 0) < RETRY_BACKOFF_S[min(n, len(RETRY_BACKOFF_S) - 1)]:
                continue
            ar.update(n=n + 1, at=now_ts)
            rej["auto_retry"] = ar
            rej.pop("error", None)
            p.reject, p.status, p.request_id = rej, "regenerating", None
            s.add(p)
            pick = p.id
            break
        s.commit()
    if pick is None:
        return 0
    asyncio.get_event_loop().create_task(kb.regenerate_photo(pick, None))
    return 1


async def quota_watch() -> None:
    while True:
        await asyncio.sleep(QUOTA_TICK_S)
        try:
            n = quota_tick()
            if n:
                logger.info("kanban quota watch: re-queued %d card(s)/photo(s)", n)
            if retry_tick():
                logger.info("kanban retry watch: auto-retried 1 failed photo")
            if await kb.clean_tick():
                logger.info("kanban clean watch: cleaned a photo the regenerate task missed")
        except Exception:  # noqa: BLE001
            logger.exception("kanban quota watch failed")


def board_for_collection(board_id: int, key: str, name: str) -> int:
    """Owner 09/12: a popup card goes to its collection's board (one board per collection).

    Match a visible board by name (key or collection name) or by the real (non-test) cards already
    on it; keep the current board when it matches; else create "KEY · Name" with the default lists."""
    key, name = (key or "").strip().upper(), (name or "").strip()
    if not key:
        return board_id
    boards = kb.visible_boards()  # Owner 09/12: one shared board per collection for everyone
    def named(b) -> bool:
        n = (b.name or "").lower()
        return key.lower() in re.split(r"[^a-z0-9]+", n) or (len(name) >= 4 and name.lower() in n)
    with get_session() as s:
        cards = s.exec(select(KanbanCard)).all()
    score: dict[int, int] = {}
    for c in cards:
        p = code_parts(c.code or "")
        if p and p[0] != TEST_PREFIX and p[1] == key:
            score[c.board_id] = score.get(c.board_id, 0) + 1
    cur = next((b for b in boards if b.id == board_id), None)
    if cur is not None and (named(cur) or score.get(cur.id)):
        return board_id
    hit = [b for b in boards if named(b)] or sorted((b for b in boards if score.get(b.id)), key=lambda b: -score[b.id])
    if hit:
        return hit[0].id
    with get_session() as s:
        b = KanbanBoard(name=f"{key} · {name or key}", owner_user_id=users.current_user_id.get())
        s.add(b)
        s.commit()
        s.refresh(b)
        for i, (ln, auto) in enumerate(kb.DEFAULT_LISTS):
            s.add(KanbanList(board_id=b.id, name=ln, pos=float(i + 1), auto_status=auto))
        s.commit()
        return b.id


def create_card(*, board_id: int, list_id: Optional[int], code: str, name: str, collection_key: str,
                collection_name: str, shape: str, white_media: str, ai_guessed: Optional[list] = None,
                kind: str = "") -> int:
    """Card + photo rows (white = approved reference, 5 shots 'regenerating'); job not started yet.

    ``kind="toe"`` (Owner 18/12 chế độ C): toenail card = only the white toenail photo, no hand / box / thumbnail
    shots (those are for fingernails); see finish_toe_card."""
    if kind == "toe":
        return _create_toe_card(board_id=board_id, list_id=list_id, code=code, name=name,
                                collection_key=collection_key, collection_name=collection_name,
                                white_media=white_media, ai_guessed=ai_guessed)
    uid = users.current_user_id.get()
    labels = [{"text": collection_name, "color": ""}] if collection_name else []
    desc = (f"Tạo từ popup Thẻ mới: ảnh nền trắng → 3 tay (nhẫn bạc, nhẫn vàng, cận) → tay da đen → hộp, "
            f"bộ ref chính thức, Nano Banana 3 (1:1, 2k, suy nghĩ medium; không tự lùi model), xoá ✦/nhãn AI. Dáng {shape}.")
    if ai_guessed:
        desc += " AI tự đoán: " + ", ".join(ai_guessed) + " (xem ảnh nền trắng, Owner chưa sửa)."
    if shape != "almond":
        desc += (" Lưu ý: chưa có bộ ref dáng riêng đã duyệt (QUY-TRINH nhánh B) — AI đổi dáng trên ref almond, "
                 "soi kỹ dáng móng.")
    with get_session() as s:
        if list_id is None:
            l = s.exec(select(KanbanList).where(KanbanList.board_id == board_id, KanbanList.auto_status == "running")).first() \
                or s.exec(select(KanbanList).where(KanbanList.board_id == board_id).order_by(KanbanList.pos)).first()
            list_id = l.id
        c = KanbanCard(board_id=board_id, list_id=list_id, pos=kb._end_pos(s, list_id), code=code, title=name,
                       created_by_user_id=uid,
                       description=desc, labels=labels, created_by=kb.actor_name(),
                       checklist=[{"text": "Tạo đủ 5 ảnh SP", "done": False}, {"text": "Owner duyệt bộ ảnh", "done": False},
                                  {"text": "Up Shopify", "done": False}])
        s.add(c)
        s.commit()
        s.refresh(c)
        ids: dict[str, int] = {}
        w = KanbanPhoto(card_id=c.id, created_by_user_id=uid, pos=1.0, label=WHITE_LABEL, media_id=white_media, status="approved",
                        is_reference=True, history=[{"media_id": white_media, "at": kb.iso(kb.now()), "note": "Ảnh gốc"}])
        s.add(w)
        s.flush()
        ids["white"] = w.id
        for i, (key, _ref, _row, label, _suf, _a) in enumerate(SHOTS, 2):
            p = KanbanPhoto(card_id=c.id, created_by_user_id=uid, pos=float(i), label=label, status="regenerating")
            s.add(p)
            s.flush()
            ids[key] = p.id
        c.photoset = {"status": "queued", "step": "Đang xếp hàng", "name": name, "shape": shape,
                      "collection_key": collection_key, "collection_name": collection_name,
                      "photos": ids, "user_id": uid, "started_at": kb.iso(kb.now()),
                      "source_media": white_media, "ai_guessed": list(ai_guessed or []),
                      "thumb": {"status": "pending", "step": "Chờ máy chính tách nền Canva", "at": kb.iso(kb.now())}}
        s.add(c)
        s.commit()
        return c.id


TOE_LABEL = "Móng chân"
TOE_WHITE_LABEL = "1 Nền trắng móng chân"
TOE_NOTE = "Bộ ảnh chân (3 ảnh từ mockup chân) tự tạo sau ảnh nền trắng."


def _create_toe_card(*, board_id: int, list_id: Optional[int], code: str, name: str, collection_key: str,
                     collection_name: str, white_media: str, ai_guessed: Optional[list] = None) -> int:
    """Toenail card: label "Móng chân", dáng square, ONE reference photo (the chosen toenail tray), straight to
    "Chờ duyệt" - never the hand / dark-skin / box / 10-nail thumbnail pipeline (wrong for toenails)."""
    uid = users.current_user_id.get()
    labels = ([{"text": collection_name, "color": ""}] if collection_name else []) + [{"text": TOE_LABEL, "color": ""}]
    desc = f"Móng chân matching (chế độ C): ảnh nền trắng móng chân → Chờ duyệt. Dáng square. {TOE_NOTE}"
    if ai_guessed:
        desc += " AI tự đoán: " + ", ".join(ai_guessed) + " (xem ảnh nền trắng, Owner chưa sửa)."
    with get_session() as s:
        lst = s.exec(select(KanbanList).where(KanbanList.board_id == board_id, KanbanList.auto_status == "done")).first()
        if list_id is None:
            l = lst or s.exec(select(KanbanList).where(KanbanList.board_id == board_id).order_by(KanbanList.pos)).first()
            list_id = l.id
        c = KanbanCard(board_id=board_id, list_id=list_id, pos=kb._end_pos(s, list_id), code=code, title=name,
                       created_by_user_id=uid, description=desc, labels=labels, created_by=kb.actor_name(),
                       auto_key="done",
                       checklist=[{"text": "Owner duyệt ảnh nền trắng móng chân", "done": False},
                                  {"text": "Bộ ảnh chân (3 ảnh)", "done": False}, {"text": "Up Shopify", "done": False}])
        s.add(c)
        s.commit()
        s.refresh(c)
        w = KanbanPhoto(card_id=c.id, created_by_user_id=uid, pos=1.0, label=TOE_WHITE_LABEL, media_id=white_media,
                        status="approved", is_reference=True,
                        history=[{"media_id": white_media, "at": kb.iso(kb.now()), "note": "Ảnh nền trắng móng chân (chế độ C)"}])
        s.add(w)
        s.flush()
        c.photoset = {"status": "done", "kind": "toe", "step": "Chờ duyệt · " + TOE_NOTE, "name": name, "shape": "square",
                      "collection_key": collection_key, "collection_name": collection_name,
                      "photos": {"white": w.id}, "user_id": uid, "started_at": kb.iso(kb.now()),
                      "finished_at": kb.iso(kb.now()), "source_media": white_media,
                      "ai_guessed": list(ai_guessed or [])}
        s.add(c)
        s.commit()
        return c.id


def finish_toe_card(card_id: int, hand_media: str) -> None:
    """Toe card: remember the original hand photo (meta.hand_media_id) and leave a note - NO pipeline is started."""
    _set_meta(card_id, hand_media_id=hand_media, toe_note=TOE_NOTE)
    _comment(card_id, f"Thẻ móng chân (chế độ C): nền trắng móng chân matching bộ tay gốc. {TOE_NOTE}")
    if os.environ.get("FLOWBOARD_TOE_PHOTOS_AUTO", "1") != "0":
        from flowboard.services import kanban_toe_photos as ktp

        ktp.start(card_id)  # background task, takes the parallel-cards semaphore _lock()


def retry_failed(card_id: int) -> int:
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        keys = (c.photoset or {}).get("photos") or {}
        n = 0
        for key, pid in keys.items():
            if key == "white":
                continue
            p = s.get(KanbanPhoto, pid)
            if p is not None and p.status == "failed":
                p.status = "regenerating"
                p.reject = {}
                p.request_id = None  # else sync_board pulls the OLD request's result back into the photo
                s.add(p)
                n += 1
        meta = dict(c.photoset or {})
        if (c.code or "").startswith(("PA_VLT27_", "QB_VLT_")):
            meta.update(status="queued", step="Chờ tạo lại · NB3 · mỗi lần một thẻ Valentine")
        else:
            meta.update(status="queued", step="Đang xếp hàng (chạy lại ảnh lỗi)")
        c.photoset = meta
        s.add(c)
        s.commit()
    return n


def zip_bytes(card_id: int) -> tuple[bytes, str]:
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        meta = dict(c.photoset or {})
        code = c.code or f"card{card_id}"
    folder = Path(meta.get("folder") or "")
    if not folder.is_dir():
        raise FileNotFoundError("chưa có thư mục bộ ảnh")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        for f in sorted(folder.iterdir()):
            if f.is_file():
                z.write(f, f"{code}/{f.name}")
    return buf.getvalue(), f"{code}.zip"


def summary(c: KanbanCard) -> Optional[dict]:
    m = c.photoset or {}
    if not m:
        return None
    return {k: m.get(k) for k in ("status", "step", "name", "shape", "collection_key", "collection_name",
                                  "folder", "files", "started_at", "finished_at", "error", "thumb",
                                  "ai_guessed", "models", "retry_at", "kind")}


# ── Lane a: Canva thumbnail (Owner 09/12/2026) ────────────────────────────
# Canva remove-background only works from the main machine (its OAuth token
# lives there), so the product-bot poller ``kanban_thumb.py`` pulls pending
# cards, runs canva -> cutout_guard -> split_nails -> compose/enhance_set ->
# qa_light, and posts the 1080 thumbnail back. It becomes photo 1 "Nền sạch";
# the original sample stays the reference of lane b (``source_media``).

def thumb_jobs() -> list[dict]:
    out = []
    with get_session() as s:
        for c in s.exec(select(KanbanCard)).all():
            m = c.photoset or {}
            t = m.get("thumb") or {}
            if t.get("status") in ("pending", "retry") and m.get("source_media"):
                out.append({"card_id": c.id, "code": c.code, "name": m.get("name") or c.title,
                            "source_media": m["source_media"], "status": t.get("status")})
    return out


def thumb_update(card_id: int, status: str, step: str = "", error: str = "", **extra: Any) -> dict:
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        meta = dict(c.photoset or {})
        t = dict(meta.get("thumb") or {})
        t.update(status=status, step=step[:300], error=(error or "")[:500] or None, at=kb.iso(kb.now()), **extra)
        meta["thumb"] = t
        c.photoset = meta
        c.updated_at = kb.now()
        s.add(c)
        s.commit()
        return t


def thumb_set(card_id: int, raw: bytes, info: dict) -> dict:
    """Canva thumbnail -> photo 1 'Nền sạch' (+ the set folder's 01-flat-lay.jpg)."""
    from flowboard.services import kanban_finish as fin

    mid = _save_local_media(raw, "image/jpeg")
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        meta = dict(c.photoset or {})
        pid = (meta.get("photos") or {}).get("white")
        p = s.get(KanbanPhoto, pid) if pid else None
        if p is None:
            raise ValueError("thẻ không có ảnh 1 Nền sạch")
        hist = list(p.history or [])
        hist.append({"media_id": mid, "at": kb.iso(kb.now()), "note": "Thumbnail Canva (tách nền, 2 hàng, chỉnh sáng)"})
        p.media_id = mid
        p.history = hist
        p.status = "approved"
        s.add(p)
        s.commit()
        code = c.code or f"CARD{card_id}"
    folder = Path(meta.get("folder") or (SETS_DIR / re.sub(r"[^A-Za-z0-9_-]", "_", code)))
    folder.mkdir(parents=True, exist_ok=True)
    olds = sorted(folder.glob("*01-flat-lay.jpg"))
    flat = olds[0] if olds else folder / (seo_base(code, meta.get("name") or code, meta.get("collection_name") or "",
                                                     meta.get("shape") or "almond") + "01-flat-lay.jpg")
    flat.write_bytes(fin.to_jpg(raw, 1080))
    t = thumb_update(card_id, "done", "Thumbnail Canva xong → ảnh 1", media_id=mid, file=flat.name,
                     qa=info.get("qa"), canva=info.get("canva"))
    _comment(card_id, "Ảnh 1 Nền sạch = thumbnail Canva (tách nền Canva, 10 móng 2 hàng đầu móng thẳng hàng, "
                      f"chỉnh sáng enhance_set, QA sáng {((info.get('qa') or {}).get('verdict')) or '?'}).")
    return t
