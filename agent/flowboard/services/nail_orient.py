"""Nail orientation on a white-background flat-lay (Owner 09/12/2026: "ngược design móng").

Root cause of the upside-down nails: the flat-lay shows every nail CUTICLE UP / pointed tip
DOWN, the fingers-up hand shots (02, 03) need the tip UP, and the pipeline asked Nano Banana to
"rotate each design 180°" in its head while the per-nail text said "top half / lower half"
(image words). The model copies the reference in image space, so motifs that sit at the tip on
the product landed at the cuticle.

Fix: never ask the model to rotate. This module cuts the flat-lay into its 2 × 5 grid (rows and
nails are separated by bands of paper, found with projection profiles — no colour cut-out of
the nail itself, lesson 03/12) and builds references that already have the right orientation:

* ``turn_cells(raw)``  — every nail rotated 180° IN ITS OWN CELL (a rotation, never a mirror;
  thumb stays left, top row stays on top) → reference for fingers-up hands;
* ``nail_at(raw, x, y)`` — the cell of one nail (region edit "Sửa móng này");
* ``cells(raw)``       — the grid in 0..1 coords for the UI picker.
"""
from __future__ import annotations

import logging
from typing import Optional

logger = logging.getLogger(__name__)


def _load(raw: bytes):
    import cv2
    import numpy as np

    arr = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_UNCHANGED)
    if arr is None:
        raise ValueError("không đọc được ảnh")
    if arr.ndim == 2:
        arr = cv2.cvtColor(arr, cv2.COLOR_GRAY2BGR)
    if arr.shape[2] == 4:  # transparent cut-out → composite on white
        a = arr[:, :, 3:4].astype("float32") / 255.0
        arr = (arr[:, :, :3].astype("float32") * a + 255.0 * (1 - a)).astype("uint8")
    return arr


def _png(img) -> bytes:
    import cv2

    ok, buf = cv2.imencode(".png", img)
    if not ok:
        raise ValueError("encode")
    return buf.tobytes()


def _fg(img):
    """0..1 'not paper' score: colour difference from a smooth paper estimate + edges."""
    import cv2
    import numpy as np

    h, w = img.shape[:2]
    small = cv2.resize(img, (64, 64), interpolation=cv2.INTER_AREA)
    # paper = bright, low-saturation: estimate it by a max-filter (nails are darker/more coloured)
    paper = cv2.dilate(small, cv2.getStructuringElement(cv2.MORPH_RECT, (15, 15)))
    paper = cv2.resize(cv2.GaussianBlur(paper, (0, 0), 6), (w, h), interpolation=cv2.INTER_LINEAR)
    d = np.abs(img.astype("int16") - paper.astype("int16")).max(axis=2)
    return (d > 25).astype("float32")


def _valleys(prof, n: int, lo: int, hi: int) -> list[int]:
    """n deepest, well-separated minima of a smoothed profile inside [lo, hi)."""
    import numpy as np

    seg = prof[lo:hi]
    if len(seg) < n * 4:
        return []
    k = max(3, len(seg) // 60) | 1
    sm = np.convolve(seg, np.ones(k) / k, mode="same")
    min_gap = int(len(seg) / (n + 1) * 0.6)
    # only true local minima of the profile qualify
    order = [i for i in np.argsort(sm) if 0 < i < len(sm) - 1 and sm[i] <= sm[i - 1] and sm[i] <= sm[i + 1]]
    picks: list[int] = []
    for i in order:
        if all(abs(int(i) - p) >= min_gap for p in picks):
            picks.append(int(i))
            if len(picks) == n:
                break
    return sorted(lo + p for p in picks)


def grid(img, rows: int = 2, cols: int = 5) -> list[dict]:
    """Cells [{row, col, x0, y0, x1, y1}] around each nail (pixels)."""
    import numpy as np

    h, w = img.shape[:2]
    fg = _fg(img)
    colp, rowp = fg.mean(axis=0), fg.mean(axis=1)
    thr_c, thr_r = 0.03, 0.03
    xs = np.where(colp > thr_c)[0]
    ys = np.where(rowp > thr_r)[0]
    if len(xs) < 10 or len(ys) < 10:
        return []
    cx0, cx1 = int(xs[0]), int(xs[-1]) + 1
    cy0, cy1 = int(ys[0]), int(ys[-1]) + 1
    # row bands: the rows' split = deepest valley in the middle of the content
    row_cuts = [cy0]
    if rows > 1:
        span = cy1 - cy0
        row_cuts += _valleys(rowp, rows - 1, cy0 + span // 4, cy1 - span // 4)
    row_cuts.append(cy1)
    if len(row_cuts) != rows + 1:
        return []
    out = []
    for r in range(rows):
        ya, yb = row_cuts[r], row_cuts[r + 1]
        band = fg[ya:yb].mean(axis=0)
        bx = np.where(band > 0.03)[0]
        if len(bx) < 10:
            return []
        bx0, bx1 = int(bx[0]), int(bx[-1]) + 1
        cuts = [bx0] + _valleys(band, cols - 1, bx0 + 4, bx1 - 4) + [bx1]
        if len(cuts) != cols + 1:
            return []
        # tighten each cell's vertical extent to its own nail
        for c in range(cols):
            xa, xb = cuts[c], cuts[c + 1]
            vp = fg[ya:yb, xa:xb].mean(axis=1)
            vy = np.where(vp > 0.05)[0]
            y0, y1 = (ya + int(vy[0]), ya + int(vy[-1]) + 1) if len(vy) else (ya, yb)
            hp = fg[y0:y1, xa:xb].mean(axis=0)
            hx = np.where(hp > 0.05)[0]
            x0, x1 = (xa + int(hx[0]), xa + int(hx[-1]) + 1) if len(hx) else (xa, xb)
            pad = max(4, (y1 - y0) // 25)
            # box centred on the nail (rotating it keeps the nail in place), clipped to its cell
            out.append({"row": r, "col": c, "x0": max(xa, x0 - pad), "x1": min(xb, x1 + pad),
                        "y0": max(0, y0 - pad), "y1": min(h, y1 + pad)})
    return out


def turn_cells(raw: bytes) -> tuple[bytes, dict]:
    """Every nail rotated 180° inside its own cell; order and rows unchanged."""
    import cv2

    img = _load(raw)
    cs = grid(img)
    if len(cs) != 10:
        raise ValueError(f"không tách được 2×5 móng (thấy {len(cs)})")
    out = img.copy()
    for c in cs:
        out[c["y0"]:c["y1"], c["x0"]:c["x1"]] = cv2.rotate(img[c["y0"]:c["y1"], c["x0"]:c["x1"]], cv2.ROTATE_180)
    return _png(out), {"cells": len(cs)}


def cells(raw: bytes) -> list[dict]:
    img = _load(raw)
    h, w = img.shape[:2]
    return [{"row": c["row"], "col": c["col"], "x": c["x0"] / w, "y": c["y0"] / h,
             "w": (c["x1"] - c["x0"]) / w, "h": (c["y1"] - c["y0"]) / h} for c in grid(img)]


def nail_at(raw: bytes, x: float, y: float, turn: bool = False) -> Optional[tuple[bytes, dict]]:
    """The cell holding the point (x, y) in 0..1 coords; ``turn`` rotates it 180°."""
    import cv2

    img = _load(raw)
    h, w = img.shape[:2]
    px, py = x * w, y * h
    cs = grid(img)
    if not cs:
        return None
    hit = next((c for c in cs if c["x0"] <= px < c["x1"] and c["y0"] <= py < c["y1"]), None)
    if hit is None:
        hit = min(cs, key=lambda c: ((c["x0"] + c["x1"]) / 2 - px) ** 2 + ((c["y0"] + c["y1"]) / 2 - py) ** 2)
    crop = img[hit["y0"]:hit["y1"], hit["x0"]:hit["x1"]]
    if turn:
        crop = cv2.rotate(crop, cv2.ROTATE_180)
    return _png(crop), {"row": hit["row"], "col": hit["col"]}


def nail_cell(raw: bytes, row: int, col: int, turn: bool = False) -> Optional[bytes]:
    import cv2

    img = _load(raw)
    hit = next((c for c in grid(img) if c["row"] == row and c["col"] == col), None)
    if hit is None:
        return None
    crop = img[hit["y0"]:hit["y1"], hit["x0"]:hit["x1"]]
    return _png(cv2.rotate(crop, cv2.ROTATE_180) if turn else crop)


if __name__ == "__main__":  # python -m flowboard.services.nail_orient in.png out.png  (debug sheet)
    import sys
    from pathlib import Path

    import cv2
    import numpy as np

    data = Path(sys.argv[1]).read_bytes()
    a = _load(data)
    dbg = a.copy()
    for c in grid(a):
        cv2.rectangle(dbg, (c["x0"], c["y0"]), (c["x1"], c["y1"]), (0, 160, 0), 3)
    try:
        b = _load(turn_cells(data)[0])
    except ValueError as exc:
        print(exc)
        b = a
    Path(sys.argv[2]).write_bytes(_png(np.concatenate([dbg, b], axis=1)))
    print(len(grid(a)))
