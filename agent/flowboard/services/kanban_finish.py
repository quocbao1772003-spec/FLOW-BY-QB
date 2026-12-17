"""Clean-up of Nano Banana product photos (Owner 09/12/2026, "Thẻ mới" photo-set job).

Same steps as the hand-run scripts the Owner approved (Team-ý-tưởng-2:
scripts/lny27_finish.py + scripts/unstar_one.py):

* grey "AI" pill in the bottom-right corner -> inpaint just that pill;
* otherwise the fixed semi-transparent ✦ (2048px frame, top-left 1606,1606,
  mask ``assets/starmask2.png``) -> un-blend the white layer (alpha picked by
  minimum edge energy) and lightly inpaint the 1-2px rim. Nail/skin pixels are
  recovered, not repainted (LaMa is not used on the server).

A star is only removed when one is actually there (lesson 03/12: un-starring a
photo without a star prints a dark ghost star).
"""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

STAR_MASK = Path(__file__).resolve().parent.parent / "assets" / "starmask2.png"
STAR_XY = 1606
FRAME = 2048


def _cv():
    import cv2  # noqa: PLC0415 — heavy, only for this job
    import numpy as np  # noqa: PLC0415

    return cv2, np


def _decode(raw: bytes):
    cv2, np = _cv()
    im = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if im is None:
        raise ValueError("cannot decode image")
    if im.shape[:2] != (FRAME, FRAME):
        im = cv2.resize(im, (FRAME, FRAME), interpolation=cv2.INTER_LANCZOS4)
    return im


def _badge(im) -> Optional[tuple[int, int, int, int]]:
    """Find + inpaint the grey 'AI' pill (bottom-right). Returns its rect or None."""
    cv2, np = _cv()
    x0 = 1748
    r = im[x0:, x0:]
    bg = cv2.medianBlur(r, 61)
    m = (np.abs(r.astype(int) - bg.astype(int)).max(2) > 10).astype(np.uint8)
    n, _lab, st, _ = cv2.connectedComponentsWithStats(m)
    best = None
    for i in range(1, n):
        x, y, w, h, a = st[i]
        if (60 < w < 160 and 30 < h < 110 and 100 < x + w / 2 < 280 and 100 < y + h / 2 < 280
                and w > 1.3 * h and (best is None or a > st[best][4])):
            best = i
    if best is None:
        return None
    x, y, w, h, _a = st[best]
    mask = np.zeros(r.shape[:2], np.uint8)
    cv2.rectangle(mask, (x - 8, y - 8), (x + w + 8, y + h + 8), 255, -1)
    im[x0:, x0:] = cv2.inpaint(r.copy(), mask, 15, cv2.INPAINT_TELEA)
    return int(x), int(y), int(w), int(h)


def _has_star(im, m8) -> float:
    """Brightness of the star core minus the ring just outside it (>~10 = star)."""
    cv2, np = _cv()
    s = m8.shape[0]
    crop = im[STAR_XY:STAR_XY + s, STAR_XY:STAR_XY + s].astype(np.float32).mean(2)
    core = m8 > 200
    ring = (cv2.dilate(m8, np.ones((15, 15), np.uint8)) > 0) & ~(cv2.dilate(m8, np.ones((5, 5), np.uint8)) > 0)
    if not core.any() or not ring.any():
        return 0.0
    return float(crop[core].mean() - crop[ring].mean())


def _unstar(im, amin: float):
    cv2, np = _cv()
    m8 = cv2.imread(str(STAR_MASK), cv2.IMREAD_GRAYSCALE)
    m = m8.astype(np.float32) / 255
    s = m.shape[0]
    crop = im[STAR_XY:STAR_XY + s, STAR_XY:STAR_XY + s].astype(np.float32)

    def edge_energy(rec, ring):
        g = rec.mean(2).astype(np.float32)
        return float((np.hypot(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1)) * ring).sum() / ring.sum())

    best = None
    for blur in (0.8, 1.2, 1.6):
        tb = cv2.GaussianBlur(m, (0, 0), blur)
        ring = ((tb > .05) & (tb < .95)).astype(np.float32)
        for a_ in np.arange(amin, 0.50, 0.01):
            a = (a_ * tb)[..., None]
            e = edge_energy((crop - a * 255) / (1 - a), ring)
            if best is None or e < best[0]:
                best = (e, float(a_), blur)
    _e, a_, blur = best
    tb = cv2.GaussianBlur(m, (0, 0), blur)
    a = (a_ * tb)[..., None]
    out = im.copy()
    out[STAR_XY:STAR_XY + s, STAR_XY:STAR_XY + s] = np.clip((crop - a * 255) / (1 - a), 0, 255).astype(np.uint8)
    rim = cv2.dilate(m8, np.ones((7, 7), np.uint8)) - cv2.erode(m8, np.ones((5, 5), np.uint8))
    full = np.zeros(out.shape[:2], np.uint8)
    full[STAR_XY:STAR_XY + s, STAR_XY:STAR_XY + s] = rim
    return cv2.inpaint(out, full, 3, cv2.INPAINT_TELEA), a_


def residual_star(im) -> float:
    """>~10 = a Nano Banana ✦ is still at the fixed spot (same test as ``clean``)."""
    cv2, _np = _cv()
    m8 = cv2.imread(str(STAR_MASK), cv2.IMREAD_GRAYSCALE)
    return _has_star(im, m8) if m8 is not None else 0.0


def clean(raw: bytes, amin: float = 0.10) -> tuple[bytes, str]:
    """-> (PNG bytes 2048x2048, note). Never raises on 'nothing to clean'.

    16/12/2026: the grey-pill step used to return early, so a (false) "AI pill"
    hit on the lipstick edge of the box shot skipped the ✦ test and the star
    stayed in the photo. Pill and star are now handled independently and the
    result is re-checked; a star that survives is reported in the note
    ("CÒN ✦") so callers can refuse / flag it."""
    cv2, _np = _cv()
    dims = _raw_dims(raw)
    if dims is not None and max(dims) < MIN_RAW_EDGE:
        # 17/12/2026: a <1024px raw is Flow's noisy 512 preview (old extension, bare lh3 URL).
        # Upscaling it to 2048 only bakes the noise in -> hand it back untouched, flagged.
        return raw, f"{LOWRES_NOTE} ({dims[0]}x{dims[1]} < {MIN_RAW_EDGE}) - không làm sạch/phóng 2048"
    im = _decode(raw)
    notes = []
    rect = _badge(im)
    if rect is not None:
        notes.append(f"xoá nhãn AI {rect}")
    m8 = cv2.imread(str(STAR_MASK), cv2.IMREAD_GRAYSCALE)
    d = _has_star(im, m8) if m8 is not None else 0.0
    if m8 is not None and d > 10.0:
        im, a_ = _unstar(im, amin)
        notes.append(f"xoá dấu ✦ (A={a_:.2f}, lệch sáng {d:.1f})")
    elif rect is None:
        notes.append(f"không thấy ✦/nhãn AI (lệch sáng {d:.1f})")
    left = residual_star(im) if m8 is not None else 0.0
    if left > 10.0:
        notes.append(f"{STAR_LEFT_NOTE} (lệch sáng {left:.1f})")
    ok, buf = cv2.imencode(".png", im)
    if not ok:
        raise ValueError("encode failed")
    return buf.tobytes(), "; ".join(notes)


STAR_LEFT_NOTE = "CÒN ✦"
LOWRES_NOTE = "ẢNH THÔ NHỎ"
MIN_RAW_EDGE = 1024


def _raw_dims(raw: bytes):
    try:
        import io

        from PIL import Image

        with Image.open(io.BytesIO(raw)) as im:
            return im.size
    except Exception:  # noqa: BLE001
        return None


def to_jpg(raw: bytes, size: int, quality: int = 92) -> bytes:
    """Square JPEG at ``size`` px (SEO files: 1080 flat-lay, 1600 others)."""
    import io

    from PIL import Image

    im = Image.open(io.BytesIO(raw)).convert("RGB").resize((size, size), Image.LANCZOS)
    out = io.BytesIO()
    im.save(out, "JPEG", quality=quality)
    return out.getvalue()


def _free_star(im) -> Optional[tuple[int, int, int, int]]:
    """✦ that is not at the fixed Nano Banana spot (e.g. a white-photo sample
    the Owner drops in, any size). Looks only in the bottom-right quarter on
    plain background: white top-hat -> a lone, roughly square bright blob of
    star size -> top-hat mask + inpaint. Returns its rect or None."""
    cv2, np = _cv()
    h, w = im.shape[:2]
    y0, x0 = h // 2, w // 2
    g = cv2.cvtColor(im[y0:, x0:], cv2.COLOR_BGR2GRAY)
    k = max(31, (w // 12) | 1)
    th = cv2.morphologyEx(g, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    m = (th > 4).astype(np.uint8)
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(m)
    best = None
    for i in range(1, n):
        x, y, bw, bh, a = st[i]
        side = max(bw, bh)
        if not (w * 0.025 < side < w * 0.12 and 0.6 < bw / max(bh, 1) < 1.6):
            continue
        fill = a / float(bw * bh)
        if not (0.25 < fill < 0.75):  # four-point star, not a dot or a square
            continue
        # plain surroundings only (never touch a nail)
        pad = side // 2
        ys, ye, xs, xe = max(0, y - pad), min(g.shape[0], y + bh + pad), max(0, x - pad), min(g.shape[1], x + bw + pad)
        ring = g[ys:ye, xs:xe].astype(np.float32)
        if ring.std() > 12:
            continue
        if best is None or a > st[best][4]:
            best = i
    if best is None:
        return None
    x, y, bw, bh, _a = st[best]
    mask = np.zeros(g.shape, np.uint8)
    mask[lab == best] = 255
    mask = cv2.dilate(mask, np.ones((9, 9), np.uint8))
    im[y0:, x0:] = cv2.inpaint(im[y0:, x0:].copy(), mask, 9, cv2.INPAINT_TELEA)
    return int(x0 + x), int(y0 + y), int(bw), int(bh)


def clean_source(raw: bytes) -> tuple[bytes, str]:
    """White-photo sample (any size) -> (PNG bytes, note). Removes a ✦ / AI pill
    wherever it sits in the bottom-right quarter, keeps the original size."""
    cv2, np = _cv()
    im = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if im is None:
        raise ValueError("cannot decode image")
    rect = _free_star(im)
    note = f"xoá dấu ✦ ở {rect}" if rect else "không thấy dấu ✦"
    ok, buf = cv2.imencode(".png", im)
    if not ok:
        raise ValueError("encode failed")
    return buf.tobytes(), note


def clean_white_corner(raw: bytes, frac: float = 0.24) -> tuple[bytes, str]:
    """White-background tray (Tạo ảnh mẫu, Owner 10/12): remove a faint Gemini ✦ / mark of any size from the
    bottom-right corner. Only blobs lying wholly inside the corner, on plain white, away from every nail, are
    painted out (inpaint); a nail reaching into the corner is never touched. -> (PNG bytes, note)."""
    cv2, np = _cv()
    im = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if im is None:
        raise ValueError("cannot decode image")
    h, w = im.shape[:2]
    g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype(np.int16)
    bg = int(np.median(g[: h // 20, : w // 20]))  # plain white of the frame
    fg = (np.abs(g - bg) > 4).astype(np.uint8)
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(fg)
    x0, y0 = int(w * (1 - frac)), int(h * (1 - frac))
    nails = np.zeros((h, w), np.uint8)
    mask = np.zeros((h, w), np.uint8)
    hits = []
    for i in range(1, n):
        x, y, bw, bh, a = st[i]
        if a > (w * h) * 0.004:
            nails[lab == i] = 255
            continue
        if x < x0 or y < y0 or max(bw, bh) < w * 0.015 or max(bw, bh) > w * 0.12:
            continue
        hits.append(i)
    if not hits:
        return raw, "không thấy dấu ✦ góc"
    # Nail body = clearly non-white pixels only (the faint halo of a nail can merge with the ✦ in ``fg``).
    solid = (np.abs(g - bg) > 30).astype(np.uint8)
    ns, slab, sst, _ = cv2.connectedComponentsWithStats(solid)
    nails = np.zeros((h, w), np.uint8)
    for k in range(1, ns):
        if sst[k][4] > (w * h) * 0.002:
            nails[slab == k] = 255
    near = cv2.dilate(nails, np.ones((max(7, w // 90),) * 2, np.uint8))
    # The ✦ is a faint white-on-white shape (rim slightly darker, body slightly brighter). The background of a
    # white tray must be plain white, so every near-white pixel of the corner that is not next to a nail is
    # set to the frame's white; nail pixels and their margin are never changed.
    cb = im[y0:, x0:]
    plain = (cb.min(2) > 200) & (near[y0:, x0:] == 0)
    hit = np.zeros((h, w), bool)
    for i in hits:
        x, y, bw, bh, _a = st[i]
        pad = int(max(bw, bh) * 0.8) + int(w * 0.04)  # the rim found may be only part of the ✦
        hit[max(0, y - pad):y + bh + pad, max(0, x - pad):x + bw + pad] = True
    sel = plain & hit[y0:, x0:]
    if not sel.any():
        return raw, "dấu góc sát móng, không xoá"
    white = np.median(im[: h // 20, : w // 20].reshape(-1, 3), axis=0).astype(np.uint8)
    out = im.copy()
    out[y0:, x0:][sel] = white
    mask[y0:, x0:][sel] = 255
    ys, xs = np.nonzero(mask)
    ok, buf = cv2.imencode(".png", out)
    if not ok:
        raise ValueError("encode failed")
    return buf.tobytes(), f"xoá dấu ✦ góc ({xs.min()},{ys.min()})-({xs.max()},{ys.max()})"
