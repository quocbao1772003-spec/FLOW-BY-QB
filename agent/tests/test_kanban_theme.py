"""Chế độ B "Redesign theo chủ đề" (Owner 11/12/2026): khuôn chuẩn + hậu xử lý gương / chuẩn Handora."""
import io

import numpy as np
from PIL import Image, ImageDraw

from flowboard.services import kanban_theme as kt


def test_templates_follow_handora_standard():
    idx = kt._index()
    assert idx["canvas"] == 1080 and idx["tip_top"] == 514 and idx["tip_bottom"] == 838
    assert len(idx["templates"]) == 10
    for t in idx["templates"]:
        top = [n for n in t["nails"] if n["row"] == "top"]
        bot = [n for n in t["nails"] if n["row"] == "bottom"]
        assert len(top) == 5 and len(bot) == 5
        assert max(n["y1"] - n["y0"] for n in top) == 270
        assert all(n["y1"] == 514 for n in top) and all(n["y1"] == 838 for n in bot)
        for a, b in zip(top, bot):  # same column, same size
            assert (a["x0"], a["x1"]) == (b["x0"], b["x1"])
        for a, b in zip(top, top[1:]):
            assert b["x0"] - a["x1"] == 6


COLS = [(220, 20, 40), (20, 160, 60), (30, 60, 220), (230, 180, 20), (150, 40, 200)]


def _paint(key: str, shift=(0, 0)) -> bytes:
    """Template with a different colour dot at the LEFT of every top-row nail, shifted like a model would."""
    im = Image.open(kt.TPL_DIR / key / "template.jpg").convert("RGB")
    d = ImageDraw.Draw(im)
    tops = sorted([x for x in kt.template(key)["nails"] if x["row"] == "top"], key=lambda x: x["x0"])
    for c, n in zip(COLS, tops):
        cx, cy = n["x0"] + (n["x1"] - n["x0"]) * 0.3, (n["y0"] + n["y1"]) / 2
        d.ellipse((cx - 8, cy - 8, cx + 8, cy + 8), fill=c)
    out = Image.new("RGB", im.size, (249, 244, 246))
    out.paste(im, shift)
    out = out.resize((2048, 2048))
    b = io.BytesIO()
    out.save(b, "PNG")
    return b.getvalue()


def _dot(a, n, col):
    m = (np.abs(a[n["y0"]:n["y1"], n["x0"]:n["x1"]] - np.array(col)).sum(axis=2) < 90)
    return m


def test_finalize_bottom_row_is_shuffled_handora_order():
    key = "almond-medium"
    png, info = kt.finalize(_paint(key, (10, -8)), key)
    assert info["iou_min"] > 0.85
    assert info["bottom_order"] == list(kt.BOTTOM_ORDER)
    assert all(abs(s[0] - 10) <= 3 and abs(s[1] + 8) <= 3 for s in info["shift"])
    a = np.asarray(Image.open(io.BytesIO(png)).convert("RGB")).astype(int)
    assert a.shape == (1080, 1080, 3)
    tpl = kt.template(key)
    tops = sorted([x for x in tpl["nails"] if x["row"] == "top"], key=lambda x: x["x0"])
    bots = sorted([x for x in tpl["nails"] if x["row"] == "bottom"], key=lambda x: x["x0"])
    for j, (t, b) in enumerate(zip(tops, bots)):
        assert _dot(a, t, COLS[j]).any()  # top = its own design
        src = kt.BOTTOM_ORDER[j]
        assert src != j
        m = _dot(a, b, COLS[src])
        assert m.any() and not _dot(a, b, COLS[j]).any()  # bottom = another column's design
        bx = np.where(m)[1].mean()
        assert bx < (b["x1"] - b["x0"]) / 2  # not mirrored: the dot stays on the left
    assert kt.bottom_check(png, key, list(kt.BOTTOM_ORDER))
    # background outside the nails is the flat Handora #F9F4F6
    assert tuple(a[5, 5]) == (249, 244, 246) and tuple(a[1070, 1070]) == (249, 244, 246)


def test_norm_order_rejects_same_column_and_bad_perm():
    assert kt.norm_order([0, 1, 2, 3, 4]) == list(kt.BOTTOM_ORDER)
    assert kt.norm_order([1, 1, 2, 3, 4]) == list(kt.BOTTOM_ORDER)
    assert kt.norm_order([1, 0, 3, 4, 2]) == [1, 0, 3, 4, 2]


def test_plain_nail_prompt_forbids_motifs_and_counts_elements():
    form = kt._norm_form({"palette": [{"hex": "#E8324A"}], "nails": [
        {"technique": "solid", "new": "nude base", "elements": [
            {"old": "1 thin gold line-art star", "count": 1, "place": "mid-nail", "action": "swap",
             "new": "1 thin red line-art heart"}]},
        {"technique": "solid", "new": "pink shell ridges", "elements": []},
    ]})
    assert kt.orig_count(form["nails"][0]) == 1 and form["nails"][1]["elements"] == []
    job = {"form": form, "template": "almond-medium", "theme": "valentine"}
    p = kt.design_prompt(job)
    assert "NO motif on this nail" in p and "exactly 1 x 1 thin red line-art heart" in p
