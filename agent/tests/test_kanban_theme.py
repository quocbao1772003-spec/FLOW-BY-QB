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


def _paint(key: str, shift=(0, 0)) -> bytes:
    """Template with a red dot at the LEFT of every top-row nail, shifted like a model would."""
    im = Image.open(kt.TPL_DIR / key / "template.jpg").convert("RGB")
    d = ImageDraw.Draw(im)
    for n in [x for x in kt.template(key)["nails"] if x["row"] == "top"]:
        cx, cy = n["x0"] + (n["x1"] - n["x0"]) * 0.3, (n["y0"] + n["y1"]) / 2
        d.ellipse((cx - 8, cy - 8, cx + 8, cy + 8), fill=(220, 20, 40))
    out = Image.new("RGB", im.size, (249, 244, 246))
    out.paste(im, shift)
    out = out.resize((2048, 2048))
    b = io.BytesIO()
    out.save(b, "PNG")
    return b.getvalue()


def test_finalize_mirrors_top_row_and_undoes_drift():
    key = "almond-medium"
    png, info = kt.finalize(_paint(key, (10, -8)), key)
    assert info["iou_min"] > 0.85
    assert all(s == [10, -8] or (abs(s[0] - 10) <= 3 and abs(s[1] + 8) <= 3) for s in info["shift"])
    a = np.asarray(Image.open(io.BytesIO(png)).convert("RGB")).astype(int)
    assert a.shape == (1080, 1080, 3)
    red = (a[:, :, 0] > 180) & (a[:, :, 1] < 80)
    for n in [x for x in kt.template(key)["nails"] if x["row"] == "top"]:
        w = n["x1"] - n["x0"]
        mid = n["x0"] + w / 2
        top = red[n["y0"]:n["y1"], n["x0"]:n["x1"]]
        bot = red[n["y0"] + 324:n["y1"] + 324, n["x0"]:n["x1"]]
        assert top.any() and bot.any()
        tx = n["x0"] + np.where(top)[1].mean()
        bx = n["x0"] + np.where(bot)[1].mean()
        assert tx < mid < bx  # dot on the left on top, mirrored to the right below
    # background outside the nails is the flat Handora #F9F4F6
    assert tuple(a[5, 5]) == (249, 244, 246) and tuple(a[1070, 1070]) == (249, 244, 246)
