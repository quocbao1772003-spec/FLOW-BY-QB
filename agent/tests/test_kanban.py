"""Kanban: boards/lists/cards CRUD, upsert by code, auto-move from requests,
photo approve/reject → AI regenerate, permissions."""
import asyncio

import pytest

from flowboard.db import get_session
from flowboard.db.models import Request
from flowboard.services import kanban as kb
from flowboard.services import users as svc


@pytest.fixture(autouse=True)
def _reset_auth():
    svc._invalidate_cache()
    yield
    svc._invalidate_cache()


def _board(client, **kw):
    return client.post("/api/kanban/boards", json={"name": "LNY27", **kw}).json()


def test_board_default_lists_and_upsert_by_code(client):
    b = _board(client)
    names = [l["name"] for l in b["lists"]]
    assert names[0] == "Ý tưởng" and "Đang tạo ảnh" in names
    c = client.post("/api/kanban/cards", json={"board_id": b["id"], "code": "QB_LNY27_14", "title": "Jade Fan",
                                               "labels": ["Tết 2027"], "checklist": ["Chọn base", "QA"],
                                               "assignees": ["Ý tưởng"], "due": "2026-12-04"}).json()
    assert c["created"] and c["list_id"] == b["lists"][0]["id"]
    assert c["labels"][0]["text"] == "Tết 2027" and {k: c["checklist"][1][k] for k in ("text", "done")} == {"text": "QA", "done": False}
    # same code again → update, not duplicate
    c2 = client.post("/api/kanban/cards", json={"board_id": b["id"], "code": "QB_LNY27_14", "title": "Jade Fan v2"}).json()
    assert not c2["created"] and c2["id"] == c["id"] and c2["title"] == "Jade Fan v2"
    full = client.get(f"/api/kanban/boards/{b['id']}").json()
    assert len(full["cards"]) == 1
    # address by code
    got = client.get("/api/kanban/cards/QB_LNY27_14").json()
    assert got["id"] == c["id"]


def test_move_by_list_name_and_index(client):
    b = _board(client)
    for code in ("A", "B", "C"):
        client.post("/api/kanban/cards", json={"board_id": b["id"], "code": code, "list": "Chờ duyệt"})
    client.post("/api/kanban/cards/C/move", json={"list": "Chờ duyệt", "index": 0})
    cards = client.get(f"/api/kanban/boards/{b['id']}").json()["cards"]
    order = [c["code"] for c in sorted(cards, key=lambda c: c["pos"])]
    assert order == ["C", "A", "B"]
    r = client.post("/api/kanban/cards/A/move", json={"list": "Đã duyệt"}).json()
    assert r["list_id"] == next(l["id"] for l in b["lists"] if l["name"] == "Đã duyệt")
    assert client.post("/api/kanban/cards/A/move", json={"list": "Không có"}).status_code == 404


def test_auto_move_follows_request_state(client):
    b = _board(client)
    fb = client.post("/api/boards", json={"name": "Flow"}).json()
    node = client.post("/api/nodes", json={"board_id": fb["id"], "type": "image", "data": {"title": "x"}}).json()
    c = client.post("/api/kanban/cards", json={"board_id": b["id"], "code": "N1", "node_id": node["id"]}).json()
    with get_session() as s:
        req = Request(node_id=node["id"], type="gen_image", params={}, status="running")
        s.add(req)
        s.commit()
        rid = req.id
    lists = {l["auto_status"]: l["id"] for l in b["lists"] if l["auto_status"]}
    card = client.get("/api/kanban/cards/N1").json()
    assert card["gen"]["status"] == "running" and card["list_id"] == lists["running"]
    # user drags it elsewhere while still running → stays where dragged
    client.post("/api/kanban/cards/N1/move", json={"list": "Ý tưởng"})
    assert client.get("/api/kanban/cards/N1").json()["list_id"] == b["lists"][0]["id"]
    with get_session() as s:
        r = s.get(Request, rid)
        r.status = "done"
        s.add(r)
        s.commit()
    client.patch(f"/api/nodes/{node['id']}", json={"data": {"mediaId": "abc123"}, "status": "done"})
    card = client.get("/api/kanban/cards/N1").json()
    assert card["list_id"] == lists["done"] and card["cover_media_id"] == "abc123"


def test_photo_reject_regenerates_and_completes(client, monkeypatch):
    b = _board(client)
    c = client.post("/api/kanban/cards", json={"board_id": b["id"], "code": "P1", "photos": [
        {"label": "Nền trắng", "media_id": "aaa1", "is_reference": True},
        {"label": "Hộp", "media_id": "bbb2"},
        {"label": "Tay", "media_id": "ccc3"},
    ]}).json()
    ph = {p["label"]: p for p in c["photos"]}
    assert ph["Nền trắng"]["status"] == "approved" and ph["Hộp"]["status"] == "pending"
    assert c["photo_counts"]["total"] == 2

    async def fake_analyse(rej, ref, reason, chips, label=""):
        assert rej == "bbb2" and ref == "aaa1" and "tràn" in reason
        return {"analysis": "Móng to quá", "prompt": "keep nails inside the tray"}
    monkeypatch.setattr(kb, "_analyse", fake_analyse)
    enq = []
    monkeypatch.setattr("flowboard.worker.processor.get_worker", lambda: type("W", (), {"enqueue": lambda self, r: enq.append(r)})())
    started = []
    monkeypatch.setattr(kb, "start_regenerate", lambda pid, model=None: started.append(pid))

    assert client.post(f"/api/kanban/photos/{ph['Hộp']['id']}/reject", json={}).status_code == 422
    r = client.post(f"/api/kanban/photos/{ph['Hộp']['id']}/reject",
                    json={"reason": "Móng tràn khay", "chips": ["Móng tràn khay"]}).json()
    assert r["status"] == "regenerating" and started == [ph["Hộp"]["id"]]
    asyncio.run(kb.regenerate_photo(ph["Hộp"]["id"], None))
    with get_session() as s:
        req = s.get(Request, enq[0])
        assert req.type == "edit_image" and req.params["source_media_id"] == "bbb2"
        assert req.params["ref_media_ids"] == ["aaa1"] and req.params["prompt"] == "keep nails inside the tray"
        req.status = "done"
        req.result = {"media_ids": ["ddd4"]}
        s.add(req)
        s.commit()
    card = client.get("/api/kanban/cards/P1").json()
    p = next(x for x in card["photos"] if x["label"] == "Hộp")
    assert p["status"] == "pending" and p["media_id"] == "ddd4" and p["reject"]["analysis"].startswith("Móng to quá")
    assert len(p["history"]) == 2
    assert any(cm["is_agent"] for cm in card["comments"])

    for x in card["photos"]:
        if not x["is_reference"]:
            client.post(f"/api/kanban/photos/{x['id']}/approve")
    card = client.get("/api/kanban/cards/P1").json()
    done_list = next(l["id"] for l in b["lists"] if l["auto_status"] == "complete")
    assert card["photo_counts"]["approved"] == 2 and card["list_id"] == done_list


def test_comments_and_delete(client):
    b = _board(client)
    client.post("/api/kanban/cards", json={"board_id": b["id"], "code": "X"})
    cm = client.post("/api/kanban/cards/X/comments", json={"text": "hello", "author": "Phòng Ý tưởng", "is_agent": True}).json()
    assert cm["author"] == "Phòng Ý tưởng" and cm["is_agent"]
    assert client.delete("/api/kanban/cards/X").json()["ok"]
    assert client.get("/api/kanban/cards/X").status_code == 404
    from flowboard.db import get_session
    from flowboard.db.models import KanbanCard, KanbanComment
    from sqlmodel import select
    with get_session() as s:
        archived = s.exec(select(KanbanCard).where(KanbanCard.code == "X")
                          .execution_options(include_deleted=True)).one()
        assert archived.deleted_at and s.get(KanbanComment, cm["id"]) is None
        assert s.get(KanbanComment, cm["id"], execution_options={"include_deleted": True}).text == "hello"
    assert client.delete(f"/api/kanban/boards/{b['id']}").json()["ok"]


def test_everyone_edits_everything_but_deletes_only_own(client):
    a = svc.create_user("admin", "pw-admin-1", "admin")
    u1 = svc.create_user("u1", "pw-user-1", "staff")
    u2 = svc.create_user("u2", "pw-user-2", "staff")

    def login(name, pw):
        client.cookies.clear()
        assert client.post("/api/session/login", json={"username": name, "password": pw}).status_code == 200

    login("admin", "pw-admin-1")
    ab = _board(client)
    client.post("/api/kanban/cards", json={"board_id": ab["id"], "code": "A1", "checklist": ["x"],
                                           "photos": [{"label": "Tay", "media_id": "adm-1"}]})
    client.post("/api/kanban/cards/A1/comments", json={"text": "admin note"})
    login("u1", "pw-user-1")
    b = _board(client)
    client.post("/api/kanban/cards", json={"board_id": b["id"], "code": "S1"})
    login("u2", "pw-user-2")
    # Owner 09/12 (final): everyone sees and edits every board and card …
    seen = {x["id"]: x for x in client.get("/api/kanban/boards").json()}
    assert set(seen) == {ab["id"], b["id"]} and seen[ab["id"]]["owner_name"] == "admin"
    assert seen[ab["id"]]["can_edit"] is True and seen[ab["id"]]["can_delete"] is False
    c = client.get("/api/kanban/cards/A1").json()
    assert c["can_delete"] is False and c["photos"][0]["can_delete"] is False
    assert c["comments"][0]["can_delete"] is False and c["checklist"][0]["can_delete"] is False
    assert client.patch("/api/kanban/cards/A1", json={"title": "u2 sửa"}).status_code == 200
    assert client.post("/api/kanban/cards/A1/move", json={"list": "Chờ duyệt"}).status_code == 200
    pid = c["photos"][0]["id"]
    assert client.post(f"/api/kanban/photos/{pid}/approve").status_code == 200
    assert client.post("/api/kanban/cards", json={"board_id": ab["id"], "code": "U2A"}).status_code == 200
    # checklist: add own item, keep admin's, cannot drop admin's
    assert client.patch("/api/kanban/cards/A1", json={"checklist": [{"text": "x", "done": True}, "mine"]}).status_code == 200
    assert client.patch("/api/kanban/cards/A1", json={"checklist": ["mine"]}).status_code == 403
    assert client.patch("/api/kanban/cards/A1", json={"checklist": ["x"]}).status_code == 200  # own item removed
    # own photo / comment may be removed, admin's may not
    mp = client.post("/api/kanban/cards/A1/photos", json={"label": "u2", "media_id": "u2-1"}).json()
    mine = client.post("/api/kanban/cards/A1/comments", json={"text": "u2 hỏi"}).json()
    assert client.delete(f"/api/kanban/photos/{pid}").status_code == 403
    assert client.delete(f"/api/kanban/comments/{c['comments'][0]['id']}").status_code == 403
    assert client.delete("/api/kanban/cards/A1").status_code == 403
    assert client.delete(f"/api/kanban/boards/{ab['id']}").status_code == 403
    assert client.delete(f"/api/kanban/boards/{b['id']}").status_code == 403  # u1's board
    assert client.delete(f"/api/kanban/photos/{mp['id']}").status_code == 200
    assert client.delete(f"/api/kanban/comments/{mine['id']}").status_code == 200
    assert client.delete("/api/kanban/cards/U2A").json()["ok"]
    # history: who changed what
    acts = client.get("/api/kanban/cards/A1").json()["activity"]
    whats = [x["what"] for x in acts]
    assert any(w.startswith("sửa title") for w in whats) and any("duyệt ảnh" in w for w in whats)
    assert any(w.startswith("chuyển sang cột") for w in whats) and all(x["by"] == "u2" for x in acts)
    # creator deletes own card + board
    login("u1", "pw-user-1")
    assert client.get("/api/kanban/cards/S1").json()["can_delete"] is True
    assert client.delete("/api/kanban/cards/S1").json()["ok"]
    # An admin cannot delete a staff card directly or via its board.
    login("u2", "pw-user-2")
    client.post("/api/kanban/cards", json={"board_id": b["id"], "code": "S3"})
    login("admin", "pw-admin-1")
    assert client.get("/api/kanban/cards/S3").json()["can_delete"] is False
    assert client.delete("/api/kanban/cards/S3").status_code == 403
    assert client.delete(f"/api/kanban/boards/{b['id']}").status_code == 403
    assert client.get("/api/kanban/cards/S3").status_code == 200
    del a, u1, u2


def test_mcp_kanban_tools_roundtrip(client, monkeypatch):
    srv = pytest.importorskip("flowboard_mcp.server")

    class FakeFb:
        async def request(self, method, path, json=None, params=None):
            r = client.request(method, path, json=json, params={k: v for k, v in (params or {}).items() if v is not None})
            assert r.status_code < 400, r.text
            return r.json()

        async def get(self, path, **kw):
            return await self.request("GET", path, **kw)

        async def post(self, path, **kw):
            return await self.request("POST", path, **kw)

    monkeypatch.setattr(srv, "fb", FakeFb())
    b = asyncio.run(srv.kanban_create_board("LNY27"))
    c = asyncio.run(srv.kanban_upsert_card(b["id"], code="QB_LNY27_11", title="Jade Koi", labels=["Tết 2027"],
                                            photos=[{"label": "Nền trắng", "media_id": "aa11", "is_reference": True}]))
    assert c["code"] == "QB_LNY27_11" and c["photos"][0]["is_reference"]
    asyncio.run(srv.kanban_move_card("QB_LNY27_11", "Đã duyệt"))
    asyncio.run(srv.kanban_comment("QB_LNY27_11", "xong base", author="Phòng Ý tưởng"))
    p = asyncio.run(srv.kanban_add_photo("QB_LNY27_11", "Hộp", media_id="bb22"))
    asyncio.run(srv.kanban_review_photo(p["id"], "approve"))
    got = asyncio.run(srv.kanban_get_card("QB_LNY27_11"))
    assert got["comments"][0]["author"] == "Phòng Ý tưởng" and got["photo_counts"]["approved"] == 1
    board = asyncio.run(srv.kanban_get_board(b["id"]))
    lst = {l["id"]: l["name"] for l in board["lists"]}
    assert lst[board["cards"][0]["list_id"]] == "Hoàn thành"  # every photo approved
    assert asyncio.run(srv.kanban_list_boards())["boards"][0]["card_count"] == 1


def test_attach_finished_node_does_not_move_card(client):
    b = _board(client)
    fb = client.post("/api/boards", json={"name": "Flow"}).json()
    node = client.post("/api/nodes", json={"board_id": fb["id"], "type": "image",
                                           "data": {"mediaId": "abc9"}, "status": "done"}).json()
    c = client.post("/api/kanban/cards", json={"board_id": b["id"], "code": "D1", "list": "Đã duyệt",
                                               "node_id": node["id"]}).json()
    assert c["list_id"] == next(l["id"] for l in b["lists"] if l["name"] == "Đã duyệt")
    assert c["cover_media_id"] == "abc9" and c["gen"]["status"] == "done"


def test_cover_is_white_background_photo(client):
    """Owner 03/12: cover = white-background photo, listed first (flag or label)."""
    b = _board(client)
    c = client.post("/api/kanban/cards", json={"board_id": b["id"], "code": "W1", "photos": [
        {"label": "Hộp", "media_id": "box1"},
        {"label": "Tay · nền trắng", "media_id": "hand1"},
        {"label": "Nền trắng", "media_id": "white1"},
    ]}).json()
    assert c["cover_media_id"] == "white1"
    assert [p["media_id"] for p in c["photos"]][0] == "white1"
    assert [p["is_white"] for p in c["photos"]] == [True, False, False]
    c2 = client.post("/api/kanban/cards", json={"board_id": b["id"], "code": "W2", "photos": [
        {"label": "2 Tay nhẫn bạc", "media_id": "hand2"},
        {"label": "1 Nền sạch", "media_id": "ref2", "is_reference": True},
    ]}).json()
    assert c2["cover_media_id"] == "ref2" and c2["photos"][0]["media_id"] == "ref2"


def test_photoset_popup_creates_card_and_suggests_code(client, monkeypatch):
    """Owner 09/12: popup "Thẻ mới" → card in 'Đang tạo ảnh' + white reference + 5 shots queued."""
    import io
    from PIL import Image
    from flowboard.services import kanban_photoset as ps

    started = []
    monkeypatch.setattr(ps, "start", lambda cid: started.append(cid))
    b = _board(client)
    client.post("/api/kanban/cards", json={"board_id": b["id"], "code": "QB_LNY27_20", "labels": ["Tết 2027"]})
    cols = client.get("/api/kanban/collections").json()["collections"]
    assert cols[0]["key"] == "LNY27" and cols[0]["next_code"] == "QB_LNY27_21" and cols[0]["name"] == "Tết 2027"
    assert client.get("/api/kanban/next-code?prefix=PA&collection=SPR27").json()["code"] == "PA_SPR27_01"
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), "white").save(buf, "PNG")
    up = client.post("/api/upload-local", files={"file": ("w.png", buf.getvalue(), "image/png")}).json()
    body = {"board_id": b["id"], "name": "bluebell mist", "code": "pa_spr27_01", "collection_key": "spr27",
            "collection_name": "Spring 2027", "shape": "almond", "white_media_id": up["media_id"]}
    bad = client.post("/api/kanban/cards/photoset", json={**body, "name": "Aqua Splash Cat-Eye"})
    assert bad.status_code == 422
    c = client.post("/api/kanban/cards/photoset", json=body).json()
    assert started == [c["id"]] and c["code"] == "PA_SPR27_01" and c["title"] == "Bluebell Mist"
    cb = client.get(f"/api/kanban/boards/{c['board_id']}").json()  # SPR27 card -> its own collection board
    assert cb["name"].startswith("SPR27") and c["list_id"] == next(l["id"] for l in cb["lists"] if l["auto_status"] == "running")
    assert c["photoset"]["status"] == "queued" and c["photo_counts"]["regenerating"] == 5
    assert c["photos"][0]["is_reference"] and c["photos"][0]["media_id"] == up["media_id"]
    assert client.post("/api/kanban/cards/photoset", json=body).status_code == 409
    assert ps.seo_base("PA_SPR27_01", "Bluebell Mist", "Spring 2027", "almond") == \
        "PA_SPR27_01_bluebell-mist-spring-press-on-nails-almond_"


def test_regen_plan_reuses_prompt_after_failure_and_detects_pose():
    import asyncio
    from types import SimpleNamespace
    from flowboard.services import kanban as kb

    assert kb._shot_for("5 Tay da đen")[1] == "01"
    assert kb._shot_for("Ảnh lạ") is None
    p = SimpleNamespace(reject={"reason": "x", "prompt": "P", "source": "S", "error": "timeout", "mode": "edit"},
                        label="5 Tay da đen", media_id="M")
    plan = asyncio.run(kb._plan_regen(p, None, "W"))
    assert plan == {"source": "S", "prompt": "P", "analysis": None, "mode": "edit", "ref": None}


def test_code_check_and_next_code_use_shopify_skus(client, monkeypatch):
    from flowboard.services import shopify_sku
    from flowboard.services import kanban_photoset as ps

    skus = {"PA_SPR27_01": {"title": "Bluebell Mist", "status": "ACTIVE"},
            "PA_SPR27_08-M": {"title": "X", "status": "DRAFT"}}
    monkeypatch.setattr(shopify_sku, "skus_with_stem", lambda stem: skus if stem == "PA_SPR27_" else {})
    monkeypatch.setattr(shopify_sku, "configured", lambda: True)
    assert ps.next_code("PA", "SPR27") == "PA_SPR27_09"
    r = client.get("/api/kanban/code-check", params={"code": "pa_spr27_01"}).json()
    assert r["used"] and "Bluebell Mist" in r["where"][0] and r["shopify"] is True
    r = client.get("/api/kanban/code-check", params={"code": "PA_SPR27_09"}).json()
    assert not r["used"] and r["shopify"] is False
    monkeypatch.setattr(shopify_sku, "skus_with_stem", lambda stem: None)
    assert client.get("/api/kanban/code-check", params={"code": "PA_SPR27_09"}).json()["shopify"] is None


def test_thumbnail_lane_replaces_photo1_keeps_source(client, monkeypatch, tmp_path):
    """Owner 09/12: lane a (Canva thumb from the main machine) -> photo 1; lane b keeps the sample."""
    import base64
    import io
    from PIL import Image
    from flowboard.services import kanban_photoset as ps

    monkeypatch.setattr(ps, "start", lambda cid: None)
    monkeypatch.setattr(ps, "SETS_DIR", tmp_path)
    b = _board(client)
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), "white").save(buf, "PNG")
    up = client.post("/api/upload-local", files={"file": ("w.png", buf.getvalue(), "image/png")}).json()
    c = client.post("/api/kanban/cards/photoset", json={
        "board_id": b["id"], "name": "Sakura Mist", "code": "TST_SPR27_02", "collection_key": "SPR27",
        "collection_name": "Spring 2027", "shape": "almond", "white_media_id": up["media_id"]}).json()
    assert c["photoset"]["thumb"]["status"] == "pending"
    jobs = client.get("/api/kanban/thumb-jobs").json()["jobs"]
    assert [j["card_id"] for j in jobs] == [c["id"]] and jobs[0]["source_media"] == up["media_id"]
    assert client.post(f"/api/kanban/cards/{c['id']}/thumb-status", json={"status": "running", "step": "Canva"}).json()["status"] == "running"
    assert client.get("/api/kanban/thumb-jobs").json()["jobs"] == []
    jb = io.BytesIO()
    Image.new("RGB", (1080, 1080), "#f9f4f6").save(jb, "JPEG")
    t = client.post(f"/api/kanban/cards/{c['id']}/thumb", json={"image_b64": base64.b64encode(jb.getvalue()).decode(),
                                                                 "qa": {"verdict": "PASS"}}).json()
    assert t["status"] == "done"
    full = client.get(f"/api/kanban/cards/{c['id']}").json()
    assert full["photos"][0]["media_id"] == t["media_id"] != up["media_id"]
    assert full["photoset"]["thumb"]["qa"]["verdict"] == "PASS"
    assert list(tmp_path.rglob("*01-flat-lay.jpg"))
    with ps.get_session() as s:
        assert s.get(ps.KanbanCard, c["id"]).photoset["source_media"] == up["media_id"]
    assert client.post(f"/api/kanban/cards/{c['id']}/thumb/retry").json()["status"] == "retry"


def test_popup_empty_fields_are_filled_by_ai(client, monkeypatch):
    """Owner 09/12: only the photo is required; empty fields come from the AI look at the photo."""
    import io
    import json as _json
    from PIL import Image
    from flowboard.services import kanban_photoset as ps

    monkeypatch.setattr(ps, "start", lambda cid: None)

    async def fake_llm(kind, user, system_prompt=None, attachments=None, timeout=None):
        return _json.dumps({"name": "sakura cat-eye mist", "collection_key": "spr27", "collection_name": "Spring 2027",
                            "shape": "Almond", "why_vi": "hoa anh đào"})

    monkeypatch.setattr("flowboard.services.llm.registry.run_llm", fake_llm)
    b = _board(client)
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), "white").save(buf, "PNG")
    up = client.post("/api/upload-local", files={"file": ("w.png", buf.getvalue(), "image/png")}).json()
    sg = client.post("/api/kanban/suggest", json={"media_id": up["media_id"]}).json()
    # 'Sakura Cat' would pass the 2-word cut but is a technical word -> rejected, so the 2nd answer is used
    assert sg["shape"] == "almond" and sg["code"] == "PA_SPR27_01" and sg["collection_key"] == "SPR27"
    c = client.post("/api/kanban/cards/photoset", json={"board_id": b["id"], "white_media_id": up["media_id"]})
    assert c.status_code in (200, 422)
    calls = iter([_json.dumps({"name": "Sakura Mist", "collection_key": "SPR27", "collection_name": "Spring 2027",
                               "shape": "almond"})] * 4)

    async def fake_llm2(kind, user, system_prompt=None, attachments=None, timeout=None):
        return next(calls)

    monkeypatch.setattr("flowboard.services.llm.registry.run_llm", fake_llm2)
    c = client.post("/api/kanban/cards/photoset", json={"board_id": b["id"], "white_media_id": up["media_id"],
                                                         "code": "TST_SPR27_02"}).json()
    assert c["title"] == "Sakura Mist" and c["code"] == "TST_SPR27_02"
    assert set(c["photoset"]["ai_guessed"]) == {"tên SP", "collection", "dáng móng"}
    assert "AI tự đoán" in c["description"]
    # Owner 09/12: the card lands on its collection's board (auto-created), not the board on screen
    sb = client.get(f"/api/kanban/boards/{c['board_id']}").json()
    assert c["board_id"] != b["id"] and sb["name"] == "SPR27 · Spring 2027"
    assert [l["name"] for l in sb["lists"]][:3] == ["Ý tưởng", "Đang tạo ảnh", "Chờ duyệt"]
    counts = {x["name"]: x["card_count"] for x in client.get("/api/kanban/boards").json()}
    assert counts["SPR27 · Spring 2027"] == 1
    from flowboard.services import kanban_photoset as ps2
    assert ps2.board_for_collection(b["id"], "SPR27", "Spring 2027") == c["board_id"]


def test_nb3_options_and_model_used():
    """Owner 09/12: NB3 = usage key BELUGA_THINKING_MED + resolution/thinking fields; model per photo."""
    from flowboard.services import flow_sdk as fs
    from flowboard.services import kanban_photoset as ps

    assert fs.nb3_options("2K", "Medium", True) == {"imageResolution": "2k", "thinkingLevel": "medium", "strictModel": True}
    assert fs.nb3_options(None, "x") == {}
    ents = fs.extract_media_entries({"data": {"media": [{"name": "m1", "image": {"generatedImage": {"fifeUrl": "u"}},
                                                         "modelUsed": "BELUGA_THINKING_MED"}]}})
    assert ents[0]["model_used"] == "BELUGA_THINKING_MED"
    assert ps.model_label("BELUGA_THINKING_MED") == "Nano Banana 3 (BELUGA_THINKING_MED)"
    assert ps.NB3_PARAMS["strict_model"] and ps.NB3_PARAMS["image_resolution"] == "2k"


def test_image_jobs_skip_accounts_on_old_extension():
    from flowboard.worker.processor import _nb3_unfit_accounts

    class C:
        def __init__(self, key, ver):
            self.key, self._extension_version = key, ver

    class Pool:
        def __init__(self, cs):
            self.cs = cs

        def connected_clients(self):
            return self.cs

        def key_of(self, c):
            return c.key

    pool = Pool([C("new@x", "0.2.11"), C("old@x", "0.2.0")])
    assert _nb3_unfit_accounts(pool, "gen_image", {}) == ["old@x"]
    assert _nb3_unfit_accounts(pool, "edit_image", {"image_model": "NANO_BANANA_3"}) == ["old@x"]
    assert _nb3_unfit_accounts(pool, "gen_image", {"image_model": "NANO_BANANA_2"}) == ["old@x"]
    from flowboard.worker.processor import _is_access_denied
    assert _is_access_denied("BOQ_RPC_5_NOT_FOUND — )]}' 106 [[\"wrb.fr\",\"ogiZ0b\"")
    assert _nb3_unfit_accounts(pool, "gen_video", {}) == []
    assert _nb3_unfit_accounts(Pool([C("old@x", "0.2.0")]), "gen_image", {}) == []


def test_quota_failure_waits_and_requeues(client, monkeypatch):
    """Owner 09/12: out-of-quota photos show "Chờ lượt" and re-queue once an account is free."""
    import io
    from PIL import Image
    from flowboard.db.models import KanbanCard, KanbanPhoto
    from flowboard.services import kanban_photoset as ps

    monkeypatch.setattr(ps, "start", lambda cid: None)
    b = _board(client)
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), "white").save(buf, "PNG")
    up = client.post("/api/upload-local", files={"file": ("w.png", buf.getvalue(), "image/png")}).json()
    c = client.post("/api/kanban/cards/photoset", json={
        "board_id": b["id"], "name": "Ivory Lily", "code": "PA_SPR27_18", "collection_key": "SPR27",
        "collection_name": "Spring 2027", "shape": "almond", "white_media_id": up["media_id"]}).json()
    with get_session() as s:
        card = s.get(KanbanCard, c["id"])
        card.photoset = {**card.photoset, "status": "partial"}
        s.add(card)
        for p in s.exec(__import__("sqlmodel").select(KanbanPhoto).where(KanbanPhoto.card_id == c["id"])).all():
            if not p.is_reference:
                p.status = "failed"
                p.reject = {"error": kb.friendly_error("failed: BOQ_QUOTA_DAILY — hết lượt")}
                s.add(p)
        s.commit()
    assert kb.is_quota_text("Tài khoản Flow hết lượt tạo ảnh hôm nay") and not kb.is_quota_text("API_502")
    monkeypatch.setattr(kb, "quota_state", lambda **kw: (False, 1796889900.0))
    assert ps.quota_tick() == 0
    got = client.get(f"/api/kanban/cards/{c['id']}").json()
    assert got["photoset"]["status"] == "waiting_quota" and got["photoset"]["step"].startswith("Chờ NB3: hết lượt Nano Banana 3")
    assert got["photo_counts"]["waiting"] == 5 and got["photo_counts"]["failed"] == 0
    assert got["quota_retry_at"] == 1796889900.0
    ran = []

    async def fake_run(cid, uid):
        ran.append(cid)

    monkeypatch.setattr(ps, "run", fake_run)
    monkeypatch.setattr(kb, "quota_state", lambda **kw: (True, None))

    async def go():
        n = ps.quota_tick()
        await asyncio.sleep(0)
        return n

    assert asyncio.run(go()) == 1 and ran == [c["id"]]
    got = client.get(f"/api/kanban/cards/{c['id']}").json()
    assert got["photo_counts"]["regenerating"] == 5 and got["photoset"]["status"] == "queued"


def test_nb3_only_edit_limit_and_fresh_first(monkeypatch):
    """Owner 11/12: ảnh lỗi -> tạo lại mới từ ảnh dáng chuẩn; mỗi ảnh sửa tối đa 1 lần; model hiện trên ảnh."""
    import asyncio
    from types import SimpleNamespace
    from flowboard.services import kanban as kb
    from flowboard.services import kanban_photoset as ps

    fresh = {"media_id": "a", "kind": "fresh", "model": "Nano Banana 3 (BELUGA_THINKING_MED)"}
    p = SimpleNamespace(history=[fresh, {"media_id": "b", "note": "Đã làm sạch: xoá"}], is_reference=False,
                        label="2 Tay nhẫn bạc", media_id="b", reject={"reason": "Sai design móng"})
    assert kb.edits_used(p) == 0 and kb.can_edit(p)
    assert kb.photo_model(p).startswith("Nano Banana 3")
    p.history = p.history + [{"media_id": "c", "kind": "edit", "model": "Nano Banana 3"}]
    assert kb.edits_used(p) == 1 and not kb.can_edit(p)
    legacy = SimpleNamespace(history=[{"media_id": "a", "note": "Ảnh thô Nano Banana 3"},
                                      {"media_id": "x", "note": "Tạo lại lần 2"}])
    assert kb.edits_used(legacy) == 1
    assert ps.is_nb3_label("Nano Banana 3 (BELUGA_THINKING_MED)") is True
    assert ps.is_nb3_label("Nano Banana 2.1 (BELUGA) · NB3 hết lượt → chạy bằng 2.1") is False
    assert ps.is_nb3_label("GPT Image") is False and ps.is_nb3_label("") is None
    assert all(m == ps.MODEL for _lvl, m in ps.UNSAFE_LADDER)

    async def fake_analyse(*a, **k):
        return {"analysis": "Đổi chỗ ngón trỏ/áp út", "prompt": "swap index and ring designs back"}
    monkeypatch.setattr(kb, "_analyse", fake_analyse)
    monkeypatch.setattr(ps, "_node_media", lambda nid: "POSE02")
    monkeypatch.setattr(ps, "read_design", lambda *a: asyncio.sleep(0, ps._fallback_design()))
    monkeypatch.setattr(ps, "_media_path", lambda mid: asyncio.sleep(0, None))
    plan = asyncio.run(kb._plan_regen(p, None, "W"))
    assert plan["mode"] == "fresh" and plan["source"] == "POSE02" and "swap index" in plan["prompt"]
    # Ảnh không có ảnh dáng chuẩn + đã sửa 1 lần -> không cho sửa nữa
    q = SimpleNamespace(history=p.history, label="Ảnh lạ", media_id="c", reject={"reason": "x"})
    try:
        asyncio.run(kb._plan_regen(q, None, "W"))
        raise AssertionError("must refuse a 2nd edit")
    except RuntimeError as exc:
        assert "EDIT_LIMIT" in str(exc)


def test_processor_nb3_only_rotates_never_downgrades(monkeypatch):
    """Owner 11/12: _nb3_only -> hết lượt NB3 đổi tài khoản khác, không chạy NB2.1; hết cả -> NB3_QUOTA_WAIT."""
    import asyncio
    from flowboard.worker import processor as pr

    class C:
        def __init__(self, k):
            self.k, self.connected, self._extension_version = k, True, "0.2.15"

    a, b = C("a@x"), C("b@x")
    out: dict = {}

    class Pool:
        _state = {"model_out": {}, "exhausted": {}}

        def connected_clients(self):
            return [a, b]

        def key_of(self, c):
            return c.k

        def model_out(self, c, m):
            return f"{c.k}|{m}" in out

        def mark_model_out(self, c, m, err=""):
            out[f"{c.k}|{m}"] = 1
            self._state["model_out"][f"{c.k}|{m}"] = {"until": 9e18}

        def mark_exhausted(self, *a):
            raise AssertionError("NB3-only must not mark the whole account")

        def pick_client(self, lane, exclude=(), rotating=False, **kw):
            return next((c for c in (a, b) if c.k not in exclude), None)

        def current(self):
            return a

        def _exhausted(self, key, now=None):
            return None

        def record_switch(self, *a):
            pass

        def mark_running(self, *a):
            pass

        import contextlib

        @contextlib.contextmanager
        def hold(self, *a):
            yield

        @contextlib.contextmanager
        def pin(self, *a):
            yield

        def account_lock(self, lane, key):
            return asyncio.Lock()

    pool = Pool()
    monkeypatch.setattr("flowboard.services.flow_client.account_pool", pool)
    monkeypatch.setattr(pr, "IMAGE_GAP_RANGE", (0.0, 0.0))
    calls = []

    async def handler(params):
        calls.append((params["image_model"], params.get("strict_model")))
        return {}, "BOQ_QUOTA_DAILY RESOURCE_EXHAUSTED"

    res, err = asyncio.run(pr._run_on_accounts(handler, "edit_image",
                                               {"image_model": "NANO_BANANA_3", "_nb3_only": True}))
    assert calls == [("NANO_BANANA_3", True), ("NANO_BANANA_3", True)]
    assert err.startswith("NB3_QUOTA_WAIT")
    from flowboard.services import kanban as kb
    assert kb.is_quota_text(err) and "Chờ Nano Banana 3" in kb.friendly_error(err)


def test_box_prompt_fresh_and_shape_aware():
    from flowboard.services import kanban_photoset as ps
    for shape in ("square", "oval", "coffin", "almond"):
        p = ps.box_prompt("Violet Dream", shape)
        assert "keep every nail" not in p.lower()
        assert shape.upper() in p
        assert "75%" in p and "Handora Nails" in p
        assert "fresh" in p
    assert "NO point" in ps.box_prompt("x", "square")


# ── 12/12: flag "regenerating" must never outlive its job ─────────────────

def _regen_photo(client, code, rid=None, label="Hộp"):
    b = _board(client)
    c = client.post("/api/kanban/cards", json={"board_id": b["id"], "code": code, "photos": [
        {"label": "Nền trắng", "media_id": "aaa1", "is_reference": True},
        {"label": label, "media_id": "bbb2"}]}).json()
    pid = next(p["id"] for p in c["photos"] if p["label"] == label)
    from flowboard.db.models import KanbanPhoto
    with get_session() as s:
        p = s.get(KanbanPhoto, pid)
        p.status, p.request_id = "regenerating", rid
        s.add(p)
        s.commit()
    return pid


def _mk_req(status, error=None):
    with get_session() as s:
        r = Request(node_id=None, type="edit_image", params={}, status=status, error=error)
        s.add(r)
        s.commit()
        s.refresh(r)
        return r.id


def _photo_state(pid):
    from flowboard.db.models import KanbanPhoto
    with get_session() as s:
        p = s.get(KanbanPhoto, pid)
        return p.status, p.request_id, p.media_id, dict(p.reject or {})


def test_stale_sweep_job_failed_releases_and_allows_retry(client, monkeypatch):
    pid = _regen_photo(client, "S1", _mk_req("failed", "UNUSUAL_ACTIVITY: Google chặn tài khoản"))
    assert kb.sweep_stale_regenerating(max_age_s=-1) == 1
    st, rid, media, rej = _photo_state(pid)
    assert st == "failed" and media == "bbb2" and rej["error"]
    started = []
    monkeypatch.setattr(kb, "start_regenerate", lambda p, model=None: started.append(p))
    assert client.post(f"/api/kanban/photos/{pid}/regenerate").status_code == 200  # no reason needed after a dead job
    assert started == [pid]
    assert client.post(f"/api/kanban/photos/{pid}/reject", json={"reason": "x"}).status_code in (200, 409)


def test_stale_sweep_server_restart_lost_task(client):
    pid = _regen_photo(client, "S2", None)  # request_id None, no task in this process, no photoset job
    assert kb.sweep_stale_regenerating() == 0  # fresh (<20 min): left alone
    assert kb.sweep_stale_regenerating(max_age_s=-1) == 1
    st, rid, media, rej = _photo_state(pid)
    assert st == "failed" and rid is None and media == "bbb2" and "mất" in rej["error"]


def test_stale_sweep_timeout_and_missing_request(client):
    p1 = _regen_photo(client, "S3", _mk_req("timeout", "timeout"), "Tay")
    p2 = _regen_photo(client, "S4", 999999)
    assert kb.sweep_stale_regenerating(max_age_s=-1) == 2
    assert _photo_state(p1)[0] == "failed" and _photo_state(p2)[0] == "failed"


def test_stale_sweep_keeps_live_jobs(client):
    queued = _regen_photo(client, "S5", _mk_req("running"))
    planning = _regen_photo(client, "S6", None)
    kb._ACTIVE_REGEN.add(planning)
    try:
        assert kb.sweep_stale_regenerating(max_age_s=-1) == 0
    finally:
        kb._ACTIVE_REGEN.discard(planning)
    assert _photo_state(queued)[0] == "regenerating" and _photo_state(planning)[0] == "regenerating"


def test_photoset_job_error_releases_its_photos(client, monkeypatch):
    from flowboard.services import kanban_photoset as ps
    pid = _regen_photo(client, "S7", None)
    with get_session() as s:
        from flowboard.db.models import KanbanPhoto
        cid = s.get(KanbanPhoto, pid).card_id
    async def boom(card_id, user_id):
        raise KeyError("top")
    monkeypatch.setattr(ps, "_run", boom)
    asyncio.run(ps.run(cid, None))
    st, _r, media, rej = _photo_state(pid)
    assert st == "failed" and media == "bbb2" and "top" in rej["error"]


def test_valentine_gate(client, monkeypatch):
    import asyncio
    from flowboard.services import kanban_photoset as ps
    b = _board(client)
    ids = [client.post("/api/kanban/cards", json={"board_id": b["id"], "code": code}).json()["id"]
           for code in ("QB_VLT_40", "PA_VLT27_17")]
    events = []
    async def run(cid, uid):
        events.append(cid)
    async def sleep(seconds):
        events.append(round(seconds))
    monkeypatch.setattr(ps, "_run", run)
    monkeypatch.setattr(ps, "_valentine_ready", 0)
    monkeypatch.setattr(ps, "SEM_SETTLE_S", 0)
    monkeypatch.setattr(ps.kb, "quota_state", lambda nb3: (nb3, None))
    monkeypatch.setattr(ps.random, "uniform", lambda a, b: (a+b)/2)
    monkeypatch.setattr(ps.asyncio, "sleep", sleep)
    async def check():
        for cid in ids:
            await ps._run_paced(cid, None)
    asyncio.run(check())
    assert events == [0, ids[0], 75, ids[1]]


def test_photoset_priority_sem_pa_before_qb(monkeypatch):
    import asyncio
    from flowboard.services import kanban_photoset as ps
    monkeypatch.setattr(ps, "SEM_SETTLE_S", 0.02)

    order = []

    async def job(name, key, sem, hold=0):
        async with sem.acquire(key):
            order.append(name)
            await asyncio.sleep(hold)

    async def main():
        sem = ps._PrioSem(1)
        t0 = asyncio.create_task(job("first", ps.card_priority("QB_VLT_46", 237, 104), sem, 0.1))
        await asyncio.sleep(0.05)
        ts = [asyncio.create_task(job(n, ps.card_priority(c, p, i), sem))
              for n, c, p, i in [("qb58", "QB_VLT_58", 200, 128), ("pa19", "PA_VLT27_19", 253, 151),
                                 ("pa11", "PA_VLT27_11", 226, 120), ("qbspr", "QB_SPR_01", 10, 5),
                                 ("pa_spr", "PA_SPR27_03", 300, 9)]]
        await asyncio.gather(t0, *ts)

    asyncio.run(main())
    assert order == ["first", "pa11", "pa19", "pa_spr", "qbspr", "qb58"]
