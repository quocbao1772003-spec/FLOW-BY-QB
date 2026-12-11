"""Kanban "Thẻ mới" · Tạo ảnh mẫu — chế độ B "Redesign theo chủ đề" (Owner 11/12/2026).

The user drops ONE photo of 5 designed nails (any background: hand, tray...), types the theme + colours
(e.g. "valentine, đỏ hồng") and picks a Handora nail form (shape × length). Then:

1. ``analyze``: vision reads the 5 nails (thumb → pinky: layout, technique, every element and where it sits)
   and writes the redesign: SAME layout / technique per nail, only the colours change to the theme palette
   and motifs are lightly swapped for theme motifs (leaf → heart, brown dots → red dots, blue cat-eye → pink);
2. ``generate``: two results painted on the standard Handora template of the chosen form
   (``assets/nail_templates``, built by tools/nail-templates/build_std.py from the 01/12 shape templates):
   GPT Image through the Codex queue (ChatGPT subscription) and Nano Banana 3 on Flow, both as an EDIT of the
   template (keeps the form), the user's photo as the layout reference;
3. ``finalize`` (code, both results): every top-row nail is cut with the template mask (found again with a
   small shift search, never a colour threshold) and put back on the exact standard position; the bottom
   row = the SAME 5 designs shuffled (Handora / Ersa rule, mode A rule 6: never the same design in the same
   column, default order C,E,A,B,D), each design scaled onto its new nail outline, cuticle up; the
   background outside the nails becomes the flat #F9F4F6 (removes ✦ / shadows) with the real
   "@Handoranails.com" line. Layout = Handora thumbnail standard 08/11/2026 (1080², tallest 270 px, tips
   on y 514 / 838, 6 px gaps);
4. vision self-check (Owner 11/12: element count per nail <= original, plain original nail stays plain,
   layout / theme / clean) + code check of the bottom-row order; a fail regenerates at most twice, the best
   attempt wins; then the user picks one → normal photo-set card.

Owner 11/12 redesign rule: keep 80-90% of the original layout. ``analyze`` writes a per-nail table
(element → recolor | swap, same place / size / count / technique); nothing is ever added.

Jobs share the store / view / region edit / history of services/kanban_design.py (``mode: "theme"``).
"""
from __future__ import annotations

import asyncio
import io
import json
import logging
import random
import re
import secrets
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

import numpy as np
from PIL import Image, ImageFilter

from flowboard.config import STORAGE_DIR
from flowboard.services import kanban as kb
from flowboard.services import kanban_design as kd
from flowboard.services import kanban_photoset as ps
from flowboard.services import users

logger = logging.getLogger(__name__)

TPL_DIR = Path(__file__).resolve().parents[1] / "assets" / "nail_templates"
TPL_CACHE = STORAGE_DIR / "kanban_design" / "_templates.json"
VARIANTS = ("gpt", "nb3")
FINGERS = ("thumb", "index", "middle", "ring", "pinky")
SEARCH = 36  # px (1080 canvas) a generated nail may have drifted from the template outline


# ── templates ─────────────────────────────────────────────────────────────

@lru_cache(maxsize=1)
def _index() -> dict:
    return json.loads((TPL_DIR / "index.json").read_text(encoding="utf-8"))


def template(key: str) -> dict:
    t = next((x for x in _index()["templates"] if x["key"] == key), None)
    if t is None:
        raise ValueError(f"không có khuôn {key}")
    return t


def _template_media(key: str) -> str:
    """Local media id of the template JPG (saved once, re-saved when the cache file is gone)."""
    from flowboard.services import media as media_service

    cache: dict = {}
    try:
        cache = json.loads(TPL_CACHE.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        cache = {}
    mid = cache.get(key)
    if mid and media_service.cached_path(mid) is not None:
        return mid
    mid = ps._save_local_media((TPL_DIR / key / "template.jpg").read_bytes(), "image/jpeg")
    cache[key] = mid
    TPL_CACHE.parent.mkdir(parents=True, exist_ok=True)
    TPL_CACHE.write_text(json.dumps(cache), encoding="utf-8")
    return mid


LENGTH_VI = {"short": "Short", "medium": "Medium", "long": "Long"}


def templates() -> list[dict]:
    out = []
    for t in _index()["templates"]:
        out.append({"key": t["key"], "shape": t["shape"], "length": t["length"],
                    "label": f"{t['shape'].capitalize()} · {LENGTH_VI.get(t['length'], t['length'])}",
                    "media_id": _template_media(t["key"])})
    return out


# ── job ───────────────────────────────────────────────────────────────────

def create(media_id: str, theme: str, template_key: str, collection_key: str, collection_name: str) -> dict:
    tpl = template(template_key)
    jid = secrets.token_hex(6)
    job = {"id": jid, "mode": "theme", "created_at": kb.iso(kb.now()), "user_id": users.current_user_id.get(),
           "collection": {"key": collection_key.strip().upper(), "name": collection_name.strip()},
           "inputs": [media_id], "theme": theme.strip()[:600], "template": tpl["key"],
           "form": None, "analysis": {"status": "running", "step": "AI đang đọc 5 móng"}, "variants": {}}
    kd._save(job)
    kd._spawn(jid, "analyze", _analyze(jid))
    return job


def reanalyze(job_id: str, theme: Optional[str] = None, template_key: Optional[str] = None) -> dict:
    job = kd.load(job_id)
    if theme is not None and theme.strip():
        job["theme"] = theme.strip()[:200]
    if template_key:
        job["template"] = template(template_key)["key"]
    job["analysis"] = {"status": "running", "step": "AI đang đọc 5 móng"}
    kd._save(job)
    kd._spawn(job_id, "analyze", _analyze(job_id))
    return job


_ANALYZE = (
    "You are a senior press-on nail designer for Handora Nails. Photo 1 shows an existing nail design: 5 nails of "
    "one hand (it can be a hand, a tray, a box or 10 nails - then read ONE row / hand of 5; the background does "
    "not matter).\nRequest: redesign it for the collection {coll} - theme + colours \"{theme}\" - on a {shape} "
    "{length} press-on form.\n"
    "The theme usually comes from the collection name only: when it names no colours, choose the palette the "
    "season / occasion of that collection calls for (e.g. Valentine -> reds, pinks, nude; Fall -> rust, olive, "
    "mustard). Text after 'Yêu cầu thêm:' is the user's own wish (colours, motifs to use or avoid) and wins.\n"
    "GOLDEN RULE (Owner 11/12): the new set keeps 80-90% of the ORIGINAL layout. It is a RECOLOUR of the same "
    "design with a few motifs swapped - never a new design. Elements are never added: a nail with no motif in "
    "the original gets NO motif in the redesign (a shell-ridge / marble / chrome / ombre / plain nail only "
    "changes colour). The number of elements on each nail stays exactly the same.\n"
    "STEP 1 - READ every nail, thumb -> pinky: base colour and finish (cream / jelly / shimmer / cat-eye / chrome / "
    "glitter / matte), technique (french, ombre, marble, sculpted ridges / shell, dots, lines...) and list EVERY "
    "separate element (a painted motif, a charm, a stone, a pearl, a foil cluster, a dot group) with its count, "
    "size, exact place and how it is made (thin hand-painted line art / filled hand-painted / 3D charm / foil / "
    "stone). A texture that covers the nail or a part of it (shell ridges, sculpted chrome cuff, marble veins, "
    "ombre, cat-eye, blooming blots) is NOT an element - it belongs to the base and is only recoloured. Describe "
    "places only with nail words: cuticle / mid-nail / free edge (tip) and left / right as seen with the cuticle "
    "at the TOP (in a hand photo with fingers up the free edge is at the top of the photo - convert it).\n"
    "STEP 2 - DECIDE per element, one of: \"recolor\" (keep the element exactly, only recolour it to the palette - "
    "the default for neutral elements: gold foil flakes, stones, pearls, studs, dots, abstract lines) or "
    "\"swap\" (ONLY for a motif that clearly belongs to the OLD theme, e.g. an autumn leaf, a pumpkin, a "
    "snowflake, a leaf vine, a star / sparkle drawing that is the nail's hero): it becomes ONE equivalent motif "
    "of the new collection with the SAME place, SAME size, SAME count, SAME stroke weight and SAME technique (a "
    "thin line-art star -> ONE thin line-art heart of the same size; a sculpted gold leaf vine -> a sculpted gold "
    "rose vine of the same size; never an extra arrow, never extra scattered hearts). Swapped motifs across the "
    "set should tell one story of the new collection (element_map); only well-known readable symbols, all "
    "hand-painted (never printed / sticker look). A neutral element keeps its object and only changes colour.\n"
    "STEP 3 - WRITE AT LEAST 3 OPTIONS (Owner 11/12), each a complete redesign of the same 5 nails: same base "
    "technique and layout, recoloured to its own 4-5 colour palette (plus white / nude if the original has a "
    "white / nude base), elements exactly as decided in step 2 and nothing else. A swap is a FULL REPLACEMENT (no "
    "seeds, veins, stems or old outline left). Name the new object plainly in 'new' and never mention the old "
    "object there. The options must be CLEARLY different directions: no two options share the same colour family "
    "as their main colour. Option 1 = the classic reading of the theme (e.g. Valentine: wine red + rose pink). "
    "Options 2 and 3 must NOT use the obvious theme colours as their main colours (e.g. Valentine without red / "
    "pink: nude + chocolate + gold, lavender + silver, milk white + black + champagne). Option 3 = a fashion-forward "
    "/ trending direction. If the request has 'Yêu cầu thêm:' with colours, one option follows those colours "
    "exactly. Each option may swap motifs differently, but always 1:1 as in step 2.\n"
    "Reply with JSON only:\n"
    '{{"story_old_vi": "<bộ cũ kể chuyện gì, 1 câu>", "options": [3 x {{"name_vi": "<tên phương án ngắn, tiếng '
    'Việt>", "mood_vi": "<1 câu cảm giác của phương án>", "story_new_vi": "<bộ mới kể chuyện gì trong collection, '
    '1 câu>", "element_map": [{{"old": "<English>", "old_vi": "<element cũ>", "role": "hero|filler|pattern|accent|'
    'stone|plain", "new": "<English>", "new_vi": "<element mới>", "why_vi": "<vì sao hợp collection>"}}] (only the '
    'swapped motifs), "palette": [{{"hex": "#RRGGBB", "name": "<English colour name>"}}] (4-5), '
    '"theme_vi": "<chủ đề, tiếng Việt>", "summary_vi": "<tóm tắt thiết kế mới, 1-2 câu tiếng Việt>", '
    '"nails": [5 x {{"finger": "thumb|index|middle|ring|pinky", "hero": true|false (true = this nail carries the '
    'set main / accent motif that the other nails do not have, e.g. the 3D hearts; plain or pattern-only nails = '
    'false), "technique": "{tech}", "base_vi": "<nền + kỹ thuật gốc → màu mới, tiếng Việt ngắn>", "orig_vi": '
    '"<móng gốc, tiếng Việt ngắn>", "orig": "<English, original nail>", "elements": [{{"old": "<English: count + '
    'size + technique + object>", "old_vi": "<tiếng Việt>", "count": <int>, "place": "<cuticle|mid-nail|free '
    'edge|left|right ...>", "action": "recolor|swap", "new": "<English: same count + size + technique + new '
    'object; for recolor = same object in its new colour>", "new_vi": "<tiếng Việt>"}}] ([] when the nail has no '
    'element), "new": "<English 15-40 words: the redesigned nail, base + exactly its elements and their place>", '
    '"new_vi": "<móng mới, tiếng Việt ngắn>", "colors": ["#RRGGBB", ...] (this option palette hex only)}}]}}]}}'
)

# Handora white-photo standard (Ersa rule 30/11 = mode A rule 6 "bottom row: the same 5 designs shuffled, never
# the same design in the same column"): bottom column j wears top design BOTTOM_ORDER[j] (C, E, A, B, D).
BOTTOM_ORDER = (2, 4, 0, 1, 3)


def _heroes_apart(order, heroes) -> bool:
    """Owner 11/12: two main (hero / accent) nails never stand side by side in the bottom row."""
    return not any(heroes[order[j]] and heroes[order[j + 1]] for j in range(4))


def choose_order(heroes: Optional[list] = None) -> list[int]:
    """Bottom-row shuffle: a real derangement (no design in its own column), hero nails not
    adjacent, as close as possible to the standard C, E, A, B, D."""
    from itertools import permutations

    hs = [bool(h) for h in (heroes or [])][:5] + [False] * 5
    best, best_d = list(BOTTOM_ORDER), None
    for o in permutations(range(5)):
        if any(o[j] == j for j in range(5)) or not _heroes_apart(o, hs):
            continue
        d = sum(o[j] != BOTTOM_ORDER[j] for j in range(5))
        if best_d is None or d < best_d:
            best, best_d = list(o), d
    return best


def norm_order(v: Any, heroes: Optional[list] = None) -> list[int]:
    """A permutation of 0..4 with no design in its own column (and, when ``heroes`` is
    given, no two hero nails side by side); anything else -> choose_order(heroes)."""
    try:
        o = [int(x) for x in v]
    except (TypeError, ValueError):
        return choose_order(heroes)
    if sorted(o) != [0, 1, 2, 3, 4] or any(o[j] == j for j in range(5)):
        return choose_order(heroes)
    if heroes and not _heroes_apart(o, [bool(h) for h in heroes][:5] + [False] * 5):
        return choose_order(heroes)
    return o


def _obj_word(txt: str) -> str:
    words = re.findall(r"[a-z]+", str(txt or "").lower())
    return words[-1].rstrip("s") if words else ""


def hero_flags(nails: list) -> list[bool]:
    """AI flag first; otherwise a nail is a hero when it has an element object that at most
    two nails share (3D hearts on 2 nails among dots on all 5)."""
    flags = [bool(n.get("hero")) for n in nails[:5]]
    if any(flags):
        return flags
    objs = [{_obj_word(e.get("old")) for e in (n.get("elements") or [])} - {""} for n in nails[:5]]
    seen: dict[str, int] = {}
    for o in objs:
        for w in o:
            seen[w] = seen.get(w, 0) + 1
    return [any(seen[w] <= 2 for w in o) for o in objs]


def form_order(form: dict) -> list[int]:
    nails = form.get("nails") or []
    return norm_order(form.get("bottom_order"), hero_flags(nails) if len(nails) >= 5 else None)


def _norm_el(e: Any) -> Optional[dict]:
    if not isinstance(e, dict) or not str(e.get("old") or e.get("old_vi") or "").strip():
        return None
    try:
        cnt = max(1, min(40, int(e.get("count") or 1)))
    except (TypeError, ValueError):
        cnt = 1
    act = str(e.get("action") or "recolor").strip().lower()
    out = {k: re.sub(r"\s+", " ", str(e.get(k) or "")).strip()[:160] for k in ("old", "old_vi", "place", "new", "new_vi")}
    out.update(count=cnt, action=act if act in ("recolor", "swap") else "recolor")
    if not out["new"]:
        out["new"], out["new_vi"] = out["old"], out["old_vi"]
    return out


def _norm_form(d: dict) -> dict:
    pal = []
    for p in d.get("palette") or []:
        h = kd._clean_hex(p.get("hex") if isinstance(p, dict) else p)
        if h and h not in [x["hex"] for x in pal]:
            pal.append({"hex": h, "name": str((p.get("name") if isinstance(p, dict) else "") or "")[:40]})
    pal = pal[:5]
    hexes = [x["hex"] for x in pal]
    nails = []
    raw = d.get("nails") if isinstance(d.get("nails"), list) else []
    for i in range(5):
        n = raw[i] if i < len(raw) and isinstance(raw[i], dict) else (dict(nails[-1]) if nails else {})
        tech = str(n.get("technique") or "solid").strip().lower()
        cols = [c for c in (kd._clean_hex(x) for x in (n.get("colors") or [])) if c][:4]
        els = [e for e in (_norm_el(x) for x in (n.get("elements") or [])[:6]) if e]
        nails.append({
            "finger": FINGERS[i],
            "technique": tech if tech in kd.TECHNIQUES else "solid",
            "base_vi": str(n.get("base_vi") or "")[:160],
            "orig": re.sub(r"\s+", " ", str(n.get("orig") or "")).strip()[:300],
            "orig_vi": str(n.get("orig_vi") or "")[:200],
            "elements": els,
            "new": re.sub(r"\s+", " ", str(n.get("new") or "")).strip()[:400],
            "new_vi": str(n.get("new_vi") or "")[:200],
            "colors": list(dict.fromkeys(kd.snap_to_palette(c, hexes) for c in cols)) or hexes[:1] or ["#F2D4CF"],
            "hero": bool(n.get("hero")),
        })
    emap = []
    for e in (d.get("element_map") or [])[:8]:
        if isinstance(e, dict) and str(e.get("old_vi") or e.get("old") or "").strip():
            emap.append({k: str(e.get(k) or "")[:160] for k in ("old", "old_vi", "role", "new", "new_vi", "why_vi")})
    return {"palette": pal, "theme_vi": str(d.get("theme_vi") or "")[:120],
            "summary_vi": str(d.get("summary_vi") or "")[:400], "nails": nails, "element_map": emap,
            "bottom_order": norm_order(d.get("bottom_order"), hero_flags(nails)),
            "story_old_vi": str(d.get("story_old_vi") or "")[:200], "story_new_vi": str(d.get("story_new_vi") or "")[:200],
            "option_name_vi": str(d.get("option_name_vi") or "")[:60], "mood_vi": str(d.get("mood_vi") or "")[:160]}


def parse_options(d: dict) -> list[dict]:
    """AI reply -> list of full forms (>= 1). Old single-form replies still work."""
    raw = [o for o in (d.get("options") or []) if isinstance(o, dict)] if isinstance(d.get("options"), list) else []
    if not raw:
        return [_norm_form(d)]
    out = []
    for o in raw[:4]:
        f = _norm_form({**o, "story_old_vi": d.get("story_old_vi") or o.get("story_old_vi")})
        f["option_name_vi"] = str(o.get("name_vi") or "")[:60]
        f["mood_vi"] = str(o.get("mood_vi") or "")[:160]
        out.append(f)
    return out


async def _analyze(job_id: str) -> None:
    from flowboard.services.llm.registry import run_llm

    try:
        job = kd.load(job_id)
        paths = await kd._input_paths(job)
        if not paths:
            raise RuntimeError("không đọc được ảnh đã tải lên")
        tpl = template(job["template"])
        coll = job.get("collection") or {}
        sysp = _ANALYZE.format(theme=job["theme"], shape=tpl["shape"], length=tpl["length"],
                               coll=f"{coll.get('name') or coll.get('key') or ''} ({coll.get('key', '')})",
                               tech="|".join(kd.TECHNIQUES))
        form, last = None, ""
        for _ in range(2):
            try:
                text = await run_llm("vision", "Read the 5 nails and write the redesign JSON.", system_prompt=sysp,
                                     attachments=paths[:1], timeout=420.0)
                m = re.search(r"\{.*\}", text or "", re.S)
                if m:
                    options = parse_options(json.loads(m.group(0)))
                    form = options[0]
                    break
                last = "AI không trả JSON"
            except Exception as exc:  # noqa: BLE001
                last = str(exc)[:200]
                logger.warning("theme analyze failed: %s", exc)
        if form is None:
            raise RuntimeError(last or "AI không đọc được ảnh")

        from flowboard.services import llm_queue

        src = llm_queue.SOURCE.get()

        def f(j):
            j["form"] = form
            j["options"] = options
            j["option"] = 0
            j["analysis"] = {"status": "done", "step": f"AI đã viết {len(options)} phương án" + (f" · {src}" if src else ""),
                             "source": src, "at": kb.iso(kb.now())}
        await kd._update(job_id, f)
    except Exception as exc:  # noqa: BLE001
        logger.exception("theme analyze")

        def f(j):
            j["analysis"] = {"status": "failed", "step": f"Lỗi: {str(exc)[:200]}", "at": kb.iso(kb.now())}
        await kd._update(job_id, f)


async def save_form(job_id: str, form: dict) -> dict:
    nf = _norm_form(form)

    def f(j):
        j["form"] = nf
    return await kd._update(job_id, f)


# ── prompt ────────────────────────────────────────────────────────────────

def _map_text(form: dict) -> str:
    return "; ".join(f"{e.get('old') or e.get('old_vi')} -> {e.get('new') or e.get('new_vi')}"
                     for e in form.get("element_map") or [])


def orig_count(n: dict) -> int:
    return sum(int(e.get("count") or 1) for e in n.get("elements") or [])


def _nail_spec(i: int, n: dict) -> str:
    """One top-row nail for the painter: base + the exact element list (Owner 11/12: never add elements)."""
    els = n.get("elements") or []
    head = f"{FINGERS[i]} (colours {', '.join(n['colors'])}): {n['new'] or n['technique']}"
    if not els:
        return (head + " - NO motif on this nail: no heart, dot, line, charm, sticker or any drawing; only the "
                "base technique recoloured.")
    parts = []
    for e in els:
        if e["action"] == "swap":
            parts.append(f"exactly {e['count']} x {e['new']} at the {e['place'] or 'same place'} (replaces the "
                         "original motif there: same place, same size, same stroke weight, same technique)")
        else:
            parts.append(f"exactly {e['count']} x {e['new']} at the {e['place'] or 'same place'} (same element as "
                         "Image 2, only recoloured)")
    return head + f" - elements on this nail, {orig_count(n)} in total and nothing else: " + "; ".join(parts) + "."


def _bottom_text(form: dict) -> str:
    """Owner 11/12: the image model paints the bottom row itself = the same 5 designs SHUFFLED (Handora rule:
    every design changes column, no two main nails side by side); code never copies the top row down."""
    order = form_order(form)
    parts = [f"bottom {FINGERS[j]} (column {j + 1}) = the design of the top {FINGERS[t]} (top column {t + 1})"
             for j, t in enumerate(order)]
    return ("BOTTOM ROW: paint the SAME 5 top-row designs again but SHUFFLED to other columns, exactly: "
            + "; ".join(parts) + ". Each design is redrawn to fit its new nail's size and outline (same base, same "
            "elements, same counts and relative places, cuticle end up, pointed free edge down, never mirrored, "
            "never stretched); the bottom row must NOT repeat the top row in the same order. ")


def design_prompt(job: dict, fix: str = "") -> str:
    form, tpl = job["form"], template(job["template"])
    pal = ", ".join(f"{p['hex']}{(' ' + p['name']) if p['name'] else ''}" for p in form["palette"]) or "theme colours"
    top = " | ".join(_nail_spec(i, n) for i, n in enumerate(form["nails"]))
    cat = any(n["technique"] == "cateye" for n in form["nails"])
    return (
        "Image 1 is the fixed Handora nail template: 10 plain nude press-on nails on a flat #F9F4F6 background, "
        "2 rows x 5 (thumb largest on the left -> pinky smallest on the right), cuticle at the top, free edge at "
        "the bottom, '@Handoranails.com' at the bottom. Keep every nail exactly as it is: same outline, "
        f"{tpl['shape']} shape, size, length, position and spacing; keep the background and the text unchanged. "
        "Image 2 shows the ORIGINAL 5-nail design (thumb -> pinky). Paint the TOP ROW of Image 1 as a faithful "
        "RECOLOUR of Image 2, nail by nail: keep 80-90% of each nail's layout exactly (same base technique, same "
        "french / cuff / ridges / marble / blots in the same place and size, same element positions, sizes and "
        "counts); never copy Image 2's colours, background, hand or skin. "
        "NEVER ADD ANYTHING: no element that is not listed below - no extra hearts, arrows, dots, sparkles, "
        "petals or stickers; a nail listed with no motif stays without motif. Swapped motifs are complete, plain "
        "theme objects (no seed, leaf, vein, stem or outline of the old object left). "
        "Paint ONLY inside the existing nail outlines. "
        + _bottom_text(form)
        + f"Theme: {job.get('theme') or form.get('theme_vi')}. "
        + (f"Swapped motifs (old -> new, use exactly these): {_map_text(form)}. " if form.get("element_map") else "")
        + f"Palette (only these colours): {pal}. "
        f"Top row, left to right: {top} "
        + ("Cat-eye nails: smooth magnetic shimmer with one soft vertical light band down the centre, never a "
           "diagonal stripe. " if cat else "")
        + "Real gel polish with a glossy top coat; every painted motif is hand-painted by a nail artist with a "
        "fine brush, flat on the nail (not printed, not a sticker, no embossed relief unless Image 2's element is "
        "3D / sculpted, then keep it 3D / sculpted the same way); no colour outside the palette; no drop shadow, "
        "no glow, no gradient haze, no new text, no sparkle mark, no props. Do not resize, stretch or reshape any "
        "nail."
        + (f" FIX from the previous attempt: {fix}" if fix else ""))


# ── finalize: standard layout + shuffled bottom row (code, deterministic) ──

@lru_cache(maxsize=12)
def _mask(key: str) -> np.ndarray:
    return np.array(Image.open(TPL_DIR / key / "mask.png"))


def _best_shift(ink: np.ndarray, m: np.ndarray, box: tuple[int, int, int, int]) -> tuple[int, int, float]:
    """Shift (dx, dy) of the template nail mask that best overlaps the generated nail (IoU on a coarse grid)."""
    x0, y0, x1, y1 = box
    W = ink.shape[0]
    X0, Y0, X1, Y1 = max(0, x0 - SEARCH), max(0, y0 - SEARCH), min(W, x1 + SEARCH), min(W, y1 + SEARCH)
    win = ink[Y0:Y1, X0:X1]
    mm = m[y0:y1, x0:x1]
    best = (0, 0, -1.0)
    for dy in range(-SEARCH, SEARCH + 1, 3):
        for dx in range(-SEARCH, SEARCH + 1, 3):
            ox, oy = x0 + dx - X0, y0 + dy - Y0
            if ox < 0 or oy < 0 or ox + mm.shape[1] > win.shape[1] or oy + mm.shape[0] > win.shape[0]:
                continue
            sub = win[oy:oy + mm.shape[0], ox:ox + mm.shape[1]]
            inter = np.count_nonzero(sub & mm)
            iou = inter / max(1, np.count_nonzero(mm) + np.count_nonzero(sub) - inter)
            if iou > best[2]:
                best = (dx, dy, iou)
    return best


FIT_IOU = 0.85  # below this the model redrew the tray (Nano Banana) -> fit each nail by its own outline


def _own_nails(g: np.ndarray, tops: list[dict], split_y: int, text_y: int,
               bottom: bool = False) -> Optional[list[tuple[int, int, int, int]]]:
    """Owner 11/12: Nano Banana redraws the whole tray bigger / wider, so cutting it with the template mask
    chops nails and leaves background inside them. Find the 5 generated top-row nails by their own outline
    (background = median of the corners, holes such as gloss highlights filled). -> 5 boxes left->right or None."""
    import cv2

    W = g.shape[0]
    c = np.concatenate([g[:20, :20].reshape(-1, 3), g[:20, -20:].reshape(-1, 3), g[-20:, :20].reshape(-1, 3),
                        g[-20:, -20:].reshape(-1, 3)])
    bgc = np.median(c, axis=0)
    ink = (np.abs(g - bgc).sum(axis=2) > 24).astype(np.uint8) * 255
    ink[text_y:] = 0
    ink = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    cnts, _ = cv2.findContours(ink, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    min_area = 0.3 * min((n["x1"] - n["x0"]) * (n["y1"] - n["y0"]) for n in tops)
    boxes = []
    for ct in cnts:
        x, y, w, h = cv2.boundingRect(ct)
        cy = y + h / 2
        if cv2.contourArea(ct) < min_area or (cy < split_y if bottom else cy > split_y) or w > W / 4.5:
            continue
        boxes.append((x, y, x + w, y + h))
    if len(boxes) == len(tops):
        return sorted(boxes)
    # nails drawn touching each other -> one blob: map the template top row onto the generated row's
    # bounding box (one scale + offset for the whole tray) and take each nail's box from there
    big = [cv2.boundingRect(ct) for ct in cnts if cv2.contourArea(ct) >= min_area * 0.5]
    big = [(x, y, x + w, y + h) for x, y, w, h in big if (y + h / 2 > split_y) == bottom]
    if not big:
        return None
    gx0, gy0 = min(b[0] for b in big), min(b[1] for b in big)
    gx1, gy1 = max(b[2] for b in big), max(b[3] for b in big)
    tx0, ty0 = min(n["x0"] for n in tops), min(n["y0"] for n in tops)
    tx1, ty1 = max(n["x1"] for n in tops), max(n["y1"] for n in tops)
    sx, sy = (gx1 - gx0) / max(1, tx1 - tx0), (gy1 - gy0) / max(1, ty1 - ty0)
    if not (0.6 < sx < 1.8 and 0.6 < sy < 1.8):
        return None
    return [(round(gx0 + (n["x0"] - tx0) * sx), round(gy0 + (n["y0"] - ty0) * sy),
             round(gx0 + (n["x1"] - tx0) * sx), round(gy0 + (n["y1"] - ty0) * sy)) for n in sorted(tops, key=lambda t: t["x0"])]


def finalize(raw: bytes, key: str, order: Any = None, bottom: str = "model") -> tuple[bytes, dict]:
    """Generated tray -> standard Handora white photo. Returns (PNG bytes, info).

    Top row = the generated top-row nails put back on the exact template outline. Bottom row = the SAME five
    designs in the shuffled Handora order (``order[j]`` = top design shown in bottom column j, never its own
    column), each design scaled from its source nail outline onto the target nail outline (cuticle stays up).
    """
    idx = _index()
    W = idx["canvas"]
    bg = tuple(int(idx["bg"][i:i + 2], 16) for i in (1, 3, 5))
    tpl = template(key)
    order = norm_order(order if order is not None else BOTTOM_ORDER)
    lab = _mask(key)
    gen = Image.open(io.BytesIO(raw)).convert("RGB")
    if gen.size != (W, W):
        gen = gen.resize((W, W), Image.LANCZOS)
    g = np.asarray(gen).astype(np.int16)
    # "ink" = differs from the flat background; only used to find each nail again, never to cut it
    ink = np.abs(g - np.array(bg, np.int16)).sum(axis=2) > 24
    base = Image.open(TPL_DIR / key / "template.jpg").convert("RGB")
    out = Image.new("RGB", (W, W), bg)
    tb = tuple(tpl["text_box"])
    txt = base.crop(tb)  # only the ink of "@Handoranails.com" (its strip background is a shade off #F9F4F6)
    lum = np.asarray(txt.convert("L")).astype(np.float32)
    a = np.clip((lum.max() - 6 - lum) * 4.0, 0, 255).astype(np.uint8)
    out.paste(txt, tb[:2], Image.fromarray(a))
    pad = 18  # room for a 3D charm sticking out of the outline (alpha_of keeps <= 15 px of it)
    info: dict[str, Any] = {"iou": [], "shift": [], "bottom_order": order}

    import cv2

    bg_arr = np.array(bg, np.int16)

    def alpha_of(n: dict, box: tuple, crop: Image.Image) -> Image.Image:
        """Template outline + whatever of the painted nail / 3D charm sticks out of it by <= 15 px (Owner 11/12:
        a charm cut flat at the outline = 'nail notched'), never reaching into a neighbour nail."""
        x0, y0, x1, y1 = box
        lab_c = lab[y0:y1, x0:x1]
        m = (lab_c == (n["i"] + 1) * 20).astype(np.uint8)
        others = ((lab_c > 0) & (m == 0)).astype(np.uint8)
        ink_c = (np.abs(np.asarray(crop.convert("RGB")).astype(np.int16) - bg_arr).sum(axis=2) > 30).astype(np.uint8)
        near = cv2.dilate(m, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31)))
        ext = ink_c & near & (1 - cv2.dilate(others, np.ones((7, 7), np.uint8)))
        ext &= 1 - cv2.dilate(m, np.ones((3, 3), np.uint8))  # only what is really outside the outline
        dist = cv2.distanceTransform((1 - m).astype(np.uint8), cv2.DIST_L2, 3)
        k, comp = cv2.connectedComponents(ext.astype(np.uint8))
        bump = np.zeros_like(m)
        for c in range(1, k):
            sel = comp == c
            d = dist[sel]
            # keep a charm: attached to the outline (<= 3.5 px) and thick (>= 6 px out). Drop a thin band along
            # the side (= the model drew the nail wider -> keep the template form) and detached slivers
            # (= a neighbour nail's edge).
            contact = np.count_nonzero(d <= 4.5) / 2.0  # ~ length of outline it hangs on
            if d.size >= 12 and d.min() <= 3.5 and d.max() >= 6 and contact <= 4 * d.max():
                bump[sel] = 1
        union = (m | bump).astype(np.uint8) * 255
        grow = 3 if own else 5  # own-outline fit: neighbours may touch, do not reveal their edge
        al = Image.fromarray(union)
        return al.filter(ImageFilter.MaxFilter(grow)).filter(ImageFilter.GaussianBlur(1.0))

    tops = sorted([x for x in tpl["nails"] if x["row"] == "top"], key=lambda x: x["x0"])
    bots = sorted([x for x in tpl["nails"] if x["row"] == "bottom"], key=lambda x: x["x0"])
    # Owner 11/12: the image model paints all 10 nails (bottom row = shuffled designs, asked in the prompt);
    # code only puts each painted nail back on its template outline. bottom="code" = old copy of the top row.
    split = (max(n["y1"] for n in tops) + min(n["y0"] for n in bots)) // 2
    rows = [(tops, False), (bots, True)] if bottom == "model" else [(tops, False)]
    own = None
    fits = []
    for nails, is_bot in rows:
        shifts = []
        ious = []
        for n in nails:
            m = lab == (n["i"] + 1) * 20
            dx, dy, iou = _best_shift(ink, m, (n["x0"], n["y0"], n["x1"], n["y1"]))
            shifts.append((dx, dy))
            ious.append(round(float(iou), 3))
            info["shift"].append([int(dx), int(dy)])
        info["iou"] += ious
        boxes = _own_nails(g, nails, split, tb[1] - 10, bottom=is_bot) if min(ious) < FIT_IOU else None
        own = own or boxes
        fits.append("own_outline" if boxes else "template_shift")
        if boxes:
            info.setdefault("own_boxes", []).extend([list(map(int, x)) for x in boxes])
        art: list[Image.Image] = []
        for k, n in enumerate(nails):
            x0, x1, y0, y1 = n["x0"], n["x1"], n["y0"], n["y1"]
            box = (x0 - pad, y0 - pad, x1 + pad, y1 + pad)
            if boxes:
                # scale the generated nail's own box onto the template nail box (whole nail, no background inside)
                cx0, cy0, cx1, cy1 = boxes[k]
                sx, sy = (cx1 - cx0) / (x1 - x0), (cy1 - cy0) / (y1 - y0)
                src_box = (cx0 - pad * sx, cy0 - pad * sy, cx1 + pad * sx, cy1 + pad * sy)
                crop = gen.resize((box[2] - box[0], box[3] - box[1]), Image.LANCZOS, box=src_box)
            else:
                dx, dy = shifts[k]
                crop = gen.crop((box[0] + dx, box[1] + dy, box[2] + dx, box[3] + dy))
            art.append(crop)
            src = crop.convert("RGBA")
            src.putalpha(alpha_of(n, box, crop))
            out.paste(src, box[:2], src)
        if bottom != "model":
            for j, n in enumerate(bots):
                box = (n["x0"] - pad, n["y0"] - pad, n["x1"] + pad, n["y1"] + pad)
                src = art[order[j]].resize((box[2] - box[0], box[3] - box[1]), Image.LANCZOS).convert("RGBA")
                src.putalpha(alpha_of(n, box, src))
                out.paste(src, box[:2], src)
    info["fit"] = "/".join(fits)
    info["iou_min"] = min(info["iou"]) if info["iou"] else 0
    buf = io.BytesIO()
    out.save(buf, "PNG", optimize=True)
    return buf.getvalue(), info


# ── generation ────────────────────────────────────────────────────────────

def split_v(v: str) -> tuple[str, Optional[int]]:
    """'gpt' -> ('gpt', None); 'nb3_2' -> ('nb3', 2): batch mode makes one image per option x model."""
    base, _, suf = str(v).partition("_")
    return base, (int(suf) if suf.isdigit() else None)


def valid_v(v: str) -> bool:
    base, idx = split_v(v)
    return base in VARIANTS and (idx is None or 0 <= idx < 6)


def job_for(job: dict, v: str) -> dict:
    """The job as seen by variant ``v``: an option variant paints its own option's form."""
    idx = split_v(v)[1]
    opts = job.get("options") or []
    if idx is not None and idx < len(opts):
        return {**job, "form": _norm_form(opts[idx])}
    return job


async def _make(job_id: str, job: dict, v: str, fix: str) -> tuple[str, str, str, dict]:
    tpl_mid = _template_media(job["template"])
    photo = list(job["inputs"])[:1]
    prompt = design_prompt(job, fix)
    b = split_v(v)[0]
    if b == "nb3":
        await kd._set_var(job_id, v, status="running", step="Nano Banana 3 đang vẽ lên khuôn (Flow)", rid=None)
        raw_mid, used = await kd._flow_image(prompt, photo, source=tpl_mid)
    elif b == "gpt":
        await kd._set_var(job_id, v, status="running", step="ChatGPT đang vẽ lên khuôn (hàng đợi Codex)", rid=None)
        params = {"prompt": prompt, "source_media_id": tpl_mid, "ref_media_ids": photo,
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
    await kd._set_var(job_id, v, step="Đặt lên khuôn chuẩn + hàng dưới xáo vị trí (chuẩn Handora)")
    p = await ps._media_path(raw_mid)
    if p is None:
        raise RuntimeError("không tải được ảnh vừa tạo")
    png, info = await asyncio.to_thread(finalize, p.read_bytes(), job["template"],
                                        form_order(job.get("form") or {}))
    mid = ps._save_local_media(png)
    note = "Vẽ lên khuôn " + job["template"] + (" · form lệch, xem kỹ" if info["iou_min"] < 0.8 else "")
    return mid, used, note, {"raw_media_id": raw_mid, "fit": info}


_QA = (
    "You are the strict QA of a press-on nail shop. Photo 1 is the ORIGINAL design (5 nails). Photo 2 is the new "
    "set (10 nails, 2 rows x 5) redesigned for the theme \"{theme}\" with the palette {pal}, painted on the "
    "Handora {shape} {length} form the user chose (the nail SHAPE and LENGTH are meant to differ from photo 1 - "
    "never report that) with the shop line '@Handoranails.com' under the nails (intended - never report it). "
    "The bottom row repeats the top-row designs in a shuffled order on purpose - check only the TOP row of "
    "photo 2 against photo 1, nail by nail (thumb -> pinky).\n"
    "Owner rule: the redesign is a RECOLOUR of the original keeping 80-90% of its layout; a motif may only be "
    "swapped 1:1 for a theme motif at the same place, same size, same count, same hand-painted technique. NOTHING "
    "may be added: an original nail without motif (only a base texture like shell ridges, marble, chrome cuff, "
    "ombre, blots) must stay without motif.\n"
    "Planned swaps old -> new: {emap}. Planned elements per nail (count): {plan}.\n"
    "For each of the 5 top nails count the separate ELEMENTS (painted motifs, charms, stones, pearls, foil "
    "clusters, dot groups; a texture covering the nail is not an element) in photo 1 and in photo 2.\n"
    "layout_ok: each top nail keeps the original base technique and layout (same french / cuff / ridges / "
    "marble / blots and element places).\n"
    "theme_ok: colours are the theme palette and swapped motifs read as the theme; nothing left from the old "
    "theme (no autumn leaves / browns left in a valentine set, no recoloured old object like a heart with apple "
    "seeds).\n"
    "clean_ok: designs stay inside the nails, no smudge, no drop shadow, no text or star mark on the nails, "
    "motifs look hand-painted (not printed / sticker), real glossy gel.\n"
    "Reply JSON only: {{\"nails\": [5 x {{\"finger\": \"thumb|index|middle|ring|pinky\", \"orig_count\": <int>, "
    "\"new_count\": <int>, \"added\": \"<what was added that is not in the original, or empty>\"}}], "
    "\"score\": 0-10, \"layout_ok\": bool, \"theme_ok\": bool, \"clean_ok\": bool, "
    "\"issues\": [\"<short English fix instruction naming the finger>\", ...]}}"
)


def _plan_text(form: dict) -> str:
    return "; ".join(f"{FINGERS[i]}: {orig_count(n)}" + ("" if n.get("elements") else " (no motif)")
                     for i, n in enumerate(form["nails"]))


def edge_check(png: bytes, key: str) -> tuple[bool, list[str]]:
    """Owner 11/12 QA rule, by code: every nail whole (no background showing inside the template outline) and
    no pattern outside the nails. -> (ok, issues)."""
    import cv2

    idx = _index()
    W = idx["canvas"]
    bg = np.array([int(idx["bg"][i:i + 2], 16) for i in (1, 3, 5)], np.int16)
    im = Image.open(io.BytesIO(png)).convert("RGB")
    if im.size != (W, W):
        im = im.resize((W, W), Image.LANCZOS)
    g = np.asarray(im).astype(np.int16)
    near_bg = (np.abs(g - bg).sum(axis=2) <= 10).astype(np.uint8)
    # glitter specks / gloss dots are tiny; real background holes are big patches
    near_bg = cv2.morphologyEx(near_bg, cv2.MORPH_OPEN, np.ones((7, 7), np.uint8)).astype(bool)
    lab = _mask(key)
    tpl = template(key)
    issues: list[str] = []
    allm = np.zeros(lab.shape, np.uint8)
    for n in sorted(tpl["nails"], key=lambda x: (x["row"] != "top", x["x0"])):
        m = (lab == (n["i"] + 1) * 20).astype(np.uint8)
        allm |= m
        inner = cv2.erode(m, np.ones((9, 9), np.uint8)).astype(bool)
        frac = float(near_bg[inner].mean()) if inner.any() else 0.0
        if frac > 0.08:  # broken NB fits showed 25%+, a thin edge strip of an approximate fit ~6%
            issues.append(f"{n['row']} {FINGERS[n['i'] % 5]}: background shows inside the nail ({frac:.0%})")
    outside = ~cv2.dilate(allm, np.ones((15, 15), np.uint8)).astype(bool)
    tb = tpl["text_box"]
    outside[tb[1] - 6:tb[3] + 6, tb[0] - 6:tb[2] + 6] = False
    spill = float((np.abs(g - bg).sum(axis=2) > 60)[outside].mean())
    if spill > 0.002:
        issues.append(f"pattern outside the nails ({spill:.1%} of the background)")
    return not issues, issues


BOTTOM_RATIO = 1.25  # good images (real NB/GPT batches) score <= 1.13, swapped/copied rows >= 3.7


def _nail_feats(a: np.ndarray, bg: np.ndarray, n: dict) -> tuple[np.ndarray, np.ndarray]:
    """Pattern (nail cropped tight, 16x32) + colour histogram of the nail pixels: survives a few px of drift."""
    pad = 12
    c = a[max(0, n["y0"] - pad):n["y1"] + pad, max(0, n["x0"] - pad):n["x1"] + pad]
    m = np.abs(c - bg).sum(2) > 30
    ys, xs = np.where(m)
    if len(xs) > 50:
        c, m = c[ys.min():ys.max() + 1, xs.min():xs.max() + 1], m[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    g = np.asarray(Image.fromarray(c.astype(np.uint8)).resize((16, 32), Image.BILINEAR), np.float32).ravel() / 255
    px = c[m] if m.sum() > 50 else c.reshape(-1, 3)
    h = np.histogramdd(px, bins=(4, 4, 4), range=((0, 256),) * 3)[0].ravel()
    return g, h / max(h.sum(), 1.0)


def bottom_check(png: bytes, key: str, order: list[int]) -> bool:
    """Code check: the bottom row shows the top designs in ``order`` (bottom j = top order[j]).

    Compares the whole row at once: the asked permutation must cost about as little as the best of all 120
    permutations. Look-alike nails (3 plain ones) swap freely; a copied or shuffled row costs several times more.
    """
    import itertools

    if any(order[j] == j for j in range(5)):
        return False
    a = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"), np.float32)
    bg = np.median(a[:30, :30].reshape(-1, 3), 0)
    tpl = template(key)
    tops = sorted([x for x in tpl["nails"] if x["row"] == "top"], key=lambda x: x["x0"])
    bots = sorted([x for x in tpl["nails"] if x["row"] == "bottom"], key=lambda x: x["x0"])
    tf = [_nail_feats(a, bg, n) for n in tops]
    bf = [_nail_feats(a, bg, n) for n in bots]
    d = np.array([[float(np.abs(b[0] - t[0]).mean() + 0.5 * np.abs(b[1] - t[1]).sum()) for t in tf] for b in bf])
    best = min(sum(d[j, p[j]] for j in range(5)) for p in itertools.permutations(range(5)))
    asked = sum(d[j, order[j]] for j in range(5))
    return bool(asked <= best * BOTTOM_RATIO + 1e-6)  # plain bool: the QA result is saved as JSON


async def qa_check(job: dict, mid: str) -> dict:
    from flowboard.services.llm.registry import run_llm

    try:
        main = (await kd._input_paths(job))[:1]
        p = await ps._media_path(mid)
        if not main or p is None:
            return {"pass": True, "skipped": "no image"}
        form = job["form"]
        bottom_ok = await asyncio.to_thread(bottom_check, p.read_bytes(), job["template"],
                                            form_order(form))
        edge_ok, edge_issues = await asyncio.to_thread(edge_check, p.read_bytes(), job["template"])
        text = await run_llm("vision", "Check photo 2 against photo 1.", system_prompt=_QA.format(
            theme=job.get("theme", ""), pal=", ".join(x["hex"] for x in form["palette"]),
            shape=template(job["template"])["shape"], length=template(job["template"])["length"],
            emap=_map_text(form) or "none", plan=_plan_text(form)),
            attachments=main + [str(p.resolve())], timeout=180.0)
        m = re.search(r"\{.*\}", text or "", re.S)
        d = json.loads(m.group(0)) if m else {}
        oks = {k: bool(d.get(k, True)) for k in ("layout_ok", "theme_ok", "clean_ok")}
        try:
            score = float(d.get("score") or 0)
        except (TypeError, ValueError):
            score = 0.0
        issues = [str(x)[:200] for x in (d.get("issues") or []) if str(x).strip()][:6]
        counts, extra = [], []
        rows = d.get("nails") if isinstance(d.get("nails"), list) else []
        for i in range(5):
            r = rows[i] if i < len(rows) and isinstance(rows[i], dict) else {}
            try:
                oc, nc = int(r.get("orig_count") or 0), int(r.get("new_count") or 0)
            except (TypeError, ValueError):
                oc, nc = 0, 0
            plan = orig_count(form["nails"][i])
            limit = max(oc, plan)
            counts.append({"finger": FINGERS[i], "orig": oc, "plan": plan, "new": nc})
            plain = not form["nails"][i].get("elements") and oc == 0
            if nc > limit or (plain and nc > 0):
                what = str(r.get("added") or "").strip()[:120]
                extra.append(f"{FINGERS[i]}: remove the added {what or 'elements'} - the original has "
                             + ("no motif on this nail, keep it plain (base only)" if plain else f"only {limit}"))
        count_ok = not extra
        if not bottom_ok:
            issues.append("bottom row wrong - " + _bottom_text(form).strip())
        issues = edge_issues + issues
        from flowboard.services import llm_queue

        return {"pass": all(oks.values()) and count_ok and bottom_ok and edge_ok and score >= 7, "score": score, **oks,
                "edge_ok": edge_ok,
                "source": llm_queue.SOURCE.get(),
                "count_ok": count_ok, "bottom_ok": bottom_ok, "counts": counts, "issues": (extra + issues)[:8]}
    except Exception as exc:  # noqa: BLE001
        logger.warning("theme qa failed: %s", exc)
        return {"pass": True, "skipped": str(exc)[:120]}


def _qa_note(qa: dict) -> str:
    if qa.get("skipped"):
        return "chưa tự chấm được"
    bad = [lbl for k, lbl in (("count_ok", "thêm element"), ("layout_ok", "bố cục"), ("theme_ok", "chủ đề"),
                              ("clean_ok", "độ sạch"), ("edge_ok", "mép móng"), ("bottom_ok", "hàng dưới"))
           if not qa.get(k, True)]
    src = f" · AI chấm: {qa['source']}" if qa.get("source") else ""
    return f"tự chấm {qa.get('score', 0):g}/10" + (f" (lỗi: {', '.join(bad)})" if bad else " đạt") + src


MAX_RETRY = 2  # Owner 11/12: self-check fails -> regenerate, at most 2 times


def _better(a: dict, b: dict) -> bool:
    """True when QA ``a`` beats ``b`` (pass first, then fewer rule breaks, then score)."""
    def key(q):
        return (bool(q.get("pass")), bool(q.get("count_ok", True)), bool(q.get("layout_ok", True)),
                float(q.get("score") or 0))
    return key(a) > key(b)


async def _run_variant(job_id: str, v: str) -> None:
    kd._CUR.set((job_id, v))
    try:
        job = job_for(kd.load(job_id), v)
        if not job.get("form"):
            raise RuntimeError("chưa có thiết kế (chờ AI đọc ảnh xong)")
        mid, used, note, extra = await _make(job_id, job, v, "")
        await kd._set_var(job_id, v, step="AI tự chấm (số element từng móng, bố cục, chủ đề, hàng dưới)")
        qa = await qa_check(job, mid)
        tries = []
        for k in range(MAX_RETRY):
            if qa.get("pass"):
                break
            tries.append(qa)
            fix = "; ".join(qa.get("issues") or []) or "keep the original layout of every nail, add nothing"
            await kd._set_var(job_id, v, step=f"Tự chấm trượt ({_qa_note(qa)}) — tạo lại lần {k + 1}/{MAX_RETRY}",
                              qa_first=tries[0])
            await asyncio.sleep(random.uniform(30, 60))  # space image requests 30-60 s (Flow anti-abuse)
            try:
                mid2, used2, note2, extra2 = await _make(job_id, job_for(kd.load(job_id), v), v, fix)
                await kd._set_var(job_id, v, step=f"AI tự chấm lần {k + 2}")
                qa2 = await qa_check(job, mid2)
                if _better(qa2, qa):
                    mid, used, note, extra, qa = mid2, used2, note2 + f" · tạo lại {k + 1} lần sau tự chấm", extra2, qa2
            except Exception as exc:  # noqa: BLE001
                logger.warning("theme retry %s/%s failed: %s", job_id, v, exc)
                break
        note = f"{note} · {_qa_note(qa)}"

        def f(j):
            kd._push_result(j, v, mid, used, note)
            j["variants"][v].update(extra, qa=qa, qa_tries=tries)
        await kd._update(job_id, f)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.exception("theme variant %s/%s", job_id, v)
        await kd._set_var(job_id, v, status="failed", step="Lỗi", error=kd._friendly(str(exc)))


def generate(job_id: str, variants: list[str], model: Optional[str] = None) -> dict:
    job = kd.load(job_id)
    if job.get("mode") != "theme":
        raise ValueError("phiên này không phải Redesign theo chủ đề")
    if not job.get("form"):
        raise ValueError("Chờ AI đọc ảnh xong rồi mới tạo")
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
    """Startup: re-run what a deploy cut off (the template edit is cheap to redo; never lose the job)."""
    n = 0
    jid = job["id"]
    if (job.get("analysis") or {}).get("status") == "running":
        kd._spawn(jid, "analyze", _analyze(jid)); n += 1
    for v, cur in (job.get("variants") or {}).items():
        if (cur or {}).get("status") != "running" or not valid_v(v):
            continue
        if str(cur.get("step", "")).startswith(("Cắt vùng", "Nano Banana 3 đang sửa vùng", "Đang xếp hàng sửa vùng")):
            cur.update(status="done" if cur.get("media_id") else "failed", step="Sửa vùng bị ngắt do deploy",
                       error="Server khởi động lại giữa lúc sửa vùng — bấm Sửa vùng lại")
            kd._save(job)
            continue
        if cur.get("rid"):
            kd._spawn(jid, v, _resume_variant(jid, v, int(cur["rid"]))); n += 1
        else:
            kd._spawn(jid, v, _run_variant(jid, v)); n += 1
    return n


async def _resume_variant(job_id: str, v: str, rid: int) -> None:
    """The image request survived the restart: wait for it, then finalize (no new request, no credit spent)."""
    try:
        raw_mid, used = await kd._wait_rid(rid, 3600)
        if split_v(v)[0] == "nb3":
            raw_mid = await kd._clean_star(raw_mid)
        p = await ps._media_path(raw_mid)
        if p is None:
            raise RuntimeError("không tải được ảnh vừa tạo")
        job = job_for(kd.load(job_id), v)
        png, info = await asyncio.to_thread(finalize, p.read_bytes(), job["template"],
                                        form_order(job.get("form") or {}))
        mid = ps._save_local_media(png)
        if split_v(v)[0] == "gpt":
            used = kd.gpt_label(used)

        def f(j):
            kd._push_result(j, v, mid, used, "Vẽ lên khuôn (nối lại sau khi server khởi động lại)")
            j["variants"][v].update(raw_media_id=raw_mid, fit=info)
        await kd._update(job_id, f)
    except Exception as exc:  # noqa: BLE001
        await kd._set_var(job_id, v, status="failed", step="Lỗi", error=kd._friendly(str(exc)))
