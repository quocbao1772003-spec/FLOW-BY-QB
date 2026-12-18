"""Chế độ C "Móng chân matching" (Owner 18/12/2026): job toe, prompt, QA parse, thẻ kind=toe."""
import io

import pytest
from PIL import Image

from flowboard.routes.kanban import PhotosetCreate
from flowboard.services import kanban_design as kd
from flowboard.services import kanban_photoset as ps
from flowboard.services import kanban_toe as kto


def _png() -> bytes:
    b = io.BytesIO()
    Image.new("RGB", (64, 64), (255, 255, 255)).save(b, "PNG")
    return b.getvalue()


def test_create_job_422_when_media_missing(client):
    r = client.post("/api/kanban/design/toe/jobs", json={"media_id": "no-such-media", "collection_key": "XM27"})
    assert r.status_code == 422


def test_create_job_and_generate_guards(client, monkeypatch):
    mid = ps._save_local_media(_png())
    r = client.post("/api/kanban/design/toe/jobs", json={"media_id": mid, "collection_key": "xm27",
                                                         "collection_name": "Xmas", "note": "  tuần   lộc "})
    assert r.status_code == 200
    j = r.json()
    assert j["mode"] == "toe" and j["inputs"] == [mid] and j["note"] == "tuần lộc" and j["collection"]["key"] == "XM27"
    assert j["base_media_id"]
    # generate: bản sai -> 422; job không phải toe -> 422
    assert client.post(f"/api/kanban/design/toe/jobs/{j['id']}/generate", json={"variants": ["clawzy"]}).status_code == 422
    other = kd.create([mid], "XM27", "Xmas") if False else None  # noqa: F841 - mode 1 spawns AI; build by hand instead
    job = kd.load(j["id"]); job["id"], job["mode"] = "abc123abc123", "theme"; kd._save(job)
    assert client.post("/api/kanban/design/toe/jobs/abc123abc123/generate", json={"variants": ["gpt"]}).status_code == 422
    base = client.get("/api/kanban/design/toe/base").json()["media_id"]
    assert base == j["base_media_id"]


def test_prompt_keeps_core_and_appends_note():
    p = kto.toe_prompt({"note": "ngón cái vẽ tuần lộc"})
    assert p.startswith(kto.TOE_PROMPT) and "ngón cái vẽ tuần lộc" in p
    assert "@Handoranails.com" in p and "Photo 2 is a Handora FINGERNAIL set" in p
    assert kto.toe_prompt({}) == kto.TOE_PROMPT
    assert "Fix from the previous attempt: x" in kto.toe_prompt({}, "x")
    assert len(kto.clean_note("a" * 900)) == kto.NOTE_MAX


def test_parse_qa_plain_bools_and_pass_rule():
    ok = kto.parse_qa('{"score": 8, "layout_ok": true, "ai_mark": false, "issues": []}')
    assert ok["pass"] is True and type(ok["pass"]) is bool and type(ok["ai_mark"]) is bool
    bad = kto.parse_qa('{"score": 9, "motif_ok": false, "issues": ["draw the motif"]}')
    assert bad["pass"] is False and bad["issues"] == ["draw the motif"]
    mark = kto.parse_qa('{"score": 9, "ai_mark": true}')
    assert mark["pass"] is False and any("watermark" in i for i in mark["issues"])
    assert kto.parse_qa("garbage")["score"] == 0.0


def test_model_fields_kind_on_photoset_create():
    assert "kind" in PhotosetCreate.model_fields


def test_toe_card_skips_hand_pipeline(client, monkeypatch):
    def boom(*a, **k):
        raise AssertionError("luồng ảnh tay không được chạy cho thẻ móng chân")
    monkeypatch.setattr(ps, "start", boom)
    monkeypatch.setattr(ps, "run", boom)
    from flowboard.services import kanban_toe_photos as ktp

    started = []
    monkeypatch.setattr(ktp, "start", lambda cid, refs=None: started.append(cid))  # bộ ảnh chân tự chạy sau finish_toe_card
    b = client.post("/api/kanban/boards", json={"name": "XM27"}).json()
    hand = ps._save_local_media(_png())
    white = ps._save_local_media(_png())
    j = client.post("/api/kanban/design/toe/jobs", json={"media_id": hand, "collection_key": "XM27", "collection_name": "Xmas"}).json()
    body = {"board_id": b["id"], "name": "Reindeer Toe", "code": "QB_XM27_77", "collection_key": "XM27",
            "collection_name": "Xmas", "shape": "", "white_media_id": white, "design_job": j["id"],
            "design_variant": "gpt", "kind": "toe"}
    r = client.post("/api/kanban/cards/photoset", json=body)
    assert r.status_code == 200, r.text
    c = r.json()
    full = client.get("/api/kanban/cards/QB_XM27_77").json()
    assert any(l["text"] == "Móng chân" for l in c["labels"])
    assert [p["label"] for p in full["photos"]] == [ps.TOE_WHITE_LABEL]
    from flowboard.db import get_session
    from flowboard.db.models import KanbanCard
    with get_session() as s:
        m = s.get(KanbanCard, c["id"]).photoset
    assert m["kind"] == "toe" and m["shape"] == "square" and m["hand_media_id"] == hand and "thumb" not in m
    assert m["status"] == "done"
    assert started == [c["id"]]
    assert not ps.thumb_jobs()
    # list "Chờ duyệt"
    done = next(l["id"] for l in b["lists"] if l["name"] == "Chờ duyệt")
    assert c["list_id"] == done
    # job không phải toe -> 422
    body2 = dict(body, code="QB_XM27_78", design_job="nope")
    assert client.post("/api/kanban/cards/photoset", json=body2).status_code == 422


def _two_colour_png() -> bytes:
    from PIL import ImageDraw

    im = Image.new("RGB", (200, 200), (255, 255, 255))
    d = ImageDraw.Draw(im)
    d.rectangle((40, 40, 160, 130), fill=(240, 200, 205))   # milky pink = biggest
    d.rectangle((40, 135, 160, 160), fill=(150, 20, 30))    # cherry red = small
    b = io.BytesIO()
    im.save(b, "PNG")
    return b.getvalue()


def test_hand_palette_two_colours():
    pal = kto.hand_palette(_two_colour_png(), k=2)
    assert len(pal) == 2 and pal[0]["ratio"] > pal[1]["ratio"]
    base = tuple(int(pal[0]["hex"][i:i + 2], 16) for i in (1, 3, 5))
    assert kto.delta_e00(base, (240, 200, 205)) < 3
    red = tuple(int(pal[1]["hex"][i:i + 2], 16) for i in (1, 3, 5))
    assert kto.delta_e00(red, (150, 20, 30)) < 3
    assert abs(sum(c["ratio"] for c in pal) - 1) < 0.01
    assert "#" in kto.colour_rule(pal) and "nail base" in kto.colour_rule(pal)
    assert kto.delta_e00((10, 20, 30), (10, 20, 30)) == 0


def test_colour_issues_flags_off_nail():
    pal = [{"hex": "#F0C8CD", "ratio": 0.8}, {"hex": "#96141E", "ratio": 0.2}]
    ok = Image.new("RGB", (1080, 1080), (240, 200, 205))
    b = io.BytesIO(); ok.save(b, "PNG")
    assert kto.colour_issues(b.getvalue(), pal) == []
    off = Image.new("RGB", (1080, 1080), (30, 90, 200))
    b = io.BytesIO(); off.save(b, "PNG")
    iss = kto.colour_issues(b.getvalue(), pal)
    assert iss and "off by dE" in iss[0]


def test_generate_rejects_nb3(client):
    mid = ps._save_local_media(_png())
    j = client.post("/api/kanban/design/toe/jobs", json={"media_id": mid, "collection_key": "XM27"}).json()
    r = client.post(f"/api/kanban/design/toe/jobs/{j['id']}/generate", json={"variants": ["nb3"]})
    assert r.status_code == 422
    r = client.post(f"/api/kanban/design/toe/jobs/{j['id']}/generate", json={"variants": ["gpt", "nb3"]})
    assert r.status_code == 422
    assert kto.VARIANTS == ("gpt",) and "palette" in kd.load(j["id"])
    assert "Photos 3-4" in kto.toe_prompt({}, examples=True)
