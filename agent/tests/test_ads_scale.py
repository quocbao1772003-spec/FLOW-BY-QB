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
