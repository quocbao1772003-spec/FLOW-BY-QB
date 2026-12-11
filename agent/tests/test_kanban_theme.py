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
    png, info = kt.finalize(_paint(key, (10, -8)), key, bottom="code")  # legacy copy mode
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
    assert kt.bottom_check(png, key, list(kt.BOTTOM_ORDER)) is True
    # the same row checked against another shuffle fails
    other = [1, 2, 3, 4, 0] if list(kt.BOTTOM_ORDER) != [1, 2, 3, 4, 0] else [4, 0, 1, 2, 3]
    assert not kt.bottom_check(png, key, other)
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


def test_bottom_order_keeps_two_heroes_apart():
    # Owner 11/12: heroes at top positions 2 and 4 (index 1, 3) sat side by side
    # (cols 4-5) with the fixed C, E, A, B, D shuffle.
    from flowboard.services import kanban_theme as kt

    heroes = [False, True, False, True, False]
    assert not kt._heroes_apart(kt.BOTTOM_ORDER, heroes)
    o = kt.choose_order(heroes)
    assert sorted(o) == [0, 1, 2, 3, 4]
    assert all(o[j] != j for j in range(5))
    assert kt._heroes_apart(o, heroes)
    # A stored bad order is replaced; no heroes -> the standard order stays.
    assert kt._heroes_apart(kt.norm_order([2, 4, 0, 1, 3], heroes), heroes)
    assert kt.norm_order(None) == list(kt.BOTTOM_ORDER)


def test_hero_flags_from_rare_elements():
    from flowboard.services import kanban_theme as kt

    dots = {"old": "12 tiny red hand-painted dots"}
    hearts = {"old": "2 red 3D heart charms"}
    nails = [{"elements": [dots]}, {"elements": [dots, hearts]}, {"elements": [dots]},
             {"elements": [dots, hearts]}, {"elements": [dots]}]
    assert kt.hero_flags(nails) == [False, True, False, True, False]
    form = {"nails": nails, "bottom_order": [2, 4, 0, 1, 3]}
    assert kt._heroes_apart(kt.form_order(form), kt.hero_flags(nails))


def test_parse_options_three_forms():
    from flowboard.services import kanban_theme as kt

    nail = {"finger": "thumb", "technique": "solid", "elements": [], "colors": ["#AA0022"]}
    d = {"story_old_vi": "cũ", "options": [
        {"name_vi": "Cổ điển", "mood_vi": "ngọt", "palette": [{"hex": "#8B1E3F", "name": "wine"}], "nails": [nail] * 5},
        {"name_vi": "Nude gold", "mood_vi": "sang", "palette": [{"hex": "#C8A27A", "name": "nude"}], "nails": [nail] * 5},
        {"name_vi": "Lavender", "mood_vi": "mát", "palette": [{"hex": "#B9A7D9", "name": "lav"}], "nails": [nail] * 5},
    ]}
    opts = kt.parse_options(d)
    assert len(opts) == 3
    assert [o["option_name_vi"] for o in opts] == ["Cổ điển", "Nude gold", "Lavender"]
    assert opts[1]["palette"][0]["hex"] == "#C8A27A" and opts[0]["story_old_vi"] == "cũ"
    # old single-form reply
    assert len(kt.parse_options({"palette": [], "nails": [nail] * 5})) == 1


def test_finalize_refits_a_redrawn_tray_and_edge_check():
    """Owner 11/12: Nano Banana redraws the tray bigger -> nails must be refitted whole, not cut by the mask."""
    import io

    import numpy as np
    from PIL import Image, ImageDraw

    from flowboard.services import kanban_theme as kt

    key = "almond-medium"
    tpl = kt.template(key)
    W = kt._index()["canvas"]
    im = Image.new("RGB", (W, W), kt._index()["bg"])
    d = ImageDraw.Draw(im)
    # same tray drawn 1.25x bigger around the centre, nails as brown ellipses (a "redrawn" tray)
    cx, cy = W / 2, 400
    for n in tpl["nails"]:
        x0, y0, x1, y1 = [(v - c) * 1.25 + c for v, c in ((n["x0"], cx), (n["y0"], cy), (n["x1"], cx), (n["y1"], cy))]
        d.ellipse((x0 + 4, y0, x1 - 4, y1), fill=(150, 90, 60))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    png, info = kt.finalize(buf.getvalue(), key, [1, 4, 0, 2, 3])
    assert info["fit"].startswith("own_outline")
    ok, issues = kt.edge_check(png, key)
    assert ok, issues
    # the old cut (template mask only) on the same raw shows background inside nails
    kt_fit = kt.FIT_IOU
    try:
        kt.FIT_IOU = 0.0
        bad, _ = kt.finalize(buf.getvalue(), key, [1, 4, 0, 2, 3])
    finally:
        kt.FIT_IOU = kt_fit
    assert not kt.edge_check(bad, key)[0]
    assert np.asarray(Image.open(io.BytesIO(png))).shape[0] == W


def test_bottom_row_is_asked_from_the_model():
    """Owner 11/12: the image model paints the shuffled bottom row; the prompt names every bottom nail's design."""
    form = {"nails": [{"hero": i in (1, 3)} for i in range(5)]}
    txt = kt._bottom_text(form)
    order = kt.form_order(form)
    for j, t in enumerate(order):
        assert f"bottom {kt.FINGERS[j]} (column {j + 1}) = the design of the top {kt.FINGERS[t]}" in txt
    assert "replaced afterwards by code" not in open(kt.__file__, encoding="utf-8").read()
