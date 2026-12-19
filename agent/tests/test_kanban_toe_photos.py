"""Bộ ảnh chân của thẻ móng chân (services/kanban_toe_photos): prompt, xoay khay, bbox, ΔE. Không gọi mạng."""
import io

import pytest
from PIL import Image

from flowboard.services import kanban_toe as kto
from flowboard.services import kanban_toe_photos as ktp


def test_refs_present_and_rotation_flags():
    for r in ktp.REF_KEYS:
        d = ktp.load_ref(r)
        assert d["png_path"].exists() and Image.open(d["png_path"]).size == (1024, 1024)
    assert [r for r in ktp.REF_KEYS if ktp.needs_rotation(r)] == ["01", "03", "05"]


def test_renumber_swaps_photo_numbers():
    assert ktp.renumber("same as Image 1; keep Image 2") == "same as photo 2; keep photo 1"


def test_prompt_orientation_and_rotation():
    p1 = ktp.toe_photo_prompt("Reindeer", ktp.load_ref("01"), "01")
    assert "Photo 1 (the image to EDIT)" in p1 and "photo 2" in p1 and "Image " not in p1
    assert "free edge (tip) at the TOP" in p1 and "Do not rotate" in p1
    p2 = ktp.toe_photo_prompt("Reindeer", ktp.load_ref("02"), "02")
    assert "free edge (tip) at the TOP" not in p2 and "photo 2" in p2 and "toes point DOWN" in p2
    # rotated flag can be forced off (tray not turned): the json orient (rotate 180) is used instead
    p1b = ktp.toe_photo_prompt("Reindeer", ktp.load_ref("01"), "01", rotated=False)
    assert "rotate each design 180 degrees" in p1b and "free edge (tip) at the TOP" not in p1b


def test_keep_text_only_for_05_and_two_feet_for_03():
    for r in ktp.REF_KEYS:
        p = ktp.toe_photo_prompt("X", ktp.load_ref(r), r)
        assert ("UP TO 2 WEEKS WEAR" in p) == (r == "05")
        assert ("BOTH feet" in p) == (r == "03")
        assert ("gold toe rings" in p) == (r == "03")
    assert "ONE row" in ktp.toe_photo_prompt("X", ktp.load_ref("02"), "02")


def test_fix_note_appended():
    p = ktp.toe_photo_prompt("X", ktp.load_ref("04"), "04", fix="small toes have dots")
    assert p.endswith("small toes have dots") and "previous attempt" in p


def test_scale_bbox():
    assert ktp.scale_bbox([100, 200, 50, 40], 1024, (2048, 2048)) == (200, 400, 100, 80)
    assert ktp.scale_bbox([100, 200, 50, 40], 2048, (1024, 1024)) == (50, 100, 25, 20)
    x, y, w, h = ktp.scale_bbox([1000, 1000, 500, 500], 1024, (512, 512))  # clamped inside the image
    assert x + w <= 512 and y + h <= 512 and w >= 1 and h >= 1


def _png(size, fill, box=None, box_fill=None) -> bytes:
    im = Image.new("RGB", size, fill)
    if box:
        im.paste(box_fill, (box[0], box[1], box[0] + box[2], box[1] + box[3]))
    b = io.BytesIO()
    im.save(b, "PNG")
    return b.getvalue()


def test_big_nail_de_uses_scaled_bbox():
    d = ktp.load_ref("02")  # json size 896, one foot, tray row top
    nail = next(n for n in d["feet"][0]["nails"] if n["toe"] == "big")
    x, y, w, h = ktp.scale_bbox(nail["bbox"], d["size"], (1024, 1024))
    pink = (230, 150, 170)
    tray = _png((1080, 1080), (255, 255, 255), (300, 380, 135, 100), pink)  # kto._BIG x _ROWS[0]
    same = _png((1024, 1024), (200, 180, 160), (x, y, w, h), pink)
    off = _png((1024, 1024), (200, 180, 160), (x, y, w, h), (40, 90, 200))
    ok = ktp.big_nail_checks(same, d, tray)
    assert len(ok) == 1 and ok[0]["de"] < 3 and not ktp.de_issues(ok)
    bad = ktp.big_nail_checks(off, d, tray)
    assert bad[0]["de"] > ktp.DE_MAX and "repaint it with exactly #E696AA" in ktp.de_issues(bad)[0]


def test_two_feet_checks_both_rows():
    d = ktp.load_ref("03")
    assert [f["tray_row"] for f in d["feet"]] == ["top", "bottom"]
    out = ktp.big_nail_checks(_png((1024, 1024), (255, 255, 255)), d, _png((1080, 1080), (255, 255, 255)))
    assert [c["row"] for c in out] == [1, 2]


def test_parse_qa():
    q = ktp.parse_qa('x {"big_ok": true, "small_ok": false, "count_ok": true, "scene_ok": true, "issues": ["no dots"]}')
    assert q["pass"] is False and q["small_ok"] is False and q["issues"] == ["no dots"]
    assert ktp.n_bad(q) == 1 and ktp.parse_qa("{}")["pass"] is True
    assert ktp.n_bad({"big_ok": True, "de_ok": False}) == 1


def test_chosen_refs_random_pair_then_05_and_stored(monkeypatch):
    from flowboard.services import kanban_photoset as ps
    stored = {"v": None}

    class S:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def get(self, model, cid):
            class C: photoset = {"toe_pick": stored["v"]} if stored["v"] else {}
            return C
    monkeypatch.setattr(ktp, "get_session", lambda: S())
    monkeypatch.setattr(ps, "_set_meta", lambda cid, **kw: stored.update(v=kw["toe_pick"]))
    a = ktp.chosen_refs(1)
    assert len(a) == 3 and a[-1] == "05" and a[0] < a[1] and set(a[:2]) <= {"01", "02", "03", "04"}
    assert ktp.chosen_refs(1) == a  # reused, not re-rolled
    assert ktp.photo_pos("01") < ktp.photo_pos("04") < ktp.photo_pos("05")
    assert ktp.photo_pos("05") > ktp.photo_pos("04")


def test_toe_photo_regenerate_goes_to_toe_photos_not_nb3(client, monkeypatch):
    from flowboard.db import get_session
    from flowboard.db.models import KanbanCard, KanbanPhoto
    from flowboard.services import kanban as kb
    from flowboard.services import kanban_photoset as ps

    monkeypatch.setattr(ps, "start", lambda *a, **k: None)
    monkeypatch.setattr(ktp, "start", lambda cid, refs=None, note="": calls.append((cid, refs, note)))
    monkeypatch.setattr(kb, "start_regenerate", lambda *a, **k: (_ for _ in ()).throw(AssertionError("NB3 hand pipeline")))
    calls = []
    b = client.post("/api/kanban/boards", json={"name": "XM27"}).json()
    img = ps._save_local_media(_png((64, 64), (255, 255, 255)))
    cid = ps._create_toe_card(board_id=b["id"], list_id=None, code="QB_XM27_90", name="T", collection_key="XM27",
                              collection_name="Xmas", white_media=img)
    with get_session() as s:
        c = s.get(KanbanCard, cid)
        white = c.photoset["photos"]["white"]
        p = KanbanPhoto(card_id=cid, pos=3.0, label="x", media_id=img, status="pending")
        s.add(p); s.commit(); s.refresh(p)
        c.photoset = {**c.photoset, "photos": {**c.photoset["photos"], "toe_02": p.id}}
        s.add(c); s.commit()
        pid = p.id
    # reject + regenerate: toe ref -> kanban_toe_photos.start(card, [ref], reason)
    r = client.post(f"/api/kanban/photos/{pid}/reject", json={"reason": "móng nhỏ có chấm", "chips": [], "regenerate": True})
    assert r.status_code == 200, r.text
    assert calls == [(cid, ["02"], "móng nhỏ có chấm")]
    assert client.post(f"/api/kanban/photos/{pid}/regenerate").status_code in (200, 409)
    # the white photo: 400 in Vietnamese
    r = client.post(f"/api/kanban/photos/{white}/reject", json={"reason": "x", "chips": [], "regenerate": True})
    assert r.status_code == 400 and "móng chân" in r.json()["detail"]


def test_soft_scene_only_accepted_and_note():
    q = ktp.parse_qa('{"big_ok": true, "small_ok": true, "count_ok": true, "scene_ok": false, "issues": ["skin tone differs"]}')
    q["de_ok"] = True
    assert ktp.soft_scene_only(q)
    q["pass"], q["soft"] = True, "cảnh lệch nhẹ"
    assert "cảnh lệch nhẹ" in ktp.qa_note(q) and "skin tone differs" in ktp.qa_note(q)
    q2 = ktp.parse_qa('{"big_ok": true, "small_ok": false, "scene_ok": false}')
    q2["de_ok"] = True
    assert not ktp.soft_scene_only(q2)
    q3 = dict(q, pass_=0, **{"pass": False}, de_ok=False)
    assert not ktp.soft_scene_only(q3)


def test_gpt_model_label(monkeypatch):
    from flowboard.services import kanban_design as kd
    assert ktp.gpt_model_label("gpt-image-2.6-sunburst") == kd.CODEX_LABEL
    assert ktp.gpt_model_label("OPENAI:gpt-image-2.6-sunburst") == kd.CODEX_LABEL
    assert ktp.gpt_model_label(kd.API_LABEL) == kd.API_LABEL
    monkeypatch.setenv("FLOWBOARD_TOE_GPT_BACKEND", "api")
    assert ktp.gpt_model_label("gpt-image-2.6-sunburst") == kd.API_MAIN_LABEL


# ── blobs / per-nail rotation / orientation QA ──
def _tray(flip=False, size=(600, 400)):
    import numpy as np
    a = np.full((size[1], size[0], 3), 255, np.uint8)
    for r, y in enumerate((40, 190)):
        for c in range(5):
            x = 30 + c * 110
            a[y:y + 100, x:x + 60] = (200, 120, 140)
            mark = (x + 5, y + 5, x + 30, y + 30)  # asymmetric mark near the top-left
            if flip:
                mark = (x + 60 - 30, y + 100 - 30, x + 60 - 5, y + 100 - 5)
            a[mark[1]:mark[3], mark[0]:mark[2]] = (20, 20, 20)
    a[-30:-10, 200:400] = (120, 120, 120)  # watermark
    return Image.fromarray(a)


def test_tray_blobs_two_rows_five_nails():
    rows = ktp.tray_blobs(_tray())
    assert [len(r) for r in rows] == [5, 5]
    assert rows[0][0] == (30, 40, 90, 140) and rows[1][4] == (470, 190, 530, 290)


def test_rotate_nails_in_place_keeps_positions_flips_mark_erases_watermark():
    a, b = _tray(), ktp.rotate_nails_in_place(_tray())
    assert [len(r) for r in ktp.tray_blobs(b)] == [5, 5]
    assert ktp.tray_blobs(b)[0][0] == (30, 40, 90, 140)
    assert b.getpixel((35, 45)) == (200, 120, 140) and b.getpixel((80, 130)) == (20, 20, 20)
    assert a.getpixel((35, 45)) == (20, 20, 20)
    assert b.getpixel((300, 380)) == (255, 255, 255)


def _pngb(im):
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def test_orientation_check_flags_flipped_and_passes_upright():
    white = _pngb(_tray())
    nail = _tray().crop((30, 40, 90, 140))  # top row big nail, cuticle up
    d = {"size": 400, "feet": [{"foot": "right", "tray_row": "top", "nails": [
        {"toe": "big", "bbox": [100, 100, 60, 100], "axis_deg": 90}]}]}

    def photo(nailim):
        bg = Image.new("RGB", (400, 400), (230, 200, 180))
        bg.paste(nailim, (100, 100))
        return _pngb(bg)
    ok = ktp.orientation_scores(photo(nail), d, white)[0]
    bad = ktp.orientation_scores(photo(nail.rotate(180)), d, white)[0]
    assert ok["s0"] - ok["s180"] > 0.12 and bad["s180"] - bad["s0"] > 0.12
    # axis 270 (tip up): the photo holds the tray nail turned 180 and must pass
    d["feet"][0]["nails"][0]["axis_deg"] = 270
    good_up = ktp.orientation_scores(photo(nail.rotate(180)), d, white)[0]
    assert good_up["s0"] > good_up["s180"]


def _order_tray():
    import numpy as np
    a = np.full((400, 600, 3), 255, np.uint8)
    cols = [(200, 0, 0), (0, 200, 0), (0, 0, 200), (200, 200, 0), (200, 0, 200)]
    for c in range(5):
        a[40:140, 30 + c * 110:90 + c * 110] = cols[c]
    return Image.fromarray(a), cols


def test_small_order_check():
    tray, cols = _order_tray()
    d = {"size": 600, "feet": [{"tray_row": "top", "nails": [
        {"toe": "big", "bbox": [0, 0, 20, 20]}] + [
        {"toe": "s", "bbox": [30 + i * 100, 200, 40, 40]} for i in range(4)]}]}

    def photo(order):
        im = Image.new("RGB", (600, 600), (255, 255, 255))
        for i, ci in enumerate(order):
            im.paste(Image.new("RGB", (40, 40), cols[ci]), (30 + i * 100, 200))
        return _pngb(im)
    assert ktp.small_order_issues(photo([1, 2, 3, 4]), d, _pngb(tray)) == []
    bad = ktp.small_order_issues(photo([2, 1, 3, 4]), d, _pngb(tray))
    assert bad and "wrong order: toe 1 should be #00C800" in bad[0]


def test_make_photo_flips_tray_on_orientation_failure(monkeypatch, tmp_path):
    from flowboard.services import kanban_photoset as ps
    trays, prompts = [], []

    async def edit(prompt, mock, tray):
        trays.append(tray); prompts.append(prompt)
        return "raw", "M"

    async def clean(raw):
        return raw

    async def qa(mid, ref, d, wp, tp):
        bad = len(trays) < 4
        return {"pass": not bad, "issues": [ktp.ORIENT_MSG] if bad else [], "orient_ok": not bad,
                "orient": [{"s0": -0.3 + 0.01 * len(trays), "s180": 0.5}]}

    async def mp(mid):
        return tmp_path / "w.png"
    (tmp_path / "w.png").write_bytes(b"x")
    monkeypatch.setattr(ktp, "_edit", edit)
    monkeypatch.setattr(ktp.kd, "_clean_star", clean)
    monkeypatch.setattr(ktp, "qa_check", qa)
    monkeypatch.setattr(ktp, "ref_media", lambda r: "mock")
    monkeypatch.setattr(ps, "_media_path", mp)
    monkeypatch.setattr(ps, "_comment", lambda *a, **k: None)
    import asyncio
    res = asyncio.run(ktp.make_photo(1, "01", "X", "WHITE", tmp_path / "w.png", "ROT", lambda *a, **k: None))
    assert trays == ["ROT", "WHITE", "ROT", "WHITE"] and res["qa"]["pass"] and res["tray"] == "original"
    assert "free edge (tip) at the TOP" in prompts[0] and "free edge (tip) at the TOP" not in prompts[1]


def test_big_nail_direction_line():
    import numpy as np
    a = np.full((400, 600, 3), 255, np.uint8)
    a[40:140, 30:90] = (200, 20, 40)    # red at the cuticle end (top)
    a[100:140, 30:90] = (30, 70, 190)  # cobalt blue at the free edge (bottom)
    line = ktp.big_nail_direction(_pngb(Image.fromarray(a)))
    assert line and "is red;" in line and "very tip of the toe is cobalt blue" in line and "Never swap" in line
    a[40:140, 30:90] = (200, 20, 40)    # uniform nail -> no line
    assert ktp.big_nail_direction(_pngb(Image.fromarray(a))) is None
    p = ktp.toe_photo_prompt("X", ktp.load_ref("01"), "01", direction=line)
    assert p.index("BIG TOE DIRECTION") < p.index("BIG TOE: copy")
