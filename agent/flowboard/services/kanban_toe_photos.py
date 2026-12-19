"""Kanban toe card · bộ ảnh chân (Owner 18/12/2026): 3 foot photos = mockup 05 + 2 random of 01..04.

For a toe card (photoset.kind == "toe") with its white toenail-tray photo: each mockup 01..05
(``assets/toe_refs/0X_*.png`` + ``.json`` with view / readout / orient / nail boxes) is EDITED by GPT Image
(ChatGPT plan via the Codex queue, like kanban_toe) so the foot wears the tray's designs: big toe = the big tray nail,
the other four toes = the four small tray nails. Same idea as the hand photoset (kanban_photoset.hand_prompt).

Per photo: edit -> ``kd._clean_star`` -> QA (vision: big_ok / small_ok / count_ok / scene_ok + code check: CIEDE2000 of
the big-toe nail vs the tray's big nail <= DE_MAX) -> fail: retry with a fix note (max 2), still failing: keep the
best attempt and comment "cần xem tay". Photos follow the white photo: the 2 random refs, then 05 last.

Card state: photoset.status stays "done" except "toe_running" while it works (never "queued"/"running"/"failed":
kanban_photoset.resume_all / retry_tick / kanban.sync_board would start the hand pipeline on a toe card).
"""
from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import random
import re
from pathlib import Path
from typing import Optional

from sqlmodel import select

from flowboard.config import STORAGE_DIR
from flowboard.db import get_session
from flowboard.db.models import KanbanCard, KanbanPhoto
from flowboard.services import kanban as kb
from flowboard.services import kanban_design as kd
from flowboard.services import kanban_photoset as ps
from flowboard.services import kanban_toe as kto
from flowboard.services import users

logger = logging.getLogger(__name__)

REFS_DIR = Path(__file__).resolve().parents[1] / "assets" / "toe_refs"
REFS_CACHE = STORAGE_DIR / "kanban_design" / "_toe_refs.json"
REF_KEYS = ("01", "02", "03", "04", "05")
ROTATE_REFS = ("01", "03", "05")  # toes point UP: each tray nail is turned 180 deg in place first
TWO_FEET = ("03",)
LABELS = {"01": "Chân từ trên", "02": "Chân cận trước", "03": "Hai bàn chân", "04": "Chân nghiêng",
          "05": "Infographic chân"}
ALWAYS = "05"  # Owner 18/12: 3 ảnh chân/thẻ = infographic 05 (luôn có, xếp cuối) + 2 mockup ngẫu nhiên trong 01..04
RANDOM_POOL = ("01", "02", "03", "04")
N_RANDOM = 2
MAX_RETRY = 2
DE_MAX = 12.0
STATUS_RUN = "toe_running"
MANUAL = "cần xem tay"


def chosen_refs(card_id: int) -> list[str]:
    """The card's 3 refs: 2 random of 01..04 (random.sample, stored in meta.toe_pick so re-runs reuse them), then 05."""
    with get_session() as s:
        pick = list(((s.get(KanbanCard, card_id).photoset or {}).get("toe_pick")) or [])
    if len(pick) != N_RANDOM or any(r not in RANDOM_POOL for r in pick):
        pick = sorted(random.sample(RANDOM_POOL, N_RANDOM))
        ps._set_meta(card_id, toe_pick=pick)
    return pick + [ALWAYS]


def photo_pos(ref: str) -> float:
    """Card order: white (1.0), the random refs by number, 05 last."""
    return 9.0 if ref == ALWAYS else 1.0 + int(ref)


def photo_key(ref: str) -> str:
    return f"toe_{ref}"


def needs_rotation(ref: str) -> bool:
    return ref in ROTATE_REFS


# ── refs (mockups + json) ─────────────────────────────────────────────────

def load_ref(ref: str) -> dict:
    """The ref's json (+ ``png_path``)."""
    js = sorted(REFS_DIR.glob(f"{ref}_*.json"))
    if not js:
        raise FileNotFoundError(f"thiếu mockup chân {ref} trong {REFS_DIR}")
    d = json.loads(js[0].read_text(encoding="utf-8"))
    d["ref"] = ref
    d["png_path"] = js[0].with_suffix(".png")
    return d


def ref_media(ref: str) -> str:
    """Local media id of the foot mockup (saved once, re-saved when the cache file is gone)."""
    from flowboard.services import media as media_service

    try:
        cache = json.loads(REFS_CACHE.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        cache = {}
    mid = cache.get(ref)
    if mid and media_service.cached_path(mid) is not None:
        return mid
    mid = ps._save_local_media(load_ref(ref)["png_path"].read_bytes(), "image/png")
    cache[ref] = mid
    REFS_CACHE.parent.mkdir(parents=True, exist_ok=True)
    REFS_CACHE.write_text(json.dumps(cache), encoding="utf-8")
    return mid


# ── prompt ────────────────────────────────────────────────────────────────

def renumber(text: str) -> str:
    """The ref json texts say 'Image 1' = tray, 'Image 2' = mockup; the Codex worker attaches the EDIT source first,
    so here photo 1 = foot photo, photo 2 = toe tray."""
    return re.sub(r"Image ([12])", lambda m: "photo 2" if m.group(1) == "1" else "photo 1", text or "")


def orient_text(d: dict, rotated: bool) -> str:
    o = renumber(d.get("orient") or "")
    if not rotated:
        return o
    return ("In photo 2 every nail is drawn with its free edge (tip) at the TOP and its cuticle at the BOTTOM, exactly "
            "like the toes in photo 1 which point up. Copy each nail exactly as it looks in photo 2: the top of the "
            "nail in photo 2 = the tip end of the toenail, the bottom of the nail in photo 2 = where the nail meets "
            "the skin. Do not rotate, flip or mirror any design.")


_COMMON = (
    "BIG TOE: copy the big nail of photo 2 exactly - same base colour, same hand-drawn motif in the same place and "
    "size, same finish.\n"
    "SMALL TOES: copy each small nail exactly (solid colour, cat-eye shimmer or french tip as in photo 2). Do not add "
    "charms, pearls, rhinestones, dots or motifs that are not in photo 2.\n"
    "Do not redesign, simplify, mirror or swap designs between toes. Keep every nail's colour as saturated as in "
    "photo 2.\n"
    "Keep the foot, toes, pose, skin, toe rings, fabric, background, framing and lighting of photo 1 unchanged; keep "
    "the short square shape and the length of photo 1's toenails.\n"
    "Photorealism: real glossy gel top coat, nails sit flush on the nail bed with a clean cuticle line, natural skin "
    "texture and toe creases.\n"
)


def toe_photo_prompt(name: str, d: dict, ref: str, rotated: Optional[bool] = None, fix: str = "",
                     direction: str = "") -> str:
    """Prompt of PROMPTS.md (P-TOE / P-TOE-2), numbered for the Codex worker: photo 1 = foot photo (edit source),
    photo 2 = toenail tray. ``rotated`` = the tray sent with it was turned 180 degrees (toes point up)."""
    rotated = needs_rotation(ref) if rotated is None else rotated
    two = ref in TWO_FEET or len(d.get("feet") or []) > 1
    head = f"Photo 1 (the image to EDIT) is the foot photo: {renumber(d.get('view') or '')}. "
    if two:
        head += (f'Photo 2 shows the target press-on toenails "{name}" on a white background: two identical rows, each '
                 "with one big toenail and four small toenails.\n"
                 "Only change the toenails of BOTH feet in photo 1: on each foot, big toe = the big nail of photo 2; "
                 "second, third, fourth and little toe = the four small nails of photo 2 in order from big to small.\n")
    else:
        head += (f'Photo 2 shows the target press-on toenails "{name}" on a white background: two identical rows, each '
                 "with one big toenail and four small toenails.\n"
                 "Only change the toenails in photo 1 so they wear ONE row of photo 2 (the rows are identical): big "
                 "toe = the big nail of photo 2; second, third, fourth and little toe = the four small nails of "
                 "photo 2 in order from big to small.\n")
    keep = renumber(d.get("keep_text") or "")
    jewel = (d.get("jewelry") or "").lower()
    tail = ""
    if two and "ring" in jewel:
        tail += "Keep both gold toe rings exactly as they are.\n"
    if keep:
        tail += keep + "\n"
    out = (head + renumber(d.get("readout") or "") + "\n" + orient_text(d, rotated) + "\n" + (direction + "\n" if direction else "") + _COMMON + tail
           + "No added text, no watermark, no sparkle icon.")
    if fix:
        out += "\nIMPORTANT - a previous attempt had these problems, fix them: " + fix
    return out


# ── boxes + colour (code) ─────────────────────────────────────────────────

def scale_bbox(bbox: list, src_size: int, out_wh: tuple[int, int]) -> tuple[int, int, int, int]:
    """[x, y, w, h] in ref-json pixels (size ``src_size``) -> pixels of an output image (w, h), clamped inside."""
    ow, oh = out_wh
    sx, sy = ow / float(src_size), oh / float(src_size)
    x, y, w, h = (float(v) for v in bbox[:4])
    x0, y0 = max(0, min(ow - 1, round(x * sx))), max(0, min(oh - 1, round(y * sy)))
    x1, y1 = max(x0 + 1, min(ow, round((x + w) * sx))), max(y0 + 1, min(oh, round((y + h) * sy)))
    return x0, y0, x1 - x0, y1 - y0


def box_colour(png: bytes, bbox: tuple[int, int, int, int], keep: float = 0.5) -> tuple[int, int, int]:
    """Median RGB of the centre ``keep`` fraction of a box (skips the nail rim / skin)."""
    import numpy as np
    from PIL import Image

    a = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"))
    x, y, w, h = bbox
    mx, my = int(w * (1 - keep) / 2), int(h * (1 - keep) / 2)
    patch = a[y + my:y + h - my or None, x + mx:x + w - mx or None].reshape(-1, 3)
    if not len(patch):
        patch = a[y:y + h, x:x + w].reshape(-1, 3)
    return tuple(int(v) for v in np.median(patch, axis=0))


def big_nail_checks(out_png: bytes, d: dict, white_png: bytes) -> list[dict]:
    """[{foot, row, de, rgb, tray_rgb}] - ΔE00 of each foot's big-toe nail (box of the ref json, scaled to the output)
    vs the big nail of the matching tray row."""
    from PIL import Image

    trays = dict(kto.toe_nail_colours(white_png))
    ow, oh = Image.open(io.BytesIO(out_png)).size
    res = []
    for foot in d.get("feet") or []:
        big = next((n for n in foot.get("nails") or [] if n.get("toe") == "big" and not n.get("occluded")), None)
        if big is None or not big.get("bbox"):
            continue
        row = 2 if foot.get("tray_row") == "bottom" else 1
        tray = trays.get(f"row{row} big") or trays.get("row1 big")
        rgb = box_colour(out_png, scale_bbox(big["bbox"], int(d.get("size") or ow), (ow, oh)))
        res.append({"foot": foot.get("foot", ""), "row": row, "rgb": rgb, "tray_rgb": tray,
                    "de": float(kto.delta_e00(rgb, tray))})
    return res


def de_issues(checks: list[dict]) -> list[str]:
    return [f"the big toenail colour #{c['rgb'][0]:02X}{c['rgb'][1]:02X}{c['rgb'][2]:02X} is off by dE {c['de']:.0f} "
            f"from the big nail of photo 2; repaint it with exactly #{c['tray_rgb'][0]:02X}{c['tray_rgb'][1]:02X}"
            f"{c['tray_rgb'][2]:02X}" for c in checks if c["de"] > DE_MAX][:3]


# ── tray nail blobs (numpy only) + per-nail rotation + orientation QA ─────

BLOB_DIFF = 40  # sum-abs RGB difference to the background colour
ORIENT_MARGIN = 0.12
ORIENT_MSG = ("big toe design is upside down: the free-edge part of the big nail in photo 2 must be at the toe tip")


def _runs(flags, gap: int = 6) -> list[tuple[int, int]]:
    """[start, end) runs of True in a 1-D bool array; runs closer than ``gap`` are merged."""
    runs: list[list[int]] = []
    for i in [int(v) for v in flags.nonzero()[0]]:
        if runs and i - runs[-1][1] <= gap:
            runs[-1][1] = i + 1
        else:
            runs.append([i, i + 1])
    return [(a, b) for a, b in runs]


def tray_blobs(im, rows: int = 2) -> list[list[tuple[int, int, int, int]]]:
    """Nail bboxes (x0, y0, x1, y1) of a white tray photo: ``rows`` rows (top to bottom), nails left to right.
    Background = median colour of the 4 corners; the bottom 10% (watermark) is ignored."""
    import numpy as np

    a = np.asarray(im.convert("RGB")).astype(int)
    h, w = a.shape[:2]
    c = max(2, min(h, w) // 100)
    bg = np.median(np.concatenate([a[:c, :c].reshape(-1, 3), a[:c, -c:].reshape(-1, 3),
                                   a[-c:, :c].reshape(-1, 3), a[-c:, -c:].reshape(-1, 3)]), axis=0)
    mask = np.abs(a - bg).sum(axis=2) > BLOB_DIFF
    mask[int(h * 0.9):] = False
    ry = [(y0, y1) for y0, y1 in _runs(mask.sum(axis=1) >= 2) if mask[y0:y1].sum() > 50]
    ry = sorted(sorted(ry, key=lambda r: -int(mask[r[0]:r[1]].sum()))[:rows])
    out = []
    for y0, y1 in ry:
        band = mask[y0:y1]
        # nails sit only a few px apart and soft shadows bridge the gap: a column counts as nail only when it is
        # covered over >= 25% of the row height, and runs are not merged across gaps
        cov = band.sum(axis=0) >= max(2, int((y1 - y0) * 0.25))
        cols = [(x0, x1) for x0, x1 in _runs(cov, gap=1) if band[:, x0:x1].sum() > 50 and x1 - x0 >= 6]
        row = []
        for x0, x1 in cols:
            ys = band[:, x0:x1].any(axis=1).nonzero()[0]
            row.append((x0, y0 + int(ys[0]), x1, y0 + int(ys[-1]) + 1))
        out.append(row)
    return out


def rotate_nails_in_place(im, pad: int = 4):
    """Image upright, but every nail blob turned 180 deg in place; watermark strip (bottom 10%) erased."""
    import numpy as np
    from PIL import Image

    im = im.convert("RGB")
    w, h = im.size
    a = np.asarray(im)
    c = max(2, min(h, w) // 100)
    bg = tuple(int(v) for v in np.median(np.concatenate([a[:c, :c].reshape(-1, 3), a[:c, -c:].reshape(-1, 3),
                                                       a[-c:, :c].reshape(-1, 3), a[-c:, -c:].reshape(-1, 3)]), axis=0))
    out = im.copy()
    for row in tray_blobs(im):
        for x0, y0, x1, y1 in row:
            box = (max(0, x0 - pad), max(0, y0 - pad), min(w, x1 + pad), min(h, y1 + pad))
            crop = im.crop(box).rotate(180)
            out.paste(Image.new("RGB", (box[2] - box[0], box[3] - box[1]), bg), box[:2])
            out.paste(crop, box[:2])
    out.paste(Image.new("RGB", (w, h - int(h * 0.9)), bg), (0, int(h * 0.9)))
    return out


def _unit48(im):
    import numpy as np
    from PIL import Image

    v = np.asarray(im.convert("RGB").resize((48, 48), Image.BILINEAR)).astype(float).ravel()
    v -= v.mean()
    n = np.linalg.norm(v)
    return v / n if n > 1e-9 else v


def orientation_scores(out_png: bytes, d: dict, white_png: bytes) -> list[dict]:
    """[{foot, s0, s180}] per foot: similarity of the generated big toenail (rotated to tray frame, tip down) to the
    tray's big nail, as is (s0) and turned 180 (s180)."""
    from PIL import Image

    out = Image.open(io.BytesIO(out_png)).convert("RGB")
    white = Image.open(io.BytesIO(white_png)).convert("RGB")
    blobs = tray_blobs(white)
    ow, oh = out.size
    res = []
    for foot in d.get("feet") or []:
        big = next((n for n in foot.get("nails") or [] if n.get("toe") == "big" and not n.get("occluded")), None)
        if big is None or not big.get("bbox") or big.get("axis_deg") is None:
            continue
        ri = 1 if foot.get("tray_row") == "bottom" else 0
        if ri >= len(blobs) or not blobs[ri]:
            continue
        x, y, w, h = scale_bbox(big["bbox"], int(d.get("size") or ow), (ow, oh))
        px, py = round(w * 0.12), round(h * 0.12)
        crop = out.crop((max(0, x - px), max(0, y - py), min(ow, x + w + px), min(oh, y + h + py)))
        crop = crop.rotate(float(big["axis_deg"]) - 90, expand=True, fillcolor=(255, 255, 255))
        ref = _unit48(white.crop(blobs[ri][0]))
        s0 = float(_unit48(crop) @ ref)
        s180 = float(_unit48(crop.rotate(180)) @ ref)
        res.append({"foot": foot.get("foot", ""), "s0": round(s0, 2), "s180": round(s180, 2)})
    return res


ORDER_DE = 15.0


def small_order_issues(out_png: bytes, d: dict, white_png: bytes) -> list[str]:
    """Each small toe (second..little) must match ITS OWN tray small nail (top-row blobs 2..5): when another tray nail
    matches better AND the own one is off by dE00 > ORDER_DE -> issue."""
    from PIL import Image

    out = Image.open(io.BytesIO(out_png)).convert("RGB")
    white = Image.open(io.BytesIO(white_png)).convert("RGB")
    blobs = tray_blobs(white)
    wpng = white_png
    ow, oh = out.size
    issues: list[str] = []
    for foot in d.get("feet") or []:
        ri = 1 if foot.get("tray_row") == "bottom" else 0
        if ri >= len(blobs) or len(blobs[ri]) < 5:
            continue
        tray = []
        for x0, y0, x1, y1 in blobs[ri][1:5]:
            tray.append(box_colour(wpng, (x0, y0, x1 - x0, y1 - y0)))
        smalls = [n for n in foot.get("nails") or [] if n.get("toe") != "big"][:4]
        for k, n in enumerate(smalls):
            if n.get("occluded") or not n.get("bbox"):
                continue
            rgb = box_colour(_to_png(out), scale_bbox(n["bbox"], int(d.get("size") or ow), (ow, oh)))
            des = [float(kto.delta_e00(rgb, t)) for t in tray]
            if des.index(min(des)) != k and des[k] > ORDER_DE:
                t = tray[k]
                issues.append(f"small toenails in wrong order: toe {k + 1} should be #{t[0]:02X}{t[1]:02X}{t[2]:02X}")
    return issues[:3]


def _to_png(im) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


NAIL_PALETTE = {
    "milky white": (245, 242, 235), "cream": (240, 226, 200), "nude beige": (214, 178, 150), "blush pink": (240, 195, 200),
    "baby pink": (248, 210, 225), "hot pink": (230, 60, 140), "red": (200, 20, 40), "cherry red": (150, 10, 30),
    "burgundy": (110, 20, 40), "wine": (90, 25, 55), "brown": (120, 75, 50), "chocolate": (70, 40, 30),
    "lilac": (200, 175, 220), "lavender": (180, 160, 215), "purple": (110, 50, 150), "navy": (25, 35, 90),
    "cobalt blue": (30, 70, 190), "sky blue": (140, 190, 235), "mint": (170, 225, 200), "sage": (150, 170, 130),
    "emerald": (20, 130, 80), "dark green": (25, 70, 45), "gold": (200, 160, 60), "silver": (190, 192, 198),
    "grey": (140, 140, 145), "charcoal": (60, 62, 68), "black": (15, 15, 18), "peach": (250, 190, 150),
    "coral": (245, 110, 100), "orange": (240, 130, 30), "yellow": (245, 220, 80),
    "dusty rose": (190, 120, 130), "raspberry": (170, 40, 80), "berry": (130, 30, 70), "maroon": (100, 20, 30),
}
DIRECTION_DE = 12.0


def colour_name(rgb) -> str:
    return min(NAIL_PALETTE, key=lambda n: float(kto.delta_e00(tuple(rgb), NAIL_PALETTE[n])))


def big_nail_direction(white_png: bytes, row: int = 0) -> Optional[str]:
    """Prompt line naming the colours at the cuticle end (top 30%) and free edge (bottom 30%) of the tray's big nail
    (top row, leftmost blob; tray: cuticle top, free edge bottom). None when both ends look alike."""
    import numpy as np
    from PIL import Image

    im = Image.open(io.BytesIO(white_png)).convert("RGB")
    blobs = tray_blobs(im)
    if row >= len(blobs) or not blobs[row]:
        return None
    x0, y0, x1, y1 = blobs[row][0]
    a = np.asarray(im)[y0:y1, x0:x1]
    h, w = a.shape[:2]
    mx = int(w * 0.1)
    inner = a[:, mx:w - mx or None]
    def _dominant(px):
        # median of the more saturated half: drops white dots / highlights / pale fades on a coloured band
        px = px.reshape(-1, 3).astype(int)
        ch = px.max(1) - px.min(1)
        keep = px[ch >= np.median(ch)]
        return np.median(keep if len(keep) else px, axis=0)

    cut = _dominant(inner[:max(1, int(h * 0.3))])
    tip = _dominant(inner[h - max(1, int(h * 0.3)):])
    if float(kto.delta_e00(tuple(int(v) for v in cut), tuple(int(v) for v in tip))) <= DIRECTION_DE:
        return None
    cn, tn = colour_name(cut), colour_name(tip)
    if cn == tn:
        return None
    return (f"BIG TOE DIRECTION: on the big toenail the end touching the skin/cuticle (nearest the foot) is {cn}; "
            f"the free edge at the very tip of the toe is {tn}. Never swap them.")


def small_toe_line(white_png: bytes, row: int = 0) -> Optional[str]:
    """Prompt line naming the colour of each small tray nail (top row, blobs 2..5) in toe order, so GPT does not
    count the small toes from the wrong side. None when the 4 small nails are all alike."""
    import numpy as np
    from PIL import Image

    im = Image.open(io.BytesIO(white_png)).convert("RGB")
    blobs = tray_blobs(im)
    if row >= len(blobs) or len(blobs[row]) < 5:
        return None
    a = np.asarray(im)
    names = []
    for x0, y0, x1, y1 in blobs[row][1:5]:
        w, h = x1 - x0, y1 - y0
        px = a[y0 + h // 4:y1 - h // 4, x0 + w // 4:x1 - w // 4].reshape(-1, 3)
        names.append(colour_name(np.median(px, axis=0)))
    if len(set(names)) < 2:
        return None
    toes = ("second toe (next to the big toe)", "third toe", "fourth toe", "little toe (smallest, outermost)")
    return "SMALL TOES, counted outward from the big toe: " + "; ".join(f"{t} = {n}" for t, n in zip(toes, names)) + (
        ". (Colour names are approximate and only fix the ORDER: take the exact shade and finish of each nail from "
        "photo 2, small nails left to right = second to little toe.)")


# ── QA ────────────────────────────────────────────────────────────────────

_QA = (
    "You are the strict QA of a press-on nail shop. Photo 1 is a generated foot photo. Photo 2 is the foot mockup it "
    "was edited from (scene to keep). Photo 3 is the toenail tray with the designs to copy: two identical rows, each = "
    "1 big toenail + 4 small toenails (cuticle end at the top, free edge at the bottom).\n"
    "big_ok: the BIG toe of every foot in photo 1 wears the big nail of photo 3: same base colour and finish, same "
    "motif, and the motif sits at the right end (what is at the free edge of the tray nail is at the TIP end of the toe, "
    "what is at the cuticle end is next to the skin).\n"
    "small_ok: the other 4 toes wear ONLY the small tray nails (solid colour / cat-eye shimmer / french tip) in the "
    "right colours - false if any has a pearl, dome, rhinestone, charm, dot or drawn motif that photo 3 does not have.\n"
    "count_ok: the same number of toenails as photo 2 ({count}), each on its own toe, none added, missing or deformed.\n"
    "scene_ok: skin, background, toe rings, fabric, pose and framing match photo 2; no AI star / watermark / stray "
    "text{keep}.\n"
    "Reply JSON only: {{\"big_ok\": bool, \"small_ok\": bool, \"count_ok\": bool, \"scene_ok\": bool, "
    "\"issues\": [\"<short English fix instruction>\", ...]}}"
)
_OKS = ("big_ok", "small_ok", "count_ok", "scene_ok")


def parse_qa(text: str) -> dict:
    m = re.search(r"\{.*\}", text or "", re.S)
    d = json.loads(m.group(0)) if m else {}
    oks = {k: bool(d.get(k, True)) for k in _OKS}
    issues = [str(x)[:200] for x in (d.get("issues") or []) if str(x).strip()][:6]
    return {"pass": all(oks.values()), **oks, "issues": issues}


async def qa_check(out_mid: str, ref: str, d: dict, white_png: bytes, tray_path: Path) -> dict:
    """Vision flags + code ΔE. Never raises: a QA that cannot run is 'skipped' (counts as pass)."""
    from flowboard.services import llm_queue
    from flowboard.services.llm.registry import run_llm

    qa: dict = {"pass": True, "issues": []}
    p = await ps._media_path(out_mid)
    if p is None:
        return {"pass": True, "skipped": "no image", "issues": []}
    n = sum(len(f.get("nails") or []) for f in d.get("feet") or [])
    keep = "; the text callouts of photo 2 are unchanged" if d.get("keep_text") else ""
    try:
        text = await run_llm("vision", "Check photo 1 against photos 2 and 3.", system_prompt=_QA.format(count=n, keep=keep),
                             attachments=[str(p.resolve()), str(load_ref(ref)["png_path"].resolve()), str(tray_path.resolve())],
                             timeout=180.0)
        qa = parse_qa(text)
        qa["source"] = llm_queue.SOURCE.get()
    except Exception as exc:  # noqa: BLE001
        logger.warning("toe photos QA failed: %s", exc)
        qa["skipped"] = str(exc)[:120]
    try:
        checks = await asyncio.to_thread(big_nail_checks, p.read_bytes(), d, white_png)
        qa["de"] = [round(c["de"], 1) for c in checks]
        bad = de_issues(checks)
        qa["de_ok"] = not bad
        if bad:
            qa["pass"] = False
            qa["issues"] = (bad + qa["issues"])[:8]
    except Exception as exc:  # noqa: BLE001
        logger.warning("toe photos dE failed: %s", exc)
        qa["de_ok"] = True
    try:
        sc = await asyncio.to_thread(orientation_scores, p.read_bytes(), d, white_png)
        qa["orient"] = sc
        qa["orient_ok"] = not any(c["s180"] - c["s0"] > ORIENT_MARGIN for c in sc)
        if not qa["orient_ok"]:
            qa["pass"] = False
            qa["issues"] = ([ORIENT_MSG] + qa["issues"])[:8]
    except Exception as exc:  # noqa: BLE001
        logger.warning("toe photos orientation QA failed: %s", exc)
        qa["orient_ok"] = True
    try:
        oi = await asyncio.to_thread(small_order_issues, p.read_bytes(), d, white_png)
        qa["order_ok"] = not oi
        if oi:
            qa["pass"] = False
            qa["issues"] = (qa["issues"] + oi)[:8]
    except Exception as exc:  # noqa: BLE001
        logger.warning("toe photos order QA failed: %s", exc)
        qa["order_ok"] = True
    return qa


def n_bad(qa: dict) -> int:
    return sum(1 for k in _OKS if qa.get(k) is False) + (0 if qa.get("de_ok", True) else 1) + (0 if qa.get("orient_ok", True) else 1) + (0 if qa.get("order_ok", True) else 1)


def qa_note(qa: dict) -> str:
    if qa.get("skipped") and "de" not in qa:
        return "chưa tự chấm được"
    names = (("big_ok", "móng ngón cái"), ("small_ok", "4 móng nhỏ"), ("count_ok", "số móng"), ("scene_ok", "cảnh"),
             ("de_ok", "lệch màu ΔE"), ("orient_ok", "móng ngón cái bị ngược"), ("order_ok", "thứ tự 4 móng nhỏ"))
    bad = [lbl for k, lbl in names if qa.get(k) is False]
    de = f" · ΔE {max(qa['de'])}" if qa.get("de") else ""
    de += f" · khay {qa['tray']}" if qa.get("tray") else ""
    why = " ".join(qa.get("issues") or [])[:120]
    why = f" · lý do AI: {why}" if why else ""
    if qa.get("soft"):
        return f"tự chấm đạt, {qa['soft']}{de}{why}"
    return ("tự chấm đạt" + de + why) if not bad else f"tự chấm lỗi: {', '.join(bad)}{de}{why}"


# ── job ───────────────────────────────────────────────────────────────────

def _backend() -> str:
    return (os.environ.get("FLOWBOARD_TOE_GPT_BACKEND") or "codex").strip().lower()


async def _rotated_tray(card_id: int, white_mid: str, white_path: Path) -> str:
    """Media of the tray upright with every nail turned 180 deg in place, watermark erased (cached per card)."""
    from PIL import Image

    with get_session() as s:
        cur = dict((s.get(KanbanCard, card_id).photoset or {}).get("toe_rot") or {})
    if cur.get("src") == white_mid and cur.get("v") == 2 and cur.get("mid") and await ps._media_path(cur["mid"]) is not None:
        return cur["mid"]
    im = rotate_nails_in_place(Image.open(white_path))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    mid = ps._save_local_media(buf.getvalue())
    ps._set_meta(card_id, toe_rot={"src": white_mid, "mid": mid, "v": 2})
    return mid


def gpt_model_label(used: str) -> str:
    """Card label of a GPT result: a raw model id ("gpt-image-2.6-sunburst") is NOT a label - it ran via Codex
    (or the API when FLOWBOARD_TOE_GPT_BACKEND=api); only the API fallback labels from the worker are kept."""
    if used and used.startswith(("API OpenAI", "GPT Image (")):
        return used
    return kd.CODEX_LABEL if _backend() == "codex" else kd.API_MAIN_LABEL


def soft_scene_only(qa: dict) -> bool:
    """Only scene_ok failed (vision false positives on the scene): big/small/count fine and dE ok."""
    return (not qa.get("pass") and qa.get("scene_ok") is False and qa.get("big_ok", True) and qa.get("small_ok", True)
            and qa.get("count_ok", True) and qa.get("de_ok", True) and qa.get("orient_ok", True) and qa.get("order_ok", True))


async def _edit(prompt: str, mock_mid: str, tray_mid: str) -> tuple[str, str]:
    params = {"prompt": prompt, "source_media_id": mock_mid, "ref_media_ids": [tray_mid],
              "aspect_ratio": "IMAGE_ASPECT_RATIO_SQUARE", "image_model": kd.GPT_MODEL, "quality": "high",
              "background": "opaque", "openai_backend": _backend(), "openai_sub_only": _backend() == "codex"}
    raw, used = await kd._request("edit_image", params, timeout_s=(6 * 3600 if _backend() == "codex" else 3600))
    return raw, gpt_model_label(used)


def _rank(qa: dict) -> tuple:
    """Lower = better: fewer failed checks, then the larger worst (s0 - s180) orientation margin."""
    sc = qa.get("orient") or []
    return (n_bad(qa), -min((c["s0"] - c["s180"] for c in sc), default=0.0))


async def make_photo(card_id: int, ref: str, name: str, white_mid: str, white_path: Path, tray_rot: Optional[str],
                     step, note: str = "") -> dict:
    """One foot photo with the QA / retry loop. -> {mid, raw, model, qa, tray, error}; mid None when no attempt produced
    one. Toes-up refs alternate the tray variant (rotated-in-place <-> original) after an orientation failure, with 1
    extra attempt when the last failure was orientation."""
    d = load_ref(ref)
    mock = ref_media(ref)
    can_flip = needs_rotation(ref) and tray_rot is not None
    rotated = can_flip
    white_png = white_path.read_bytes()
    try:
        direction = await asyncio.to_thread(big_nail_direction, white_png, 0)
    except Exception as exc:  # noqa: BLE001
        logger.warning("toe photos direction line failed: %s", exc)
        direction = None
    direction = direction or ""
    try:
        smalls = await asyncio.to_thread(small_toe_line, white_png, 0)
    except Exception as exc:  # noqa: BLE001
        logger.warning("toe photos small-toe line failed: %s", exc)
        smalls = None
    if smalls:
        direction = (direction + "\n" + smalls).strip()
    best, fix, last_err = None, note, ""
    budget, k, extra_used = MAX_RETRY + 1, 0, False
    while k < budget:
        tray = tray_rot if rotated else white_mid
        tray_path = (await ps._media_path(tray)) or white_path
        variant = "rotated" if rotated else "original"
        step(f" (tạo lại {k}/{MAX_RETRY})" if k else "")
        k += 1
        orient_fail = False
        try:
            raw, used = await _edit(toe_photo_prompt(name, d, ref, rotated, fix, direction), mock, tray)
        except Exception as exc:  # noqa: BLE001
            last_err = str(exc)[:200]
            logger.warning("toe photos %s try %d: %s", ref, k, exc)
            if k < budget:
                await asyncio.sleep(ps.RETRY_GAPS[min(k - 1, len(ps.RETRY_GAPS) - 1)])
            continue
        mid = await kd._clean_star(raw)
        qa = await qa_check(mid, ref, d, white_png, tray_path)
        qa["tray"] = variant
        if soft_scene_only(qa):  # Owner 18/12: accept, no retry (saves ChatGPT quota)
            qa["pass"], qa["soft"] = True, "cảnh lệch nhẹ"
        if best is None or _rank(qa) < _rank(best["qa"]):
            best = {"mid": mid, "raw": raw, "model": used, "qa": qa, "tray": variant}
        if qa.get("pass"):
            break
        orient_fail = qa.get("orient_ok") is False
        if orient_fail and not extra_used and k == budget:
            budget, extra_used = budget + 1, True
        if orient_fail and can_flip:
            rotated = not rotated
        fix = " ".join(qa.get("issues") or []) or "match photo 2's designs on every toe more exactly."
        if orient_fail and direction:
            fix = direction + " " + fix
        ps._comment(card_id, f"Ảnh chân {LABELS[ref]}: AI soát thấy lỗi ({qa_note(qa)}) → "
                             + ("tự tạo lại." if k < budget else "hết lượt tạo lại."))
    return best or {"mid": None, "error": last_err}


def _attach(card_id: int, ref: str, res: dict, uid: Optional[int]) -> int:
    """Create / update the card photo of ``ref`` with the result; position after the white photo, random refs by number, 05 last."""
    key = photo_key(ref)
    hist = [{"media_id": res["raw"], "at": kb.iso(kb.now()), "note": f"Ảnh thô {res['model']} · khay {res.get('tray', '?')}", "model": res["model"],
             "kind": "fresh"}]
    if res["mid"] != res["raw"]:
        hist.append({"media_id": res["mid"], "at": kb.iso(kb.now()), "note": "Đã làm sạch ✦/nhãn AI"})
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        meta = dict(c.photoset or {})
        ids = dict(meta.get("photos") or {})
        p = s.get(KanbanPhoto, ids[key]) if ids.get(key) else None
        if p is None:
            p = KanbanPhoto(card_id=card_id, created_by_user_id=uid, pos=photo_pos(ref),
                            label=LABELS[ref])
        p.history = list(p.history or []) + hist
        p.media_id, p.status, p.reject, p.updated_at = res["mid"], "pending", {}, kb.now()
        s.add(p)
        s.flush()
        ids[key] = p.id
        meta["photos"] = ids
        c.photoset = meta
        c.updated_at = kb.now()
        s.add(c)
        s.commit()
        return p.id


async def _run(card_id: int, user_id: Optional[int], refs: list[str], note: str = "") -> None:
    with get_session() as s:
        c = s.get(KanbanCard, card_id)
        meta = dict(c.photoset or {})
        name = meta.get("name") or c.title or c.code
        wp = s.get(KanbanPhoto, (meta.get("photos") or {}).get("white"))
        white_mid = wp.media_id if wp is not None else None
    white_path = await ps._media_path(white_mid) if white_mid else None
    if white_path is None:
        raise RuntimeError("thiếu ảnh nền trắng móng chân")
    ps._set_meta(card_id, status=STATUS_RUN, step=f"Đang xếp hàng · bộ ảnh chân ({len(refs)} ảnh)", toe_refs=refs)
    manual: list[str] = []
    done = 0
    # no ps._lock(): a toe job waits hours in the Codex queue (which already serialises) and would starve hand photosets
    tray_rot = await _rotated_tray(card_id, white_mid, white_path) if any(needs_rotation(r) for r in refs) else None
    for i, ref in enumerate(refs, 1):
        def step(extra: str = "", i=i, ref=ref) -> None:
            ps._set_meta(card_id, status=STATUS_RUN, step=f"Tạo ảnh chân {i}/{len(refs)} · {LABELS[ref]}{extra}")
        step()
        res = await make_photo(card_id, ref, name, white_mid, white_path, tray_rot, step, note)
        if not res.get("mid"):
            ps._comment(card_id, f"Ảnh chân {LABELS[ref]}: lỗi sau {MAX_RETRY + 1} lần thử ({res.get('error')}) → {MANUAL}.")
            manual.append(ref)
            continue
        _attach(card_id, ref, res, user_id)
        ps._note_model(card_id, photo_key(ref), res["model"])
        done += 1
        qa = res["qa"]
        if not qa.get("pass"):
            manual.append(ref)
        ps._comment(card_id, f"Ảnh chân {LABELS[ref]}: xong bằng {res['model']} ({qa_note(qa)})"
                             + (f" → {MANUAL}." if not qa.get("pass") else "."))
    step_txt = f"Chờ duyệt · bộ ảnh chân {done}/{len(refs)}" + (f" · {MANUAL}: {', '.join(manual)}" if manual else "")
    ps._set_meta(card_id, status="done", step=step_txt, toe_manual=manual, toe_error=None, toe_refs=None)
    ps._move(card_id, "done")
    ps._comment(card_id, f"Bộ ảnh chân xong {done}/{len(refs)} → cột Chờ duyệt."
                         + (f" Cần xem tay: {', '.join(manual)}." if manual else ""))


async def run(card_id: int, user_id: Optional[int] = None, refs: Optional[list[str]] = None, note: str = "") -> None:
    if card_id in ps._RUNNING:
        return
    ps._RUNNING.add(card_id)
    token = users.current_user_id.set(user_id)
    try:
        todo = [r for r in (refs or []) if r in REF_KEYS] or chosen_refs(card_id)  # body refs override the stored pick
        await _run(card_id, user_id, todo, note)
    except Exception as exc:  # noqa: BLE001
        logger.exception("toe photos failed")
        ps._set_meta(card_id, status="done", step=f"Lỗi bộ ảnh chân: {str(exc)[:160]} · bấm Tạo bộ ảnh chân để chạy lại",
                     toe_error=str(exc)[:300], toe_refs=None)
        ps._comment(card_id, f"Bộ ảnh chân dừng vì lỗi: {str(exc)[:300]}")
    finally:
        users.current_user_id.reset(token)
        ps._RUNNING.discard(card_id)


def toe_photo_ref(photo_id: int) -> tuple[bool, Optional[str]]:
    """(card is a toe card, ref of that photo or None for the white / unknown photo)."""
    with get_session() as s:
        p = s.get(KanbanPhoto, photo_id)
        c = s.get(KanbanCard, p.card_id) if p is not None else None
        meta = dict((c.photoset or {}) if c is not None else {})
    if meta.get("kind") != "toe":
        return False, None
    for ref in REF_KEYS:
        if (meta.get("photos") or {}).get(photo_key(ref)) == photo_id:
            return True, ref
    return True, None


def start(card_id: int, refs: Optional[list[str]] = None, note: str = "") -> None:
    """Background task (needs a running loop, like kanban_photoset.start)."""
    uid = users.current_user_id.get()
    asyncio.get_event_loop().create_task(run(card_id, uid, refs, note))


def resume_all() -> int:
    """After a restart: continue toe-photo jobs that were running."""
    with get_session() as s:
        todo = [(c.id, (c.photoset or {}).get("user_id"), (c.photoset or {}).get("toe_refs"))
                for c in s.exec(select(KanbanCard)).all() if (c.photoset or {}).get("status") == STATUS_RUN]
    for cid, uid, refs in todo:
        asyncio.get_event_loop().create_task(run(cid, uid, refs))
    return len(todo)
