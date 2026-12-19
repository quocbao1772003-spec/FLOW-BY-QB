"""Thư viện mail (/api/ml/*): dựng SQLite mẫu nhỏ đúng schema build_db.py rồi gọi API."""
import json
import sqlite3

import pytest

from flowboard.routes import mail_library as ml

SCHEMA = """
create table brands(slug text primary key, name text, domain text, visible_count int, hidden_count int, pulled_at text);
create table mails(key text primary key, brand text, post_slug text, subject text, preheader text, sent_at text,
  sent_date text, dow int, hour_et int, template text, template_vi text, hero text, occasion text, offer_type text,
  offer_value text, has_model int, sections text, palette text, cta_count int, notes_vi text,
  shot text, shot_w int, shot_h int, thumb text, html text);
"""


def _m(brand, slug, subj, sent_at, **kw):
    d = dict(brand=brand, post_slug=slug, subject=subj, preheader="pre " + slug, sent_at=sent_at, sent_date=sent_at[:10], dow=0, hour_et=13,
             template=None, template_vi=None, hero=None, occasion=None, offer_type=None, offer_value=None, has_model=None,
             sections="[]", palette="[]", cta_count=None, notes_vi=None, shot=None, shot_w=None, shot_h=None, thumb=None, html=None)
    d.update(kw)
    d["key"] = f"{brand}/{slug}"
    return d


@pytest.fixture()
def mlib(tmp_path, monkeypatch):
    d = tmp_path / "mail_library"
    (d / "media" / "html" / "glam").mkdir(parents=True)
    (d / "media" / "thumb" / "glam").mkdir(parents=True)
    (d / "media" / "html" / "glam" / "a.html").write_text("<html><script>x</script>hi</html>")
    (d / "media" / "thumb" / "glam" / "a.jpg").write_bytes(b"\xff\xd8\xff")
    (tmp_path / "secret.txt").write_text("x")
    db = sqlite3.connect(d / "mail_library.sqlite")
    db.executescript(SCHEMA)
    db.execute("insert into brands values ('glam','Glam','glamnetic.com',3,10,'2026-12-18')")
    rows = [
        _m("glam", "a", "35% Off Green Holiday Nails", "2026-12-08T13:04:00-05:00", template="sale", template_vi="Sale giảm %", occasion="christmas",
           offer_type="percent", offer_value="35", has_model=1, sections=json.dumps(["hero", "grid"]), palette=json.dumps(["#112233"]),
           thumb="thumb/glam/a.jpg", html="html/glam/a.html", dow=1, hour_et=13),
        _m("glam", "b", "New icons", "2026-12-10T09:00:00-05:00", template="launch", template_vi="Ra mắt", occasion="christmas", has_model=0, dow=3, hour_et=9),
        _m("glam", "c", "Untagged mail", "2026-11-20T09:00:00-05:00", dow=4, hour_et=9),
    ]
    for r in rows:
        db.execute(f"insert into mails ({','.join(r)}) values ({','.join('?' * len(r))})", list(r.values()))
    db.commit()
    db.close()
    monkeypatch.setattr(ml, "ML_DIR", d)
    monkeypatch.setattr(ml, "DB_FILE", d / "mail_library.sqlite")
    monkeypatch.setattr(ml, "_tls", ml.threading.local())
    return d


def test_missing_db_is_empty_not_500(client, tmp_path, monkeypatch):
    monkeypatch.setattr(ml, "DB_FILE", tmp_path / "nope.sqlite")
    monkeypatch.setattr(ml, "_tls", ml.threading.local())
    for u in ("/api/ml/meta", "/api/ml/facets", "/api/ml/mails", "/api/ml/calendar", "/api/ml/templates"):
        r = client.get(u)
        assert r.status_code == 200 and r.json()["missing"] is True
    assert client.get("/api/ml/mails/glam/a").status_code == 404


def test_meta_and_list(client, mlib):
    m = client.get("/api/ml/meta").json()
    assert m["total"] == 3 and m["d0"] == "2026-11-20" and m["tagged"] == 2 and m["brands"][0]["n"] == 3
    r = client.get("/api/ml/mails").json()
    assert r["total"] == 3 and [x["key"] for x in r["items"]] == ["glam/b", "glam/a", "glam/c"]
    assert client.get("/api/ml/mails?sort=old").json()["items"][0]["key"] == "glam/c"
    assert client.get("/api/ml/mails?per=1&page=2").json()["items"][0]["key"] == "glam/a"
    assert client.get("/api/ml/mails?sort=bogus").status_code == 422


def test_filters(client, mlib):
    assert client.get("/api/ml/mails?template=sale").json()["total"] == 1
    assert client.get("/api/ml/mails?occasion=christmas&has_model=1").json()["items"][0]["key"] == "glam/a"
    assert client.get("/api/ml/mails?d0=2026-12-09").json()["total"] == 1
    assert client.get("/api/ml/mails?d1=2026-11-30").json()["total"] == 1
    assert client.get("/api/ml/mails", params={"q": "icons"}).json()["total"] == 1
    assert client.get("/api/ml/mails", params={"q": "pre b"}).json()["total"] == 1  # tìm cả preheader
    assert client.get("/api/ml/mails?month=2026-11").json()["total"] == 1


def test_facets_cross_filter(client, mlib):
    f = client.get("/api/ml/facets?template=sale").json()
    assert f["total"] == 1
    assert {x["key"]: x["n"] for x in f["template"]} == {"sale": 1, "launch": 1, "": 1}  # bỏ qua nhóm của chính nó
    assert {x["key"]: x["n"] for x in f["occasion"]} == {"christmas": 1}
    assert [x["key"] for x in f["month"]] == ["2026-12"]
    assert {x["key"]: x["n"] for x in client.get("/api/ml/facets").json()["has_model"]} == {"1": 1, "0": 1, "": 1}


def test_detail(client, mlib):
    d = client.get("/api/ml/mails/glam/a").json()
    assert d["sections"] == ["hero", "grid"] and d["palette"] == ["#112233"] and d["brand_name"] == "Glam"
    assert d["permalink"] == "https://milled.com/glam/a"
    assert client.get("/api/ml/mails/glam/zzz").status_code == 404


def test_calendar_and_templates(client, mlib):
    c = client.get("/api/ml/calendar").json()
    assert [x["date"] for x in c["days"]] == ["2026-11-20", "2026-12-08", "2026-12-10"]
    assert c["days"][1]["occasions"] == [{"key": "christmas", "n": 1}]
    assert sum(x["n"] for x in c["weeks"]) == 3 and {x["h"]: x["n"] for x in c["hours"]} == {13: 1, 9: 2}
    assert client.get("/api/ml/calendar?d0=2026-12-01").json()["days"][0]["date"] == "2026-12-08"
    t = client.get("/api/ml/templates").json()["items"]
    assert [x["key"] for x in t][:2] in (["sale", "launch"], ["launch", "sale"]) and t[-1]["key"] == "" and t[-1]["name"] == "Chưa gắn khuôn"
    assert t[0]["examples"][0]["key"].startswith("glam/")


def test_media(client, mlib):
    h = client.get("/api/ml/media/html/glam/a.html")
    assert h.status_code == 200 and h.headers["content-type"].startswith("text/html")
    assert "default-src 'none'" in h.headers["content-security-policy"] and "script-src" not in h.headers["content-security-policy"]
    assert client.get("/api/ml/media/thumb/glam/a.jpg").status_code == 200
    assert client.get("/api/ml/media/thumb/glam/nope.jpg").status_code == 404
    assert client.get("/api/ml/media/..%2F..%2Fsecret.txt").status_code in (400, 404)


def test_dash_404_then_served(client, tmp_path, monkeypatch):
    monkeypatch.setattr(ml, "ML_DIR", tmp_path)
    assert client.get("/api/ml/dash").status_code == 404
    (tmp_path / "dash.json").write_text(json.dumps({"note": "n", "mails": [], "avg": {}, "source": "local"}), encoding="utf-8")
    r = client.get("/api/ml/dash")
    assert r.status_code == 200 and r.json()["source"] == "local"
    (tmp_path / "dash.json").write_text("{bad", encoding="utf-8")
    assert client.get("/api/ml/dash").status_code == 404
