"""Ads Scale (/api/as/*) với tmp STORAGE_DIR."""
import sqlite3

import pytest

from flowboard.routes import ads_scale as sc


@pytest.fixture()
def scale(tmp_path, monkeypatch):
    d = tmp_path / "ads_scale"
    monkeypatch.setattr(sc, "AS_DIR", d)
    monkeypatch.setattr(sc, "DB_FILE", d / "scale.sqlite")
    monkeypatch.setattr(sc, "MEDIA", d / "media")
    al = tmp_path / "ads_library"
    al.mkdir()
    monkeypatch.setattr(sc, "AL_DB", al / "ads_library.sqlite")
    monkeypatch.setattr(sc, "_tls", sc.threading.local())
    db = sqlite3.connect(al / "ads_library.sqlite")
    db.executescript(r"""
    create table creatives(creative_key text primary key, thumb_path text, file_path text, subject text, format text, offer_image text, concept_id text);
    create table tests(creative_key text, spend real, value real, result text);
    create table concepts(concept_id text primary key, name text, label text);
    create table concept_names(concept_id text primary key, name text);
    insert into creatives values ('i:a','media\img\a.jpg',null,'hand',null,null,'hand'),('i:b',null,null,null,null,null,'x');
    insert into tests values ('i:a',400,800,'win'),('i:b',100,20,'loss');
    insert into concepts values ('hand','Tay','win'),('x','X','stop');
    """)
    db.commit()
    db.close()
    (tmp_path / "secret.txt").write_text("x")


def test_flow(client, scale, tmp_path):
    m = client.get("/api/as/meta").json()
    assert len(m["presets"]) == 10 and m["n_jobs"] == 0
    c = client.get("/api/as/candidates").json()["items"]
    assert [x["key"] for x in c] == ["i:a"] and c[0]["win_score"] == 100 and c[0]["thumb"] == "img/a.jpg"

    j = client.post("/api/as/jobs", json={"kind": "scale", "source_key": "i:a"}).json()
    jid = j["id"]
    assert j["status"] == "draft"
    assert client.post("/api/as/jobs", json={"kind": "bad", "source_key": "x"}).status_code == 422
    q = client.post(f"/api/as/jobs/{jid}/queue").json()
    assert q["status"] == "queued"
    assert len(client.get("/api/as/jobs?status=queued").json()["items"]) == 1
    p = client.patch(f"/api/as/jobs/{jid}", json={"step": 3, "analysis_json": {"a": 1}}).json()
    assert p["step"] == 3 and p["analysis_json"] == {"a": 1}

    its = client.post(f"/api/as/jobs/{jid}/items", json=[{"product_handle": "h1"}, {"product_handle": "h2"}]).json()["items"]
    assert len(its) == 2
    iid = its[0]["id"]
    r = client.post(f"/api/as/items/{iid}/image", files={"file": ("x.png", b"\x89PNG123", "image/png")}).json()
    assert r["image_path"].endswith(".png")
    assert client.get(f"/api/as/media/{r['image_path']}").content == b"\x89PNG123"
    import time as _t; _t.sleep(0.01)
    r2 = client.post(f"/api/as/items/{iid}/image", files={"file": ("x.png", b"\x89PNG456", "image/png")}).json()
    assert r2["image_path"] != r["image_path"]  # làm lại -> URL mới (tránh cache Cloudflare)
    assert client.get(f"/api/as/media/{r['image_path']}").status_code == 404
    r = r2
    assert client.get("/api/as/media/..%2F..%2Fsecret.txt").status_code in (400, 404)

    assert client.post(f"/api/as/items/{iid}/decision", json={"decision": "reject"}).status_code == 422
    assert client.post(f"/api/as/items/{iid}/decision", json={"decision": "reject", "reason": "móng sai"}).json()["status"] == "rejected"
    assert client.post(f"/api/as/items/{iid}/decision", json={"decision": "approve"}).json()["status"] == "approved"
    assert client.post(f"/api/as/items/{iid}/redo").json()["status"] == "redo"
    assert len(client.get(f"/api/as/jobs/{jid}").json()["items"]) == 2
    assert client.post(f"/api/as/jobs/{jid}/cancel").json()["status"] == "cancelled"


def test_feed(client, scale):
    ads = [{"id": "1", "brand": "Ersa", "type": "image", "ad_kind": "sale", "days_running": 30, "win_signal": 1, "active": 1},
           {"id": "2", "brand": "Glam", "type": "video", "ad_kind": "ugc", "active": 0}]
    assert client.post("/api/as/feed/import", json=ads).json()["upserted"] == 2
    client.post("/api/as/feed/import", json=[{"id": "1", "brand": "Ersa", "days_running": 31}])
    assert client.get("/api/as/feed").json()["total"] == 2
    assert client.get("/api/as/feed?brand=Ersa&win=1").json()["items"][0]["days_running"] == 31
    assert client.get("/api/as/feed?active=0").json()["total"] == 1
    assert {x["key"] for x in client.get("/api/as/feed/facets").json()["brand"]} == {"Ersa", "Glam"}
    r = client.post("/api/as/feed/media", data={"path": "../a/b.jpg"}, files={"file": ("b.jpg", b"xx")})
    assert r.json()["path"] == "feed/a/b.jpg"


def _png():
    import io
    from PIL import Image
    b = io.BytesIO()
    Image.new("RGB", (40, 30), (200, 10, 10)).save(b, "PNG")
    return b.getvalue()


def test_sources_and_ext_job(client, scale, monkeypatch):
    r = client.post("/api/as/sources", files={"file": ("a.png", _png(), "image/png")}).json()
    assert r["path"].startswith("ext/") and r["path"].endswith(".jpg") and (r["width"], r["height"]) == (40, 30)
    assert client.get(f"/api/as/media/{r['path']}").status_code == 200
    assert client.post("/api/as/sources", files={"file": ("a.png", b"notimg", "image/png")}).status_code == 422
    pages = {"http://x/a.png": (_png(), "image/png"),
             "http://x/p": (b'<meta property="og:image" content="/a.png">', "text/html")}
    monkeypatch.setattr(sc, "_fetch", lambda u: pages[u])
    u = client.post("/api/as/sources", json={"url": "http://x/a.png"}).json()
    assert u["sha"] == r["sha"] and u["src_url"] == "http://x/a.png"
    assert client.post("/api/as/sources", json={"url": "http://x/p"}).json()["sha"] == r["sha"]
    monkeypatch.setattr(sc, "_fetch", lambda u: (b"hi", "text/plain"))
    assert client.post("/api/as/sources", json={"url": "http://x/t"}).status_code == 422
    j = client.post("/api/as/jobs", json={"kind": "clone", "source_key": "ext:" + r["path"],
                                          "params": {"origin": "external", "thumb": r["path"]}}).json()
    assert j["params_json"]["origin"] == "external"
    assert client.post("/api/as/jobs", json={"kind": "scale", "source_key": "ext:x"}).status_code == 422


def test_brand(client, scale):
    assert client.get("/api/as/brand").json() == {}
    assert client.put("/api/as/brand", json={"colors": ["#fff"]}).json()["ok"]
    assert client.get("/api/as/brand").json() == {"colors": ["#fff"]}
    assert client.get("/api/as/brand/page").status_code == 404
    client.post("/api/as/brand/file", data={"path": "brand-guideline.html"}, files={"file": ("g.html", b"<b>x</b>")})
    assert client.get("/api/as/brand/page").text == "<b>x</b>"
    assert client.post("/api/as/brand/file", data={"path": "../evil.txt"}, files={"file": ("e", b"x")}).status_code == 400


def test_item_parts(client, scale):
    j = client.post("/api/as/jobs", json={"kind": "scale", "source_key": "i:a"}).json()
    iid = client.post(f"/api/as/jobs/{j['id']}/items", json=[{"idx": 0}]).json()["items"][0]["id"]
    assert client.post(f"/api/as/items/{iid}/part", data={"kind": "nope"}, files={"file": ("x.png", b"\x89PNG", "image/png")}).status_code == 422
    r = client.post(f"/api/as/items/{iid}/part", data={"kind": "mood1", "label": "Ảnh mood 1"}, files={"file": ("x.png", b"\x89PNG1", "image/png")}).json()
    assert r["parts"][0]["kind"] == "mood1" and r["parts"][0]["label"] == "Ảnh mood 1"
    p1 = r["parts"][0]["path"]
    assert client.get(f"/api/as/media/{p1}").content == b"\x89PNG1"
    r = client.post(f"/api/as/items/{iid}/part", data={"kind": "mood1"}, files={"file": ("x.png", b"\x89PNG2", "image/png")}).json()
    r = client.post(f"/api/as/items/{iid}/part", data={"kind": "compose"}, files={"file": ("x.jpg", b"\xff\xd8\xffJ", "image/jpeg")}).json()
    assert [x["kind"] for x in r["parts"]] == ["mood1", "compose"] and r["parts"][1]["path"].endswith(".jpg")
    assert client.get(f"/api/as/media/{p1}").status_code == 404  # ảnh cũ cùng kind đã xoá
    r = client.delete(f"/api/as/items/{iid}/parts").json()
    assert r["parts"] == []
