"""Feed đối thủ v2 (/api/af/*) với tmp STORAGE_DIR."""
import pytest

from flowboard.routes import ads_scale as sc


@pytest.fixture()
def feedenv(tmp_path, monkeypatch):
    d = tmp_path / "ads_scale"
    monkeypatch.setattr(sc, "AS_DIR", d)
    monkeypatch.setattr(sc, "DB_FILE", d / "scale.sqlite")
    monkeypatch.setattr(sc, "MEDIA", d / "media")
    monkeypatch.setattr(sc, "_tls", sc.threading.local())


def _ads():
    return [
        {"id": "a1", "brand": "Ersa", "start_date": "2026-11-01", "days_running": 90, "versions": 10, "reposts": 5, "active": 1,
         "type": "image", "ad_kind": "sale", "platforms": ["facebook", "instagram"], "target": None,
         "target_json": {"has_data": True, "ages": "18-65+"}, "media_list": ["feed/a1_1.jpg"]},
        {"id": "a2", "brand": "Ersa", "start_date": "2026-12-01", "days_running": 2, "versions": 1, "active": 1, "type": "video"},
        {"id": "a3", "brand": "Glamnetic", "start_date": "2026-10-01", "days_running": 40, "versions": 3, "active": 0, "type": "dpa", "ad_kind": "product"},
        {"id": "a4", "brand": "Glamnetic", "start_date": "2026-11-20", "days_running": 12, "versions": 2, "active": 1, "type": "image", "ad_kind": "sale"},
    ]


def test_competitors(client, feedenv):
    r = client.post("/api/af/competitors", json={"input": "https://www.facebook.com/ads/library/?active_status=all&view_all_page_id=12345678&q=ersa", "name": "Ersa"}).json()
    it = r["item"]
    assert it["page_id"] == "12345678" and it["name"] == "Ersa" and it["scrape_now"] == 1 and it["status"] == "pending"
    # trùng page id
    r2 = client.post("/api/af/competitors", json={"input": "12345678"}).json()
    assert r2["existing"] and r2["item"]["id"] == it["id"]
    # trùng tên khác hoa thường
    assert client.post("/api/af/competitors", json={"input": "ERSA"}).json()["existing"]
    # tên mới + link facebook
    n = client.post("/api/af/competitors", json={"input": "Dashing Diva"}).json()["item"]
    assert n["query"] == "Dashing Diva" and n["page_id"] is None
    f = client.post("/api/af/competitors", json={"input": "https://facebook.com/glamnetic"}).json()["item"]
    assert f["name"] == "glamnetic"
    assert client.post("/api/af/competitors", json={"input": "https://evil.com/x"}).status_code == 422
    assert client.post("/api/af/competitors", json={"input": " "}).status_code == 422

    assert len(client.get("/api/af/competitors?due=1").json()["items"]) == 3
    p = client.patch(f"/api/af/competitors/{it['id']}", json={"scrape_now": 0, "status": "ok", "n_ads": 5, "last_scraped": sc._now(), "bogus": 1}).json()["item"]
    assert p["status"] == "ok" and p["n_ads"] == 5
    due = [c["name"] for c in client.get("/api/af/competitors?due=1").json()["items"]]
    assert "Ersa" not in due
    assert client.delete(f"/api/af/competitors/{n['id']}").json()["ok"]
    assert "Dashing Diva" not in [c["name"] for c in client.get("/api/af/competitors?due=1").json()["items"]]
    assert client.patch("/api/af/competitors/999", json={}).status_code == 404


def test_import_score_feed_facets(client, feedenv):
    assert client.post("/api/af/feed/import", json=_ads()).json()["upserted"] == 4
    a1 = client.get("/api/af/feed/item/a1").json()
    assert a1["score"] == 100 and a1["score_parts"]["label"] == "Rất hiệu quả" and a1["win_signal"] == 1
    assert a1["media_path"] is None and a1["platforms"] == ["facebook", "instagram"] and a1["target"]["has_data"] and a1["media_list"] == ["feed/a1_1.jpg"]
    a2 = client.get("/api/af/feed/item/a2").json()
    assert a2["score"] == 14 and a2["score_parts"]["label"] == "Chưa rõ" and a2["win_signal"] == 0 and a2["target"] == {"has_data": False}
    a3 = client.get("/api/af/feed/item/a3").json()
    assert a3["score"] == 30  # 22.2 + 7.5
    # upsert giữ dữ liệu cũ, tính lại score
    client.post("/api/af/feed/import", json=[{"id": "a2", "days_running": 90}])
    a2 = client.get("/api/af/feed/item/a2").json()
    assert a2["type"] == "video" and a2["score"] == 62

    # sort mặc định newest
    ids = [x["id"] for x in client.get("/api/af/feed").json()["items"]]
    assert ids == ["a2", "a4", "a1", "a3"]
    # type nhiều giá trị + newest
    r = client.get("/api/af/feed?type=image&type=video&sort=newest").json()
    assert r["total"] == 3 and [x["id"] for x in r["items"]] == ["a2", "a4", "a1"]
    assert client.get("/api/af/feed?type=image").json()["total"] == 2
    assert [x["id"] for x in client.get("/api/af/feed?sort=score").json()["items"]][0] == "a1"
    assert [x["id"] for x in client.get("/api/af/feed?sort=days").json()["items"]][0] in ("a1", "a2")
    assert [x["id"] for x in client.get("/api/af/feed?sort=versions").json()["items"]][0] == "a1"
    assert client.get("/api/af/feed?brand=Ersa&brand=Glamnetic").json()["total"] == 4
    assert client.get("/api/af/feed?brand=Glamnetic&active=1").json()["total"] == 1
    assert client.get("/api/af/feed?min_score=60").json()["total"] >= 1

    sib = client.get("/api/af/feed/item/a4").json()["siblings"]
    assert [s["id"] for s in sib] == []  # a3 là dpa/product, khác ad_kind
    assert client.get("/api/af/feed/item/nope").status_code == 404

    f = client.get("/api/af/facets").json()
    assert f["total"] == 4 and {x["key"]: x["n"] for x in f["brand"]} == {"Ersa": 2, "Glamnetic": 2}
    assert {x["key"]: x["n"] for x in f["type"]}["image"] == 2 and f["competitors"] == 0


def test_media_prefix(client, feedenv):
    client.post("/api/af/feed/import", json=[{"id": "m1", "brand": "X", "media_path": "m1.jpg", "thumb_path": "feed/m1_t.jpg", "media_list": ["m1_1.jpg"]}])
    r = client.get("/api/af/feed/item/m1").json()
    assert r["media_path"] == "feed/m1.jpg" and r["thumb_path"] == "feed/m1_t.jpg" and r["media_list"] == ["feed/m1_1.jpg"]
