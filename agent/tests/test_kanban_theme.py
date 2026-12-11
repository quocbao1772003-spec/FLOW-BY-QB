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


# ── v2 (Owner 11/12): tray of 10 nails + 3 sub-themes ─────────────────────────

def _tray(order, touch=True) -> bytes:
    """A white tray photo: top row = 5 designs (colour + stripe), bottom row repeats them in ``order``."""
    im = Image.new("RGB", (1000, 700), (248, 246, 246))
    d = ImageDraw.Draw(im)
    ws = [150, 120, 130, 120, 100]
    for row, y in ((0, 80), (1, 380)):
        x = 120
        for j, w in enumerate(ws):
            t = j if row == 0 else order[j]
            d.ellipse((x, y, x + w, y + 260), fill=COLS[t])
            d.rectangle((x + w // 3, y + 60 + 30 * t, x + 2 * w // 3, y + 90 + 30 * t), fill=(255, 255, 255))
            x += w + (0 if touch else 12)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def test_read_tray_finds_the_bottom_order_even_when_nails_touch():
    for order in ([0, 1, 2, 3, 4], [3, 0, 4, 1, 2]):
        assert kt.read_tray(_tray(order)) == order
        assert kt.read_tray(_tray(order, touch=False)) == order


def test_read_tray_rejects_a_single_row():
    im = Image.new("RGB", (1000, 400), (248, 246, 246))
    ImageDraw.Draw(im).ellipse((100, 80, 250, 340), fill=COLS[0])
    buf = io.BytesIO()
    im.save(buf, "PNG")
    assert kt.read_tray(buf.getvalue()) is None


def test_tray_job_keeps_its_own_bottom_row():
    job = {"layout": "tray10", "src_order": [0, 1, 2, 3, 4], "form": {"nails": []}}
    assert kt.job_order(job) == [0, 1, 2, 3, 4]
    assert kt.job_order({"form": {"nails": []}}) == list(kt.BOTTOM_ORDER)
    key = kt._index()["templates"][0]["key"]
    png, _ = kt.finalize(_paint(key), key, list(kt.BOTTOM_ORDER), bottom="code")  # bottom row = BOTTOM_ORDER
    assert kt.bottom_check(png, key, list(kt.BOTTOM_ORDER), tray=True) is True
    assert kt.bottom_check(png, key, [0, 1, 2, 3, 4], tray=True) is False  # a copied top row


def _opt(objs, recolor=False):
    return {"nails": [{"elements": [{"old": "1 small 3D gold star charm", "action": "recolor" if recolor else "swap",
                                     "new": f"1 small 3D gold {o} charm"}]} for o in objs]}


def test_options_issues_catches_shared_objects_recolours_and_old_objects():
    good = [_opt(["heart"]), _opt(["bow"]), _opt(["envelope"])]
    assert kt.options_issues(good) == []
    iss = kt.options_issues([_opt(["heart"]), _opt(["heart"]), _opt(["envelope"])])
    assert any("share heart" in x for x in iss)
    assert any("only recoloured" in x for x in kt.options_issues([_opt(["heart"]), _opt(["bow"], True), _opt(["key"])]))
    assert any("still names the old" in x for x in kt.options_issues([_opt(["star"]), _opt(["bow"]), _opt(["key"])]))
    assert any("only 2" in x for x in kt.options_issues(good[:2]))
    # neutral accents may stay recoloured
    neutral = {"nails": [{"elements": [{"old": "8 gold foil flakes", "action": "recolor", "new": "8 silver foil flakes"}]}]}
    assert kt.options_issues([neutral, _opt(["bow"]), _opt(["key"])]) == []


def test_tray_prompt_keeps_every_nail_in_place_and_asks_handmade_look():
    form = kt._norm_form({"palette": [{"hex": "#B0213A"}], "nails": [{"technique": "solid"}] * 5,
                          "option_name_vi": "Thư tình cổ điển"})
    key = kt._index()["templates"][0]["key"]
    job = {"form": form, "template": key, "theme": "Valentine", "layout": "tray10", "src_order": [3, 0, 4, 1, 2]}
    p = kt.design_prompt(job)
    assert "SAME place" in p and "bottom thumb (column 1) = the design of the top ring" in p
    assert "SHUFFLED" not in p and "Thư tình cổ điển" in p and "HANDMADE LOOK" in p
    q = kt._QA.format(sub="x", theme="t", pal="#000000", rows=kt._QA_TRAY, shape="almond", length="medium",
                      emap="none", plan="", old="star")
    assert "handmade_ok" in q and "old_gone_ok" in q
    assert "{" not in kt._ANALYZE.format(photo=kt._PHOTO_ROW5, coll="c", theme="t", shape="s", length="l",
                                        tech="solid", fix="", palrule=kt._palette_rule([], [])).split("Reply with JSON")[0]


def test_obj_words_ignores_the_place_phrase():
    assert kt.obj_words("1 curved 3D red silk ribbon bow sculpted along the french tip line") == {"bow"}
    assert kt.obj_words("2 tiny gold rose petal outlines at the cuticle") == {"petal"}
    assert kt.obj_words("1 champagne bubble chain curved on the free edge") == {"chain"}
