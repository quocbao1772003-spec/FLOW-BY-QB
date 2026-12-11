"""Bảng màu Redesign theo chủ đề — Owner 11/12 v3.

Owner chê lô Ersa v2: 3 mẫu đều dập khuôn đúng 3 bảng màu đỏ / nâu / tím. Luật mới:
  * mỗi phương án 1 bảng màu RIÊNG, không trùng phương án khác trong cùng mẫu VÀ giữa các mẫu cùng lô;
  * bảng màu theo ý nghĩa chủ đề con, đa dạng (pastel, neon, đen-trắng, xanh, cam đào, nude, bạc...).

Cách làm:
  1. ``plan_palettes``: AI lập trước bảng màu HEX cho cả lô (n mẫu x 3 phương án), code đo khoảng cách màu
     (CIEDE2000) giữa mọi cặp bảng màu, trùng thì bắt AI đổi; còn trùng thì thay bằng bảng màu dự phòng của code;
  2. phân tích từng mẫu nhận 3 bảng màu của mình + danh sách bảng màu đã dùng trong lô (``palette_issues``);
  3. QA ảnh (``image_palette_check``): màu móng trong ảnh phải gần bảng màu của chính phương án hơn mọi bảng
     màu khác của mẫu / lô.
"""
from __future__ import annotations

import json
import logging
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

import numpy as np

logger = logging.getLogger(__name__)

SAME_PAL = 7.0    # mean nearest key-colour ΔE00 below this = the same palette (v2 red/brown/purple repeats: 1-7)
SAME_MAIN = 12.0  # main colours closer than this = the same colour family (v2 repeats: 0-4)
LIB_PATH = Path(__file__).resolve().parents[1] / "assets" / "palettes" / "wearable_gel_palettes.json"
MIN_WEAR = 4  # Owner 11/12: wearability first - palettes below this only when nothing else is left


# ── colour math ───────────────────────────────────────────────────────────

def clean_hex(h: Any) -> Optional[str]:
    s = str(h or "").strip()
    return "#" + s.lstrip("#").upper() if re.fullmatch(r"#?[0-9a-fA-F]{6}", s) else None


def rgb_to_lab(rgb: np.ndarray) -> np.ndarray:
    """sRGB 0-255 (..., 3) -> CIELab D65."""
    c = np.asarray(rgb, np.float64) / 255.0
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92)
    m = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750],
                  [0.0193339, 0.1191920, 0.9503041]])
    xyz = c @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 216 / 24389, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def hex_lab(hexes: list[str]) -> np.ndarray:
    return rgb_to_lab(np.array([[int(h[i:i + 2], 16) for i in (1, 3, 5)] for h in hexes], np.float64))


def de2000(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """CIEDE2000 between Lab arrays (broadcasting)."""
    L1, a1, b1 = a[..., 0], a[..., 1], a[..., 2]
    L2, a2, b2 = b[..., 0], b[..., 1], b[..., 2]
    C1, C2 = np.hypot(a1, b1), np.hypot(a2, b2)
    Cm = (C1 + C2) / 2
    G = 0.5 * (1 - np.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)))
    a1p, a2p = (1 + G) * a1, (1 + G) * a2
    C1p, C2p = np.hypot(a1p, b1), np.hypot(a2p, b2)
    h1p = np.degrees(np.arctan2(b1, a1p)) % 360
    h2p = np.degrees(np.arctan2(b2, a2p)) % 360
    dLp, dCp = L2 - L1, C2p - C1p
    dh = h2p - h1p
    dh = np.where(dh > 180, dh - 360, np.where(dh < -180, dh + 360, dh))
    dh = np.where(C1p * C2p == 0, 0, dh)
    dHp = 2 * np.sqrt(C1p * C2p) * np.sin(np.radians(dh / 2))
    Lpm, Cpm = (L1 + L2) / 2, (C1p + C2p) / 2
    hs = h1p + h2p
    hpm = np.where(C1p * C2p == 0, hs,
                   np.where(np.abs(h1p - h2p) <= 180, hs / 2, np.where(hs < 360, (hs + 360) / 2, (hs - 360) / 2)))
    T = (1 - 0.17 * np.cos(np.radians(hpm - 30)) + 0.24 * np.cos(np.radians(2 * hpm))
         + 0.32 * np.cos(np.radians(3 * hpm + 6)) - 0.20 * np.cos(np.radians(4 * hpm - 63)))
    dth = 30 * np.exp(-(((hpm - 275) / 25) ** 2))
    Rc = 2 * np.sqrt(Cpm ** 7 / (Cpm ** 7 + 25 ** 7))
    Sl = 1 + 0.015 * (Lpm - 50) ** 2 / np.sqrt(20 + (Lpm - 50) ** 2)
    Sc, Sh = 1 + 0.045 * Cpm, 1 + 0.015 * Cpm * T
    Rt = -np.sin(np.radians(2 * dth)) * Rc
    return np.sqrt((dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh))


def hexes_of(pal: Any) -> list[str]:
    """[{'hex': ..}, ..] | ['#..', ..] | {'hexes': [..]} -> clean hex list (palette order kept, first = main)."""
    if isinstance(pal, dict):
        pal = pal.get("hexes") or pal.get("palette") or []
    out: list[str] = []
    for p in pal or []:
        h = clean_hex(p.get("hex") if isinstance(p, dict) else p)
        if h and h not in out:
            out.append(h)
    return out


def key_colours(p: list[str]) -> list[str]:
    """The colours that make a palette: almost every palette carries a white / cream / clear, which would make
    all of them look alike - drop those near-whites (keep them only when nothing else is left), max 3."""
    if not p:
        return []
    lab = hex_lab(p)
    acc = accent_hexes()
    keep = [h for h, (L, a, b) in zip(p, lab) if not (L > 88 and (a * a + b * b) ** 0.5 < 14) and h not in acc]
    return (keep or p)[:3]


def palette_dist(p: list[str], q: list[str]) -> float:
    """Symmetric mean nearest-colour ΔE00 between the key colours of two palettes (0 = same colours)."""
    p, q = key_colours(p), key_colours(q)
    if not p or not q:
        return 100.0
    d = de2000(hex_lab(p)[:, None, :], hex_lab(q)[None, :, :])
    return float((d.min(1).mean() + d.min(0).mean()) / 2)


def main_dist(p: list[str], q: list[str]) -> float:
    if not p or not q:
        return 100.0
    return float(de2000(hex_lab(p[:1])[0], hex_lab(q[:1])[0]))


def too_close(p: list[str], q: list[str]) -> Optional[str]:
    """Why two palettes count as the same, or None."""
    d = palette_dist(p, q)
    if d < SAME_PAL:
        return f"same colours (ΔE {d:.0f} < {SAME_PAL:.0f})"
    m = main_dist(p, q)
    if m < SAME_MAIN:
        return f"same main colour {p[0]} ~ {q[0]} (ΔE {m:.0f})"
    return None


def palette_issues(options: list[dict], plan: Optional[list] = None, avoid: Optional[list] = None) -> list[str]:
    """Code check of the AI options (Owner 11/12 v3): the 3 palettes differ from each other, from every palette
    already used in the lot (``avoid``) and, when the lot planned them, follow the assigned palettes."""
    issues: list[str] = []
    pals = [hexes_of(o.get("palette")) for o in options[:3]]
    for k, p in enumerate(pals):
        if len(p) < 3:
            issues.append(f"option {k + 1}: palette needs 4-5 HEX colours")
    for x in range(len(pals)):
        for y in range(x + 1, len(pals)):
            why = too_close(pals[x], pals[y])
            if why:
                issues.append(f"options {x + 1} and {y + 1} have the same palette ({why}) - give each sub-theme "
                              "its own colour family")
    plan_h = [hexes_of(p) for p in (plan or [])]
    if plan_h:
        for k, p in enumerate(pals):
            if k < len(plan_h) and palette_dist(p, plan_h[k]) >= SAME_PAL:
                issues.append(f"option {k + 1}: use the assigned palette {', '.join(plan_h[k])} (first = main)")
    else:
        for k, p in enumerate(pals):
            for a in avoid or []:
                ah = hexes_of(a)
                why = too_close(p, ah)
                if why:
                    lbl = (a.get("label") if isinstance(a, dict) else "") or "another design of this lot"
                    issues.append(f"option {k + 1}: palette repeats {lbl} {', '.join(ah[:5])} ({why}) - pick "
                                  "another colour family")
                    break
    return issues[:6]


# ── lot plan ──────────────────────────────────────────────────────────────

@lru_cache(maxsize=1)
def library() -> dict:
    """Shared wearable gel palette library (Owner 11/12): real best-selling US gel shades, curated palettes with
    occasion / age / wearability tags. Also read by the Valentine 2027 plan (docs/palettes/)."""
    try:
        return json.loads(LIB_PATH.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        logger.warning("palette library unreadable: %s", exc)
        return {"colors": [], "palettes": []}


@lru_cache(maxsize=1)
def accent_hexes() -> frozenset:
    return frozenset(c["hex"] for c in library().get("colors", []) if c.get("brand") == "accent")


OCCASION_WORDS = {
    "valentine": ("valentine", "love", "galentine", "tình nhân", "tình yêu"),
    "holiday": ("christmas", "xmas", "holiday", "noel", "giáng sinh", "new year", "năm mới", "tết", "lunar"),
    "winter": ("winter", "mùa đông", "christmas", "holiday", "noel", "giáng sinh", "snow"),
    "spring": ("spring", "mùa xuân", "easter", "summer", "mùa hè"),
    "bridal": ("bridal", "wedding", "cưới", "bride"),
}


def occasions_of(theme: str) -> set[str]:
    t = (theme or "").lower()
    return {k for k, ws in OCCASION_WORDS.items() if any(w in t for w in ws)}


def ranked(theme: str = "") -> list[dict]:
    """Library palettes, most useful first: wearability, then fit with the theme's occasion."""
    occ = occasions_of(theme)
    pals = list(library().get("palettes", []))
    return sorted(pals, key=lambda p: (-(p.get("wear") or 0) - (1.5 if occ & set(p.get("occasions") or []) else 0)
                                       - (0.5 if "everyday" in (p.get("occasions") or []) else 0), p["id"]))


def lib_entry(p: dict) -> dict:
    return {"id": p["id"], "sub_theme_vi": p.get("name_vi", ""), "sub_theme": p.get("name", ""),
            "family_vi": p.get("family", ""), "hexes": list(p["hexes"]), "wear": p.get("wear"),
            "occasions": p.get("occasions"), "ages": p.get("ages"), "uses_vi": p.get("uses_vi", ""),
            "colors": p.get("colors")}


def by_id(pid: str) -> Optional[dict]:
    return next((p for p in library().get("palettes", []) if p["id"] == pid), None)


def wear_of(hexes: list[str]) -> Optional[int]:
    """Wearability (1-5) of a palette = the library palette it is (None when not from the library)."""
    for p in library().get("palettes", []):
        if palette_dist(hexes, p["hexes"]) < 1 and main_dist(hexes, p["hexes"]) < 1:
            return p.get("wear")
    return None


# kept for tests / old callers: the library as (name, hexes), most wearable first
FALLBACK = [(p.get("name_vi", p["id"]), list(p["hexes"])) for p in ranked()]

_PLAN = (
    "You are the colour director of Handora Nails (press-on nails). Customers: women in the US, Canada, Australia "
    "and Europe, every age (20s to 50+), who wear their nails to WORK and going out. A batch redesigns {n} different "
    "nail designs for the collection theme \"{theme}\"; every design gets 3 options = 3 sub-themes (mini stories) of "
    "the theme. Choose the {total} palettes of the WHOLE batch now, in order: design 1 options 1-3, design 2 options "
    "1-3, ...\n"
    "Owner rules (11/12): (1) pick ONLY palettes from the wearable library below (real best-selling gel shades) - "
    "high wearability first (wear 5 > 4; wear 3 at most once in the batch), fitting the occasion; never strange "
    "hard-to-wear colours (neon, garish brights, colours with no link to the theme); (2) NO palette may repeat in "
    "the batch and no two may share a main colour family; (3) inside one design the 3 options should feel different "
    "(e.g. one classic, one soft / nude, one deep or modern); (4) every palette gets a sub-theme that MEANS it.\n"
    "LIBRARY (id | name | family | occasions | ages | wear | hex, first = main):\n{lib}\n"
    "{fix}"
    "Reply JSON only: {{\"palettes\": [{total} x {{\"design\": <1..{n}>, \"option\": <1..3>, \"id\": \"<library id>\", "
    "\"sub_theme_vi\": \"<chủ đề con, tiếng Việt ngắn>\", \"sub_theme\": \"<English, short>\"}}]}}"
)


def lot_issues(pals: list[dict]) -> list[str]:
    out: list[str] = []
    hs = [hexes_of(p) for p in pals]
    for x in range(len(hs)):
        for y in range(x + 1, len(hs)):
            why = too_close(hs[x], hs[y])
            if why:
                out.append(f"palette {x + 1} ({pals[x].get('id') or pals[x].get('sub_theme') or ''}) and palette "
                           f"{y + 1} ({pals[y].get('id') or pals[y].get('sub_theme') or ''}): {why}")
    return out


def repair(pals: list[dict], total: int, theme: str = "") -> list[dict]:
    """Drop repeats (later one loses) and fill the gaps from the library (most wearable first). A lot bigger than
    the library's distinct families may repeat a palette between designs, never inside one design (3 options)."""
    keep: list[Optional[dict]] = []
    for p in pals[:total]:
        h = hexes_of(p)
        ok = len(h) >= 3 and not any(k is not None and too_close(h, hexes_of(k)) for k in keep)
        keep.append(p if ok else None)
    keep += [None] * max(0, total - len(keep))
    lib = [lib_entry(p) for p in ranked(theme)]
    for i in range(total):
        if keep[i] is not None:
            continue
        same_design = [k for j, k in enumerate(keep) if k is not None and j // 3 == i // 3]
        pick = next((c for c in lib if not any(k is not None and too_close(c["hexes"], hexes_of(k)) for k in keep)),
                    None)
        if pick is None:  # the library is exhausted: allow a repeat across designs only
            pick = next((c for c in lib if not any(too_close(c["hexes"], hexes_of(k)) for k in same_design)), lib[0]
                        if lib else None)
            if pick is not None:
                pick = {**pick, "repeat_across_designs": True}
        keep[i] = {**pick, "fallback": True} if pick is not None else None
    return [k for k in keep if k is not None]


def _norm(d: Any) -> list[dict]:
    raw = d.get("palettes") if isinstance(d, dict) else None
    out = []
    for p in raw if isinstance(raw, list) else []:
        if not isinstance(p, dict):
            continue
        lp = by_id(str(p.get("id") or "").strip())
        if lp is None:  # not from the library -> dropped (Owner 11/12: library only)
            out.append({"id": "", "hexes": [], "sub_theme": str(p.get("sub_theme") or "")[:80]})
            continue
        e = lib_entry(lp)
        e["sub_theme_vi"] = str(p.get("sub_theme_vi") or e["sub_theme_vi"])[:80]
        e["sub_theme"] = str(p.get("sub_theme") or e["sub_theme"])[:80]
        out.append(e)
    return out


def _lib_text(theme: str) -> str:
    return "\n".join(f"{p['id']} | {p.get('name')} | {p.get('family')} | {','.join(p.get('occasions') or [])} | "
                     f"{','.join(p.get('ages') or [])} | {p.get('wear')} | {', '.join(p['hexes'])}"
                     for p in ranked(theme))


async def plan_palettes(theme: str, n_designs: int) -> dict:
    """AI picks 3 library palettes per design for the whole lot, checked by ΔE00 -> {"palettes", "issues", ...}."""
    from flowboard.services import llm_queue
    from flowboard.services.llm.registry import run_llm

    total = max(1, n_designs) * 3
    best: Optional[tuple[list[dict], list[str]]] = None
    fix = ""
    for _ in range(3):
        try:
            text = await run_llm("planner", "Pick the batch palettes from the library.", system_prompt=_PLAN.format(
                n=n_designs, total=total, theme=theme, lib=_lib_text(theme), fix=fix), timeout=240.0)
            m = re.search(r"\{.*\}", text or "", re.S)
            pals = _norm(json.loads(m.group(0))) if m else []
        except Exception as exc:  # noqa: BLE001
            logger.warning("palette plan failed: %s", exc)
            continue
        iss = [f"palette {k + 1}: id not in the library" for k, p in enumerate(pals) if not p.get("id")]
        iss += lot_issues([p for p in pals if p.get("id")])
        iss += [f"need {total} palettes, got {len(pals)}"] if len(pals) < total else []
        if best is None or len(iss) < len(best[1]):
            best = (pals, iss)
        if not iss:
            break
        fix = "FIX the previous choice: " + "; ".join(iss[:10]) + ".\n"
    pals, iss = best or ([], ["AI không chọn được bảng màu"])
    final = repair(pals[:total], total, theme)
    return {"palettes": final, "ai_issues": iss[:10], "issues": lot_issues(final),
            "source": llm_queue.SOURCE.get()}


# ── image QA ──────────────────────────────────────────────────────────────

def image_palette_check(rgb: np.ndarray, nail_mask: np.ndarray, own: list[str],
                        others: list[tuple[str, list[str]]]) -> tuple[bool, dict]:
    """The nail colours of the image (mask pixels) must sit closer to the option's own palette than to any other
    palette of the design / lot. Distance = pixel-weighted mean ΔE00 to the nearest palette colour."""
    px = rgb[nail_mask.astype(bool)]
    if len(px) < 200 or not own:
        return True, {"skipped": "no nail pixels"}
    rng = np.random.default_rng(0)
    px = px[rng.choice(len(px), size=min(len(px), 6000), replace=False)]
    lab = rgb_to_lab(px.astype(np.float64))

    def dist(h: list[str]) -> float:
        return float(de2000(lab[:, None, :], hex_lab(h)[None, :, :]).min(1).mean())

    d_own = dist(own)
    near = sorted(((dist(h), lbl) for lbl, h in others if h), key=lambda x: x[0])
    ok = not near or d_own <= near[0][0]
    info = {"own": round(d_own, 1)}
    if near:
        info.update(closest=near[0][1], closest_d=round(near[0][0], 1))
    return bool(ok), info
