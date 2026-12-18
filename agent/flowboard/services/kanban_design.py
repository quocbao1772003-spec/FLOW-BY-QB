"""Kanban "Thẻ mới" mode 2 — "Tạo ảnh mẫu" (Owner 10/12/2026).

The user picks a collection, drops up to 5 nail photos (photo 1 = the MAIN layout that stays fixed,
photos 2-5 = inspiration to borrow nails / elements from) and the AI:

1. ``analyze``: vision reads every photo + the collection and fills an editable form — shape, length,
   palette (hex), style, per-nail technique for both rows and which photo each nail comes from;
2. ``generate``: three white-background 2×5 trays from the same form
   (a) Nano Banana 3 on Google Flow (refs = the photos; the worker rotates Flow accounts on quota),
   (b) GPT Image through the Codex queue (ChatGPT subscription — never the paid OpenAI image API),
   (c) a Clawzy render: Claude turns the form into renderer parameters and the headless Clawzy engine
       (tools/clawzy-render: nail-engine outlines + nail-finish SkSL gels via canvaskit-wasm) draws it;
3. ``realer``: the Clawzy render goes to Nano Banana 3 as the reference to look hand-painted / real;
4. ``edit``: region edit of any result (box + request) — crop, Nano Banana 3, paste back only the box
   (same safe path as "Sửa móng này": Flow's RPC has no mask input);
5. the chosen image becomes the white photo of a normal photo-set card (routes/kanban.create_photoset).

State: one JSON file per job under ``<storage>/kanban_design/`` so a restart keeps the results.
"""
from __future__ import annotations

import asyncio
import contextvars
import io
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any, Optional

from flowboard.config import STORAGE_DIR
from flowboard.db import get_session
from flowboard.db.models import Request
from flowboard.services import kanban as kb
from flowboard.services import kanban_photoset as ps
from flowboard.services import model_pick as mp
from flowboard.services import users

logger = logging.getLogger(__name__)

JOBS_DIR = STORAGE_DIR / "kanban_design"
VARIANTS = ("nb3", "gpt", "clawzy", "real")
VARIANT_LABEL = {"nb3": "Nano Banana 3", "gpt": "ChatGPT (Codex)", "clawzy": "Đồ hoạ Clawzy",
                 "real": "Clawzy → Làm thật hơn"}
GPT_MODEL = os.getenv("FLOWBOARD_DESIGN_GPT_MODEL", "OPENAI:gpt-image-2.6-sunburst")
TECHNIQUES = ("solid", "french", "ombre", "cateye", "chrome", "glitter", "shimmer", "pattern", "dots", "lines",
              "hand-painted", "3d", "matte")
LENGTHS = ("short", "medium", "long", "xl")
MAX_INPUTS = 5
_RENDER = Path(os.getenv("FLOWBOARD_CLAWZY_RENDER") or
               Path(__file__).resolve().parents[3] / "tools" / "clawzy-render" / "app-dist" / "clawzy-app.cjs")

_CUR: "contextvars.ContextVar[Optional[tuple[str, str]]]" = contextvars.ContextVar("kd_cur", default=None)
_TASKS: dict[str, asyncio.Task] = {}   # "<job>:<variant>" -> running task (in this process)
_LOCKS: dict[str, asyncio.Lock] = {}


# ── job store ─────────────────────────────────────────────────────────────

def _path(job_id: str) -> Path:
    if not re.fullmatch(r"[a-z0-9]{8,24}", job_id or ""):
        raise KeyError(job_id)
    return JOBS_DIR / f"{job_id}.json"


def load(job_id: str) -> dict:
    p = _path(job_id)
    if not p.exists():
        raise KeyError(job_id)
    return json.loads(p.read_text(encoding="utf-8"))


def _save(job: dict) -> dict:
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    job["updated_at"] = kb.iso(kb.now())
    tmp = _path(job["id"]).with_suffix(".tmp")
    tmp.write_text(json.dumps(job, ensure_ascii=False), encoding="utf-8")
    tmp.replace(_path(job["id"]))
    return job


def _lock(job_id: str) -> asyncio.Lock:
    return _LOCKS.setdefault(job_id, asyncio.Lock())


async def _update(job_id: str, fn) -> dict:
    async with _lock(job_id):
        job = load(job_id)
        fn(job)
        return _save(job)


def _set_var(job_id: str, v: str, **kw):
    async def go():
        def f(job):
            cur = dict(job["variants"].get(v) or {})
            cur.update(kw, at=kb.iso(kb.now()))
            job["variants"][v] = cur
        return await _update(job_id, f)
    return go()


def view(job: dict) -> dict:
    """Job as the UI sees it; a 'running' step whose task died with a restart shows as failed."""
    out = json.loads(json.dumps(job))
    keys = ["analyze"] + list(dict.fromkeys(list(VARIANTS) + list((out.get("variants") or {}).keys())))
    for k in keys:
        cur = out["variants"].get(k) if k != "analyze" else out.get("analysis")
        if cur and cur.get("status") == "running" and f"{job['id']}:{k}" not in _TASKS:
            cur["status"], cur["step"] = "failed", "Bị ngắt do server khởi động lại — bấm Tạo lại"
    return out


def create(media_ids: list[str], collection_key: str, collection_name: str) -> dict:
    jid = secrets.token_hex(6)
    job = {"id": jid, "created_at": kb.iso(kb.now()), "user_id": users.current_user_id.get(),
           "collection": {"key": collection_key.strip().upper(), "name": collection_name.strip()},
           "inputs": media_ids[:MAX_INPUTS], "form": None, "analysis": {"status": "running", "step": "AI đang xem ảnh"},
           "variants": {}}
    _save(job)
    _spawn(jid, "analyze", _analyze(jid))
    return job


def _spawn(job_id: str, key: str, coro) -> None:
    name = f"{job_id}:{key}"
    old = _TASKS.get(name)
    if old and not old.done():
        old.cancel()
    uid = users.current_user_id.get()

    async def run():
        token = users.current_user_id.set(uid)
        try:
            await coro
        finally:
            users.current_user_id.reset(token)
            if _TASKS.get(name) is task:
                _TASKS.pop(name, None)

    task = asyncio.get_event_loop().create_task(run(), name=f"kanban-design-{name}")
    _TASKS[name] = task


# ── 1. analysis → form ────────────────────────────────────────────────────

_ANALYZE_SYSTEM = (
    "You are a senior press-on nail designer for the shop Handora Nails. You receive {n} nail photo(s), in this "
    "order. The FIRST photo is the MAIN design. It decides the PALETTE and the LAYOUT of the new set. The other "
    "photos are INSPIRATION: they may only lend 1-2 MOTIFS (e.g. a heart, a star, a bow), never their colours.\n"
    "Target collection: {coll} (only a mood hint; it never changes the main photo's palette).\n"
    "The product is a flat-lay tray of 10 press-on nails on a pure white background, 2 rows x 5 (each row: thumb, "
    "index, middle, ring, pinky from left to right), cuticle at the top, pointed free edge at the bottom.\n"
    "Study the main photo nail by nail: base colour and finish (cream, jelly/sheer, shimmer, cat-eye, chrome, "
    "glitter, matte), French tip (classic / deep / v-tip / slanted, colour), ombre (direction), dots (size, how "
    "many, spacing), lines, hand-painted art (what and where), 3D charms.\n"
    "Reply with JSON only, no prose:\n"
    '{{"shape": "almond|square|coffin|stiletto|oval|round", "length": "short|medium|long|xl", '
    '"style_vi": "<phong cách, 1 câu tiếng Việt>", '
    '"palette": [{{"hex": "#RRGGBB", "name": "<English colour name>"}}] (3-4 colours, ALL sampled from the MAIN '
    'photo: its main base colour, its nude/sheer base, its accent/dot colour, optionally one deeper or lighter '
    'shade of the main colour), '
    '"motifs": [{{"photo": <inspiration photo number>, "motif": "<English, e.g. small puffy heart>", '
    '"color": "#RRGGBB" (a palette colour it is repainted in)}}] (0-2 items), '
    '"sources": [{{"photo": 1, "take_vi": "<lấy gì từ ảnh này, tiếng Việt>"}}] (one per photo), '
    '"top": [5 nails], "bottom": [5 nails], "summary_vi": "<tóm tắt bộ mới, tiếng Việt>"}}\n'
    'Each nail: {{"technique": "{tech}", "colors": ["#RRGGBB", ...] (ONLY palette hex codes), '
    '"source": <photo number the idea comes from>, "desc": "<English, 10-30 words: base + every element and where '
    'it sits on the nail using cuticle / mid-nail / free edge / left / right>"}}.\n'
    "RULES (Owner 10/12 - the last sets were ugly: messy random dots, red + baby pink + nude + gold mixed up):\n"
    "1. PALETTE LOCK: every nail uses only the 3-4 palette colours taken from the main photo. Never bring a colour "
    "from an inspiration photo (no baby pink, no gold, no lilac unless the main photo has it). One nude tone for "
    "every nude nail. Colours bright, clean and saturated, never muddy or greyed; no pink-to-purple gradient.\n"
    "2. LAYOUT: read both rows of the main photo position by position (top 1-5, bottom 1-5). Each position keeps "
    "the main photo's idea for that spot (where the French / dots / bow / cat-eye / accent nail sits), so the set "
    "still reads like the main photo at a glance. Both rows mirror the main photo's structure.\n"
    "3. INSPIRATION: take at most 2 motifs from the inspiration photos, repaint them in a palette colour, and put "
    "them on at most 2-3 accent positions (replacing an accent of the main photo, not a calm nail). Each motif is "
    "used on at most 2 nails in the whole set and only once per row.\n"
    "4. REPEATED PATTERNS ARE EVEN: dots are all the same size, evenly spaced on a neat grid or one row following "
    "the nail curve (e.g. 3-6 dots, never scattered at random), never touching or cut by the nail edge; stripes "
    "parallel with equal gaps. Write the count and arrangement in desc (e.g. 'five equal small white dots in two "
    "staggered rows on the mid-nail').\n"
    "5. RHYTHM: per row alternate calm and accent - calm (solid / French) - accent - calm - accent - calm style; "
    "each row has at least 3 different designs, never two identical neighbours, never one idea twice in a row; "
    "dots on at most 4 of the 10 nails; one hero (bow / 3D charm) per row at most.\n"
    "6. Bottom row: same 5 designs family as the top row but shuffled (never the same design in the same column), "
    "unless the main photo's bottom row is different - then follow it.\n"
    "7. No 'AI look': no perfectly identical painted flowers, no drop shadows, no glow, no gradient haze."
)


def _clean_hex(h: Any) -> Optional[str]:
    s = str(h or "").strip()
    if re.fullmatch(r"#?[0-9a-fA-F]{6}", s):
        return "#" + s.lstrip("#").upper()
    return None


def _rgb(h: str) -> tuple[int, int, int]:
    return int(h[1:3], 16), int(h[3:5], 16), int(h[5:7], 16)


def snap_to_palette(h: str, pal: list[str]) -> str:
    """Owner 10/12: every nail colour must be one of the main photo's palette colours."""
    if not pal or h in pal:
        return h
    r, g, b = _rgb(h)
    return min(pal, key=lambda p: (lambda q: (q[0] - r) ** 2 * 2 + (q[1] - g) ** 2 * 4 + (q[2] - b) ** 2 * 3)(_rgb(p)))


def _norm_nail(n: Any, n_inputs: int) -> dict:
    n = n if isinstance(n, dict) else {}
    tech = str(n.get("technique") or "solid").strip().lower()
    if tech not in TECHNIQUES:
        tech = "solid"
    cols = [c for c in (_clean_hex(x) for x in (n.get("colors") or [])) if c][:4]
    try:
        src = int(n.get("source") or 1)
    except (TypeError, ValueError):
        src = 1
    return {"technique": tech, "colors": cols or ["#F2D4CF"], "source": max(1, min(n_inputs, src)),
            "desc": re.sub(r"\s+", " ", str(n.get("desc") or "")).strip()[:300]}


def normalize_form(d: dict, n_inputs: int) -> dict:
    shape = str(d.get("shape") or "almond").strip().lower()
    length = str(d.get("length") or "medium").strip().lower()
    pal = []
    for p in d.get("palette") or []:
        h = _clean_hex(p.get("hex") if isinstance(p, dict) else p)
        if h and h not in [x["hex"] for x in pal]:
            pal.append({"hex": h, "name": str((p.get("name") if isinstance(p, dict) else "") or "")[:40]})
    pal = pal[:4]  # 3-4 colours from the main photo (Owner 10/12)
    hexes = [x["hex"] for x in pal]
    rows = {}
    for row in ("top", "bottom"):
        v = d.get(row) if isinstance(d.get(row), list) else []
        v = [_norm_nail(x, n_inputs) for x in v[:5]]
        while len(v) < 5:
            v.append(dict(v[-1]) if v else _norm_nail({}, n_inputs))
        for n in v:
            n["colors"] = list(dict.fromkeys(snap_to_palette(c, hexes) for c in n["colors"]))
        rows[row] = v
    srcs = []
    for s0 in d.get("sources") or []:
        if isinstance(s0, dict):
            try:
                ph = max(1, min(n_inputs, int(s0.get("photo") or 1)))
            except (TypeError, ValueError):
                continue
            srcs.append({"photo": ph, "take_vi": str(s0.get("take_vi") or "")[:300]})
    motifs = []
    for m0 in (d.get("motifs") or [])[:2]:
        if isinstance(m0, dict) and str(m0.get("motif") or "").strip():
            c = _clean_hex(m0.get("color"))
            motifs.append({"motif": str(m0["motif"]).strip()[:80],
                           "color": snap_to_palette(c, hexes) if c else (hexes[0] if hexes else "#FFFFFF")})
    return {"shape": shape if shape in ps.SHAPES else "almond", "length": length if length in LENGTHS else "medium",
            "style_vi": str(d.get("style_vi") or "")[:300], "palette": pal, "sources": srcs, "motifs": motifs,
            "top": rows["top"], "bottom": rows["bottom"], "summary_vi": str(d.get("summary_vi") or "")[:400]}


async def _input_paths(job: dict) -> list[str]:
    out = []
    for mid in job["inputs"]:
        p = await ps._media_path(mid)
        if p is not None:
            out.append(str(p.resolve()))
    return out


async def _analyze(job_id: str) -> None:
    from flowboard.services.llm.registry import run_llm

    try:
        job = load(job_id)
        paths = await _input_paths(job)
        if not paths:
            raise RuntimeError("không đọc được ảnh đã tải lên")
        coll = job["collection"]
        sysp = _ANALYZE_SYSTEM.format(n=len(paths), coll=f"{coll['name'] or coll['key']} ({coll['key']})",
                                      tech="|".join(TECHNIQUES))
        form = None
        last = ""
        for _ in range(2):
            try:
                text = await run_llm("vision", "Analyse the photos and fill the JSON form.", system_prompt=sysp,
                                     attachments=paths, timeout=240.0)
                m = re.search(r"\{.*\}", text or "", re.S)
                if m:
                    form = normalize_form(json.loads(m.group(0)), len(paths))
                    break
                last = "AI không trả JSON"
            except Exception as exc:  # noqa: BLE001
                last = str(exc)[:200]
                logger.warning("design analyze failed: %s", exc)
        if form is None:
            raise RuntimeError(last or "AI không phân tích được ảnh")

        def f(j):
            j["form"] = form
            j["analysis"] = {"status": "done", "step": "AI đã điền form", "at": kb.iso(kb.now())}
        await _update(job_id, f)
    except Exception as exc:  # noqa: BLE001
        logger.exception("design analyze")

        def f(j):
            j["analysis"] = {"status": "failed", "step": f"Lỗi: {str(exc)[:200]}", "at": kb.iso(kb.now())}
        await _update(job_id, f)


def reanalyze(job_id: str) -> dict:
    job = load(job_id)
    job["analysis"] = {"status": "running", "step": "AI đang xem ảnh"}
    _save(job)
    _spawn(job_id, "analyze", _analyze(job_id))
    return job


async def save_form(job_id: str, form: dict) -> dict:
    job = load(job_id)
    nf = normalize_form(form, len(job["inputs"]))

    def f(j):
        j["form"] = nf
    return await _update(job_id, f)


# ── prompts ───────────────────────────────────────────────────────────────

FINGERS = ("thumb", "index", "middle", "ring", "pinky")
WHITE_RULES = (
    "Pure white seamless background (#FFFFFF), even soft studio light from above, absolutely no grey shadow or "
    "reflection under or around the nails, no props, no hands, no text, no logo, no watermark. Clean bright true "
    "colours (no pink-to-purple gradient cast, no colour haze). Every nail is a separate press-on nail lying flat, "
    "seen straight from above."
)
LAYOUT = (
    "Product flat-lay of exactly 10 press-on nails in 2 neat rows of 5, centred, filling about 85% of the width of "
    "a square image with even gaps. In each row from left to right: thumb (widest), index, middle, ring, pinky "
    "(narrowest). On EVERY nail the cuticle end (wide, rounded) is at the TOP and the pointed free edge at the "
    "BOTTOM - no nail is upside down or rotated, including the two thumbs."
)


def _nail_line(i: int, n: dict) -> str:
    return f"{FINGERS[i]}: {n['technique']} — {n['desc'] or ', '.join(n['colors'])} (colours {', '.join(n['colors'])})"


DESIGN_RULES = (
    "Design rules: use ONLY the exact palette colours listed, nothing else (no extra pink, gold, lilac or nude "
    "tones; every nude nail is the same nude). Colours bright, clean and saturated, never muddy, greyed or hazy. "
    "Repeated dots are all exactly the same size and evenly spaced in a neat grid or a row following the nail "
    "curve, never scattered at random, never touching or cut by the nail edge; stripes parallel with equal gaps. "
    "Calm solid / French nails alternate with accent nails. Hand-painted motifs look hand-made but tidy; no drop "
    "shadow, no glow, no gradient haze."
)


def design_prompt(form: dict, coll: dict, n_inputs: int, fix: str = "") -> str:
    pal = ", ".join(f"{p['hex']}{(' ' + p['name']) if p['name'] else ''}" for p in form["palette"]) or "as in the photos"
    rows = []
    for row, label in (("top", "Top row"), ("bottom", "Bottom row")):
        rows.append(f"{label}: " + "; ".join(_nail_line(i, n) for i, n in enumerate(form[row])) + ".")
    # Owner 10/12: only the main photo goes to the model as a reference (inspiration photos made it copy
    # their colours); inspiration motifs are described in words, repainted in the palette.
    refs = "The reference photo is the MAIN design: keep its layout, technique placement, colours and nail-art style. "
    motifs = form.get("motifs") or []
    if motifs:
        refs += ("New motifs to add exactly where the nail list says, painted only in the given palette colour: "
                 + "; ".join(f"{m['motif']} in {m['color']}" for m in motifs) + ". ")
    return (
        f"{LAYOUT} {refs}Shape: {form['shape']}, length: {form['length']}. "
        f"Collection: {coll.get('name') or coll.get('key')}. Style: {form.get('style_vi') or ''}. "
        f"Exact palette (only these colours): {pal}. " + " ".join(rows) + " " + DESIGN_RULES + " "
        "Real gel polish look: smooth glossy top coat with natural highlights, crisp hand-painted line work. "
        + (f"FIX from the previous attempt: {fix} " if fix else "") + WHITE_RULES)


REALER_PROMPT = (
    "Turn this flat rendered nail-tray image into a real product photograph of handmade gel press-on nails. Keep the "
    "exact layout: the same 10 nails in the same 2 rows of 5, same order, same shape and length, same position "
    "and size of every nail, same colours and the same design on every nail - change nothing in the design. Make "
    "it look real and hand-made: brush strokes and line work like gel painted by hand (slightly imperfect, not "
    "vector-perfect), motifs and dots a little less uniform, realistic gel thickness, natural glossy top coat with "
    "true-to-life studio highlights and reflections. The cuticle end stays at the top and the pointed free edge "
    "at the bottom of every nail. " + WHITE_RULES)


# ── Flow / Codex requests ─────────────────────────────────────────────────

async def _request(rtype: str, params: dict, timeout_s: int = 1500) -> tuple[str, str]:
    """Queue one image request on the worker and wait. -> (media id, model label)."""
    from flowboard.worker.processor import get_worker

    uid = users.current_user_id.get()
    if uid is not None:
        params["_user_id"] = uid
    with get_session() as s:
        req = Request(node_id=None, type=rtype, params=params, status="queued")
        s.add(req)
        s.commit()
        s.refresh(req)
        rid = req.id
    get_worker().enqueue(rid)
    cur = _CUR.get()
    if cur:  # remember the request so a restart can wait on it instead of losing the result
        await _set_var(cur[0], cur[1], rid=rid)
    return await _wait_rid(rid, timeout_s, str(params.get("image_model") or ""))


API_LABEL = "API OpenAI (dự phòng)"
API_MAIN_LABEL = "GPT Image (API OpenAI)"
CODEX_LABEL = "GPT Image (Codex · gói ChatGPT)"


def gpt_label(used: str) -> str:
    """Model line of a GPT result: the API fallback label survives, an 'OPENAI:' model id means the Codex queue."""
    return used if used and not used.startswith("OPENAI:") else CODEX_LABEL


async def watch_gpt(job_id: str, v: str = "gpt") -> None:
    """While the GPT request runs: show on the card whether it waits for the ChatGPT plan or already runs on
    the paid API fallback (Owner 11/12: the card said 'hàng đợi Codex' while the plan was out until 15/12)."""
    from flowboard.services import codex_image as ci

    shown = ""
    while True:
        await asyncio.sleep(5)
        try:
            rid = (load(job_id)["variants"].get(v) or {}).get("rid")
            if not rid:
                continue
            with get_session() as s:
                r = s.get(Request, int(rid))
                cx = dict((r.result or {}).get("codex") or {}) if r else {}
            fb = ci.fallback_state()
            if ci.backend() == "api" and not cx:
                # Owner 11/12 tối: API key is the main path (parallel, no gap); Codex only as backup.
                step, model = "ChatGPT đang vẽ qua API OpenAI (song song)", API_MAIN_LABEL
            elif fb.get("active"):
                step, model = "Gói ChatGPT hết lượt → đang vẽ qua API OpenAI (dự phòng)", API_LABEL
            elif cx.get("error_kind") == "quota" or fb.get("sub_exhausted"):
                why = ("tạm dừng dự phòng API" if fb.get("paused") else
                       "API lỗi: " + str(fb.get("api_error") or "")[:60] if fb.get("api_error") else
                       "chưa có key API" if not fb.get("has_key") else "dự phòng API đang tắt")
                step, model = f"Gói ChatGPT hết lượt tới {str(fb.get('quota_until') or '')[:16]} — {why}", CODEX_LABEL
            else:
                step, model = "ChatGPT đang vẽ (hàng đợi Codex · gói ChatGPT)", CODEX_LABEL
            if step != shown:
                await _set_var(job_id, v, step=step, model=model)
                shown = step
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            pass


async def _wait_rid(rid: int, timeout_s: int = 1500, model: str = "") -> tuple[str, str]:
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
            if res.get("via") == "api_fallback":  # ChatGPT plan out -> paid API (Owner 11/12): say so on the card
                return mids[0], API_LABEL
            if res.get("via") == "api":  # Owner 11/12 tối: API key = main path
                return mids[0], API_MAIN_LABEL
            if res.get("via") == "codex_backup":
                return mids[0], CODEX_LABEL + " · API lỗi → Codex dự phòng"
            label = ps.model_label(used) if used else str(res.get("image_model_used") or res.get("model") or model)
            return mids[0], label + (f" · {res['model_note']}" if res.get("model_note") else "")
        if st in ("failed", "timeout", "canceled"):
            raise RuntimeError(f"{st}: {(err or '')[:300]}")
        if time.time() - t0 > timeout_s:
            raise RuntimeError("timeout")


async def _clean_star(mid: str) -> str:
    """Remove the Gemini ✦ badge (kanban_finish) and store the clean PNG."""
    from flowboard.services import kanban_finish as fin

    p = await ps._media_path(mid)
    if p is None:
        return mid
    try:
        png, note = await asyncio.to_thread(fin.clean, p.read_bytes(), 0.10)
        # Owner 10/12: the faint ✦ of a white tray is often not at the fixed spot -> also clear the plain white
        # bottom-right corner (never a nail pixel).
        png2, note2 = await asyncio.to_thread(fin.clean_white_corner, png)
        return ps._save_local_media(png2) if (note.startswith("xoá") or note2.startswith("xoá")) else mid
    except Exception:  # noqa: BLE001
        return mid


def _friendly(err: str) -> str:
    e = str(err)
    if "OPENAI" in e.upper() or "CODEX" in e.upper():
        return e[:300]
    return kb.friendly_error(e)


def _job_pick() -> str:
    """Model the user picked for the running job (Owner 11/12 model picker); 'auto' when none."""
    cur = _CUR.get()
    if not cur:
        return mp.AUTO
    try:
        return mp.norm(load(cur[0]).get("model_pick"))
    except Exception:  # noqa: BLE001
        return mp.AUTO


async def _flow_image(prompt: str, refs: list[str], source: Optional[str] = None,
                      pick: Optional[str] = None) -> tuple[str, str]:
    pick = mp.norm(pick) if pick else _job_pick()
    params: dict[str, Any] = {
        "prompt": ps.safe_prompt(prompt), "ref_media_ids": refs, "aspect_ratio": "IMAGE_ASPECT_RATIO_SQUARE",
        "image_model": ps.MODEL, **ps.NB3_PARAMS,
    }
    if source:
        params["source_media_id"] = source
    params = mp.apply(params, pick)
    ladder = ((0, ps.MODEL),) + ps.UNSAFE_LADDER
    if pick != mp.AUTO:  # a hand-picked model never silently becomes another one
        ladder = tuple((lv, params["image_model"]) for lv, _ in ladder)
    last: Optional[Exception] = None
    for level, mdl in ladder:
        params["prompt"], params["image_model"] = ps.safe_prompt(prompt, level), mdl
        if mdl != ps.MODEL:
            params.pop("thinking_level", None)
        try:
            raw, used = await _request("edit_image" if source else "gen_image", dict(params),
                                       timeout_s=3600 if pick == mp.GPT else 1500)
            if pick == mp.GPT:
                return raw, gpt_label(used)
            return await _clean_star(raw), used
        except RuntimeError as exc:
            if not ps.is_unsafe(str(exc)):
                raise
            last = exc
    raise RuntimeError(f"UNSAFE_ALL: {last}")


# ── self check (Owner 10/12): vision QA before showing, one automatic retry ──

_QA_SYSTEM = (
    "You are the strict QA of a press-on nail shop. Photo 1 is the MAIN design the new set must follow; photo 2 "
    "is the generated new set (10 nails, 2 rows x 5). Intended palette: {pal}. Intended NEW motifs taken from the "
    "inspiration photos (allowed on purpose, never report them as an error, keep them): {motifs}. Check:\n"
    "palette_ok: photo 2 uses only the intended palette colours (no extra pink / gold / lilac / second nude), "
    "colours clean and bright, not muddy.\n"
    "dots_ok: repeated dots / stripes are even (same size, even spacing, neat grid or row), not scattered at random, "
    "not touching the nail edge. true if there are no dots.\n"
    "layout_ok: 2 neat rows of 5, thumb..pinky sizes, cuticle at top; the set reads like the main photo (same "
    "structure per position), each row has >=3 different designs, no two identical neighbours, no motif overused.\n"
    "motif_ok: every intended new motif above is visible on 1-3 nails, in a palette colour (true if none intended); "
    "the set must not be a plain copy of photo 1.\n"
    "real_ok: looks like real glossy gel press-on nails, not a flat cartoon / vector drawing, no drop shadow; "
    "no star / sparkle mark or logo in the background.\n"
    "Reply JSON only: {{\"score\": 0-10, \"palette_ok\": bool, \"dots_ok\": bool, \"layout_ok\": bool, \"motif_ok\": bool, "
    "\"real_ok\": bool, \"issues\": [\"<short English fix instruction>\", ...]}}"
)


async def qa_check(job: dict, mid: str) -> dict:
    """Score one result against the main photo. Fail-open (QA error -> pass)."""
    from flowboard.services.llm.registry import run_llm

    try:
        main = (await _input_paths(job))[:1]
        p = await ps._media_path(mid)
        if not main or p is None:
            return {"pass": True, "skipped": "no image"}
        pal = ", ".join(x["hex"] for x in job["form"].get("palette") or []) or "as in photo 1"
        text = await run_llm("vision", "Check photo 2 against photo 1.", system_prompt=_QA_SYSTEM.format(
                                 pal=pal, motifs="; ".join(f"{m['motif']} ({m['color']})"
                                                           for m in job["form"].get("motifs") or []) or "none"),
                             attachments=main + [str(p.resolve())], timeout=180.0)
        m = re.search(r"\{.*\}", text or "", re.S)
        d = json.loads(m.group(0)) if m else {}
        oks = {k: bool(d.get(k, True)) for k in ("palette_ok", "dots_ok", "layout_ok", "motif_ok", "real_ok")}
        try:
            score = float(d.get("score") or 0)
        except (TypeError, ValueError):
            score = 0.0
        issues = [str(x)[:200] for x in (d.get("issues") or []) if str(x).strip()][:6]
        return {"pass": all(oks.values()) and score >= 7, "score": score, **oks, "issues": issues}
    except Exception as exc:  # noqa: BLE001
        logger.warning("design qa failed: %s", exc)
        return {"pass": True, "skipped": str(exc)[:120]}


def _qa_note(qa: dict) -> str:
    if qa.get("skipped"):
        return "chưa tự chấm được"
    bad = [lbl for k, lbl in (("palette_ok", "màu"), ("dots_ok", "chấm bi"), ("layout_ok", "bố cục"),
                              ("motif_ok", "hoạ tiết cảm hứng"), ("real_ok", "độ thật")) if not qa.get(k, True)]
    return f"tự chấm {qa.get('score', 0):g}/10" + (f" (lỗi: {', '.join(bad)})" if bad else " đạt")


def realer_prompt(form: Optional[dict] = None) -> str:
    pal = ", ".join(x["hex"] for x in (form or {}).get("palette") or [])
    return REALER_PROMPT + (f" Keep exactly these colours and no others: {pal}." if pal else "") + \
        (" Dots stay the same size and evenly spaced as in the render, and every dot sits fully inside the nail"
         " (move any dot that touches or is cut by the nail edge inward). Cat-eye nails become a smooth deep"
         " magnetic cat-eye shimmer in the palette colour with one soft light band, not coarse glitter. Flat"
         " cartoon bows / stickers become real glossy 3D gel charms of the same colour and place.")


# ── 2. generation ─────────────────────────────────────────────────────────

def _push_result(job: dict, v: str, mid: str, model: str, note: str) -> None:
    cur = dict(job["variants"].get(v) or {})
    hist = list(cur.get("history") or [])
    hist.append({"media_id": mid, "model": model, "note": note, "at": kb.iso(kb.now())})
    cur.update(status="done", step="Xong", media_id=mid, model=model, history=hist[-20:], at=kb.iso(kb.now()))
    cur.pop("error", None)
    job["variants"][v] = cur


async def _make(job_id: str, job: dict, v: str, fix: str) -> tuple[str, str, str, dict]:
    """One attempt of variant ``v`` -> (media id, model, note, extra fields)."""
    form, coll = job["form"], job["collection"]
    main = list(job["inputs"])[:1]
    if v == "nb3":
        await _set_var(job_id, v, status="running", step="Nano Banana 3 đang tạo (Flow)", rid=None)
        mid, used = await _flow_image(design_prompt(form, coll, len(job["inputs"]), fix), main)
        return mid, used, "Tạo từ form", {}
    if v == "gpt":
        await _set_var(job_id, v, status="running", step="Đang xếp hàng Codex (gói ChatGPT)", rid=None)
        params = {"prompt": design_prompt(form, coll, len(job["inputs"]), fix), "ref_media_ids": main,
                  "aspect_ratio": "IMAGE_ASPECT_RATIO_SQUARE", "image_model": GPT_MODEL, "quality": "high",
                  "background": "opaque"}
        watch = asyncio.get_event_loop().create_task(watch_gpt(job_id, v))
        try:
            mid, used = await _request("gen_image", params, timeout_s=3600)
        finally:
            watch.cancel()
        return mid, gpt_label(used), "Tạo từ form", {}
    if v == "clawzy":
        await _set_var(job_id, v, status="running", step="Claude đang chỉnh tham số Clawzy")
        spec = await clawzy_spec(job, fix)
        await _set_var(job_id, v, step="Engine Clawzy đang vẽ", spec=spec)
        flat = await clawzy_render(spec)
        # Owner 10/12: the flat render looks like a cartoon -> it is only the reference; the shown result is the
        # Nano Banana 3 "real gel" pass on top of it. Flow down -> fall back to the flat render.
        await _set_var(job_id, v, step="Nano Banana 3 làm thật bản Clawzy", flat_media_id=flat, rid=None)
        try:
            mid, used = await _flow_image(realer_prompt(form), [flat])
            return mid, f"Clawzy + {used}", "Clawzy làm khung, Nano Banana 3 làm thật", {"flat_media_id": flat}
        except Exception as exc:  # noqa: BLE001
            logger.warning("clawzy realer failed, showing the flat render: %s", exc)
            return flat, "Clawzy engine (canvaskit)", f"Bản phẳng (chưa làm thật được: {_friendly(str(exc))[:80]})", \
                {"flat_media_id": flat}
    if v == "real":
        src = ((job["variants"].get("clawzy") or {}).get("flat_media_id")
               or (job["variants"].get("clawzy") or {}).get("media_id"))
        if not src:
            raise RuntimeError("chưa có bản đồ hoạ Clawzy")
        await _set_var(job_id, v, status="running", step="Nano Banana 3 đang làm thật hơn", source=src, rid=None)
        mid, used = await _flow_image(realer_prompt(form), [src])
        return mid, used, "Ảnh Clawzy làm tham chiếu", {}
    raise RuntimeError(f"bản không hợp lệ: {v}")


async def _run_variant(job_id: str, v: str) -> None:
    _CUR.set((job_id, v))
    try:
        job = load(job_id)
        if not job.get("form"):
            raise RuntimeError("chưa có form (chờ AI phân tích xong)")
        mid, used, note, extra = await _make(job_id, job, v, "")
        await _set_var(job_id, v, step="AI tự chấm (màu, chấm bi, bố cục)")
        qa = await qa_check(job, mid)
        if not qa.get("pass"):
            # Owner 10/12: failed self-check -> regenerate once with the issues as fixes, keep the better one.
            fix = "; ".join(qa.get("issues") or []) or "follow the palette and make the dots even"
            await _set_var(job_id, v, step=f"Tự chấm trượt ({_qa_note(qa)}) — tạo lại 1 lần", qa_first=qa)
            try:
                mid2, used2, note2, extra2 = await _make(job_id, load(job_id), v, fix)
                await _set_var(job_id, v, step="AI tự chấm lần 2")
                qa2 = await qa_check(job, mid2)
                if qa2.get("pass") or float(qa2.get("score") or 0) >= float(qa.get("score") or 0):
                    mid, used, note, extra, qa = mid2, used2, note2 + " · tạo lại sau tự chấm", extra2, qa2
            except Exception as exc:  # noqa: BLE001
                logger.warning("design retry %s/%s failed: %s", job_id, v, exc)
        note = f"{note} · {_qa_note(qa)}"

        def f(j):
            _push_result(j, v, mid, used, note)
            j["variants"][v].update(extra, qa=qa)
        await _update(job_id, f)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.exception("design variant %s/%s", job_id, v)
        await _set_var(job_id, v, status="failed", step="Lỗi", error=_friendly(str(exc)))


def pick_variants(job: dict, variants: list[str], model: Optional[str]) -> list[str]:
    """Store the picked model on the job; GPT pick -> only the GPT variant, a Flow model -> no GPT variant."""
    k = mp.norm(model)
    job["model_pick"] = k
    if k == mp.AUTO:
        return variants
    swap = {"nb3": "gpt"} if k == mp.GPT else {"gpt": "nb3"}
    out: list[str] = []
    for v in variants:
        base, sep, suf = v.partition("_")  # batch option variants: nb3_1 <-> gpt_1
        v = swap.get(base, base) + sep + suf
        if v not in out:
            out.append(v)
    return out


def generate(job_id: str, variants: list[str], model: Optional[str] = None) -> dict:
    job = load(job_id)
    if not job.get("form"):
        raise ValueError("Chờ AI phân tích xong (hoặc điền form) rồi mới Gen")
    variants = pick_variants(job, variants, model)
    for v in variants:
        if v not in VARIANTS:
            raise ValueError(f"bản không hợp lệ: {v}")
        if v == "real" and not ((job["variants"].get("clawzy") or {}).get("flat_media_id")
                                or (job["variants"].get("clawzy") or {}).get("media_id")):
            raise ValueError("Chưa có bản đồ hoạ Clawzy để làm thật hơn")
        cur = dict(job["variants"].get(v) or {})
        cur.update(status="running", step="Đang xếp hàng", at=kb.iso(kb.now()))
        cur.pop("error", None)
        job["variants"][v] = cur
    _save(job)
    for v in variants:
        _spawn(job_id, v, _run_variant(job_id, v))
    return job


# ── Clawzy: Claude directs, the engine renders ────────────────────────────

_SPEC_SYSTEM = (
    "You design a 10-nail set INSIDE the Clawzy nail-studio app, exactly as a real user would with the app's own "
    "tools and limits. Use ONLY the palette colours of the form (plus white for dots); dots always on the grid, "
    "small (1-2 mm), density 3-5, never scattered. Reply with JSON only:\n"
    '{"top": [5 nails], "bottom": [5 nails]}  (thumb..pinky).\n'
    "Nail = {\n"
    ' "base": {"hex": "#RRGGBB", "group": "cream|matte|jelly|cateye|chrome|glitter|shimmer|metallic|holographic"},\n'
    ' "french"?: {"style": "classic|deep|micro|vtip|slanted|reverse|double|floating", "depth": 0-100 (slider inside '
    "the style's real range), \"curve\"?: 0-100, \"angle\"?: -45..45 (slanted only), \"hex\", \"group\"},\n"
    ' "ombre"?: {"style": "tipFade|reverse|babyBoomer|vertical|center", "position": 0.1-0.9, "blend": 0.1-1, "hex"},\n'
    ' "dots"?: {"size": 1-4 (mm dotting tool), "density": 1-10, "zone": "all|tip|body" (tip/body only with a '
    'french), "grid"?: bool, "hex", "group": "cream|matte"},\n'
    ' "pattern"?: {"id": one of PATTERNS, "colors": [one hex per slot of the pattern], "scope": "all|french"},\n'
    ' "charms"?: [{"id": one of CHARMS, "x": -1..1 (left..right), "y": 0..1 (cuticle..free edge), '
    '"size": "s|m|l"}] (3D gems / pearls / studs / bows, max 3 per nail),\n'
    ' "stickers"?: [{"id": one of STICKERS, "x", "y", "mm": 3-8, "colorize"?: "#RRGGBB"}] (flat printed art, max 2)\n'
    "}\n"
    "PATTERNS (id:slots): {patterns}.\nCHARMS: {charms}.\nSTICKERS: {stickers}.\n"
    "Follow the design form nail by nail: same position, same technique and the same elements in the same place "
    "as each desc says. Never add an element the desc does not name (no extra dots), never drop one: map 3D stars "
    "/ pearls / crystals / bows to the nearest charm or sticker (a pastel puffy star = a star sticker colorized "
    "with the palette colour), lace to a lace pattern.\n"
    "Every colour snaps to the nearest gel of the app catalog in that finish group, so give the palette hex. "
    "Ombré always uses the base's finish group. chrome = real mirror chrome only (a pastel glazed / pearl look = "
    "shimmer or jelly); cateye only for a medium or dark magnetic colour. Classic french = depth 30-70; keep the "
    "tip in proportion, never a half-nail block unless the photo shows a deep french. The app has no free-hand "
    "brush art: use the closest pattern, charm or sticker, or leave the base. Use only palette colours. Bright clean colours, no pink-purple "
    "AI gradient."
)

_PATTERNS_FALLBACK = "pat-lace-floral:2 pat-lace-rose:2 pat-polka:1 pat-polka-mini:1 pat-stripes:2 pat-gingham:2"
_SHAPE_MAP = {"oval": "round"}


_CATALOG: dict = {}


def _app_catalog() -> dict:
    """Valid choices of the Clawzy app (patterns, French bounds...), read once from the bundled engine."""
    if not _CATALOG:
        try:
            r = subprocess.run([_node(), str(_RENDER), "--catalog"], capture_output=True, timeout=120,
                               cwd=str(_RENDER.parent.parent))
            _CATALOG.update(json.loads(r.stdout.decode() or "{}"))
        except Exception as exc:  # noqa: BLE001
            logger.warning("clawzy catalog failed: %s", exc)
    return _CATALOG


def _spec_fallback(form: dict) -> dict:
    def one(n: dict) -> dict:
        c = n["colors"] + n["colors"][:1]
        t = n["technique"]
        out: dict[str, Any] = {"base": {"hex": c[0], "group": "cream"}}
        if t == "french":
            out = {"base": {"hex": "#F6DDD6", "group": "jelly"}, "french": {"style": "classic", "depth": 50, "hex": c[0]}}
        elif t == "ombre":
            out = {"base": {"hex": "#F6DDD6"}, "ombre": {"style": "tipFade", "position": 0.5, "blend": 0.6, "hex": c[0]}}
        elif t in ("cateye", "chrome", "glitter", "shimmer"):
            pale = sum(int(c[0][i:i + 2], 16) for i in (1, 3, 5)) > 540
            out["base"]["group"] = "shimmer" if (pale and t in ("cateye", "chrome")) else t
        elif t == "matte":
            out["base"]["group"] = "matte"
        elif t == "dots":
            out["dots"] = {"size": 1.5, "density": 5, "hex": c[1] if len(c) > 1 else "#FFFFFF"}
        elif t == "lines":
            out["pattern"] = {"id": "pat-pinstripe", "colors": [c[1]]}
        return out
    return {"top": [one(n) for n in form["top"]], "bottom": [one(n) for n in form["bottom"]]}


def _tidy_spec(spec: dict, form: dict) -> dict:
    """Owner 10/12: palette lock + even dots in the Clawzy spec too."""
    pal = [x["hex"] for x in form.get("palette") or []]

    def fix(o: Any) -> Any:
        if isinstance(o, dict):
            o = {k: fix(v) for k, v in o.items()}
            for k in ("hex", "colorize"):
                h = _clean_hex(o.get(k))
                if h and pal:
                    o[k] = snap_to_palette(h, pal + ["#FFFFFF"])
            if isinstance(o.get("colors"), list):
                o["colors"] = [snap_to_palette(c, pal + ["#FFFFFF"]) if _clean_hex(c) and pal else c
                               for c in (_clean_hex(x) or x for x in o["colors"])]
            return o
        if isinstance(o, list):
            return [fix(x) for x in o]
        return o
    spec = fix(spec)
    for row in ("top", "bottom"):
        for n in spec.get(row) or []:
            d = n.get("dots") if isinstance(n, dict) else None
            if isinstance(d, dict):
                d["grid"] = True
                d["size"] = min(max(float(d.get("size") or 1.5), 1.0), 2.5)
                d["density"] = min(max(int(d.get("density") or 4), 2), 5)
    return spec


async def clawzy_spec(job: dict, fix: str = "") -> dict:
    from flowboard.services.llm.registry import run_llm

    form = job["form"]
    paths = (await _input_paths(job))[:1]
    cat = await asyncio.to_thread(_app_catalog)
    pats = " ".join(f"{p['id']}:{p['slots']}" for p in cat.get("patterns") or []) or _PATTERNS_FALLBACK
    spec = None
    try:
        text = await run_llm("vision", "Design form:\n" + json.dumps(form, ensure_ascii=False)
                             + (f"\nFIX from the previous attempt: {fix}" if fix else ""),
                             system_prompt=_SPEC_SYSTEM.replace("{patterns}", pats)
                             .replace("{charms}", " ".join(cat.get("charms") or []) or "dc-pearl-white dc-gem-round-crystal")
                             .replace("{stickers}", " ".join(cat.get("stickers") or []) or "st-star-gold st-bow-pink"),
                             attachments=paths or None, timeout=180.0)
        m = re.search(r"\{.*\}", text or "", re.S)
        d = json.loads(m.group(0)) if m else {}
        if isinstance(d.get("top"), list) and isinstance(d.get("bottom"), list) and d["top"] and d["bottom"]:
            spec = {"top": d["top"][:5], "bottom": d["bottom"][:5]}
    except Exception as exc:  # noqa: BLE001
        logger.warning("clawzy spec via Claude failed: %s", exc)
    if spec is None:
        spec = _spec_fallback(form)
    spec = _tidy_spec(spec, form)
    spec.update(shape=_SHAPE_MAP.get(form["shape"], form["shape"]), length=form["length"], size="M", size_px=1600,
                name=f"flowboard {job.get('id', '')}")
    return spec


def _node() -> str:
    return shutil.which("node") or "node"


async def clawzy_render(spec: dict) -> str:
    """Run the headless Clawzy renderer -> local media id of the PNG."""
    from flowboard.services import media as media_service

    if not _RENDER.exists():
        raise RuntimeError(f"thiếu engine Clawzy ({_RENDER})")
    try:  # 2Brain rules §5: heavy render waits for free RAM (fail-open; only on the main PC)
        import sys
        sys.path.insert(0, r"C:\ProgramData\handora-ram")
        import ram_guard as _rg  # type: ignore
        await asyncio.to_thread(_rg.wait, 1.0, "flowboard-clawzy")
    except Exception:  # noqa: BLE001
        pass
    out = media_service.MEDIA_CACHE_DIR / f"clawzy-{secrets.token_hex(6)}.png"
    body = json.dumps({**spec, "out": str(out)}).encode()

    def go():
        return subprocess.run([_node(), str(_RENDER)], input=body, capture_output=True, timeout=420,
                              cwd=str(_RENDER.parent.parent))
    r = await asyncio.to_thread(go)
    try:
        res = json.loads((r.stdout or b"{}").decode().strip().splitlines()[-1])
    except (ValueError, IndexError):
        res = {}
    if r.returncode != 0 or not res.get("ok") or not out.exists():
        raise RuntimeError("Clawzy render lỗi: " + str(res.get("error") or r.stderr.decode(errors="ignore")[-300:]))
    raw = out.read_bytes()
    out.unlink(missing_ok=True)
    return ps._save_local_media(raw, "image/png")


# ── region edit (Nano Banana 3, only the box changes) ─────────────────────

def edit_prompt(req: str) -> str:
    return ("Edit this close-up crop of a white-background flat-lay of press-on nails. Change ONLY what is in the "
            f"centre of the crop as asked: {req.strip()[:400]}. Keep every other nail, the nail shapes, the white "
            "background and the lighting exactly as they are; keep the cuticle end at the top and the pointed free "
            "edge at the bottom; real glossy gel look, no shadow, no text, no watermark.")


async def _run_edit(job_id: str, v: str, box: dict, req: str, model: Optional[str] = None) -> None:
    from PIL import Image

    from flowboard.services import kanban_fixnail as fx

    try:
        job = load(job_id)
        src = (job["variants"].get(v) or {}).get("media_id")
        p = await ps._media_path(src) if src else None
        if p is None:
            raise RuntimeError("chưa có ảnh để sửa")
        await _set_var(job_id, v, status="running", step="Cắt vùng chọn")
        orig = p.read_bytes()
        w, h = Image.open(io.BytesIO(orig)).size
        sel, ctx = fx.crop_box(w, h, box)
        crop = Image.open(io.BytesIO(orig)).convert("RGB").crop(ctx)
        if crop.width < 1024:
            crop = crop.resize((1024, 1024), Image.LANCZOS)
        buf = io.BytesIO()
        crop.save(buf, "PNG")
        crop_mid = ps._save_local_media(buf.getvalue())
        await _set_var(job_id, v, step=f"{mp.label(model) if model else 'Nano Banana 3'} đang sửa vùng")
        raw_mid, used = await _flow_image(edit_prompt(req), [], source=crop_mid, pick=model or mp.AUTO)
        rp = await ps._media_path(raw_mid)
        if rp is None:
            raise RuntimeError("không tải được ảnh sửa")
        png = await asyncio.to_thread(fx.paste_back, orig, rp.read_bytes(), sel, ctx)
        new_mid = ps._save_local_media(png)

        def f(j):
            _push_result(j, v, new_mid, used, f"Sửa vùng: {req.strip()[:120]}")
            j["variants"][v]["last_edit"] = {"before": src, "after": new_mid, "box": box, "request": req[:400]}
        await _update(job_id, f)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.exception("design region edit %s/%s", job_id, v)
        await _set_var(job_id, v, status="done" if (load(job_id)["variants"].get(v) or {}).get("media_id") else "failed",
                       step="Sửa vùng lỗi", error=_friendly(str(exc)))


def edit(job_id: str, v: str, box: dict, req: str, model: Optional[str] = None) -> dict:
    job = load(job_id)
    cur = job["variants"].get(v) or {}
    if v.partition("_")[0] not in VARIANTS or not cur.get("media_id"):
        raise ValueError("Bản này chưa có ảnh")
    if cur.get("status") == "running":
        raise ValueError("Bản này đang chạy")
    if not req.strip():
        raise ValueError("Nhập yêu cầu sửa")
    cur = dict(cur)
    cur.update(status="running", step="Đang xếp hàng sửa vùng")
    cur.pop("error", None)
    job["variants"][v] = cur
    _save(job)
    _spawn(job_id, v, _run_edit(job_id, v, box, req, model))
    return job


async def pick_history(job_id: str, v: str, idx: int) -> dict:
    def f(j):
        cur = j["variants"].get(v) or {}
        hist = cur.get("history") or []
        if not 0 <= idx < len(hist):
            raise ValueError("không có bản này")
        cur["media_id"] = hist[idx]["media_id"]
        cur["model"] = hist[idx].get("model", "")
    return await _update(job_id, f)


# ── restart: carry on with jobs a deploy cut off (Owner 03/12: deploys must not lose jobs) ──

async def _resume_variant(job_id: str, v: str, rid: int) -> None:
    try:
        mid, used = await _wait_rid(rid, 3600)
        if v in ("nb3", "real"):
            mid = await _clean_star(mid)
        if v == "gpt":
            used = gpt_label(used)

        def f(j):
            _push_result(j, v, mid, used, "Tạo từ form (nối lại sau khi server khởi động lại)")
        await _update(job_id, f)
    except Exception as exc:  # noqa: BLE001
        await _set_var(job_id, v, status="failed", step="Lỗi", error=_friendly(str(exc)))


def resume_all(max_age_h: float = 24) -> int:
    """Called at startup: analysis / Clawzy re-run, Flow / Codex requests are waited on again by id."""
    if not JOBS_DIR.exists():
        return 0
    n = 0
    for p in JOBS_DIR.glob("*.json"):
        if p.name.startswith("_"):
            continue
        try:
            if time.time() - p.stat().st_mtime > max_age_h * 3600:
                continue
            job = json.loads(p.read_text(encoding="utf-8"))
            jid = job["id"]
            if job.get("mode") == "theme":  # chế độ B "Redesign theo chủ đề" (services/kanban_theme.py)
                from flowboard.services import kanban_theme as kt
                n += kt.resume(job)
                continue
            if job.get("mode") == "toe":  # chế độ C "Móng chân matching" (services/kanban_toe.py)
                from flowboard.services import kanban_toe as kto
                n += kto.resume(job)
                continue
            if (job.get("analysis") or {}).get("status") == "running":
                _spawn(jid, "analyze", _analyze(jid)); n += 1
            for v, cur in (job.get("variants") or {}).items():
                if (cur or {}).get("status") != "running":
                    continue
                if str(cur.get("step", "")).startswith(("Cắt vùng", "Nano Banana 3 đang sửa vùng", "Đang xếp hàng sửa vùng")):
                    cur.update(status="done" if cur.get("media_id") else "failed", step="Sửa vùng bị ngắt do deploy",
                               error="Server khởi động lại giữa lúc sửa vùng — bấm Sửa vùng lại")
                    _save(job)
                elif v == "clawzy" or not cur.get("rid"):
                    _spawn(jid, v, _run_variant(jid, v)); n += 1
                else:
                    _spawn(jid, v, _resume_variant(jid, v, int(cur["rid"]))); n += 1
        except Exception:  # noqa: BLE001
            logger.exception("kanban design resume %s", p.name)
    return n
