"""Thư viện Ads (/api/al/*): dựng SQLite mẫu nhỏ đúng cột đang dùng của ads_library.sqlite rồi gọi API."""
import json
import sqlite3
from datetime import date, timedelta

import pytest

from flowboard.routes import ads_library as al

SCHEMA = """
create table campaigns(campaign_id text primary key, name text, budget_mode text);
create table adsets(adset_id text primary key, campaign_id text, name text);
create table ads(ad_id text primary key, adset_id text, campaign_id text, creative_key text, name text, effective_status text,
  created_time text, primary_text text, headline text, cta text, link text);
create table creatives(creative_key text primary key, kind text, file_path text, thumb_path text, width int, height int,
  first_date text, last_date text, spend real, concept_id text, format text, subject text, season text, style text, main_color text,
  offer_image text, offer_copy text, copy_angle text, text_area_pct real);
create table metrics_daily(ad_id text, date text, spend real, value real, purchases int);
create table metrics_segment_daily(ad_id text, date text, segment text, spend real, value real);
create table concepts(concept_id text primary key, name text, description text, label text, n_creatives int, n_tests int, n_wins int,
  spend real, roas real, seasons text);
create table concept_names(concept_id text primary key, name text, description text);
create table tests(creative_key text, adset_id text, campaign_id text, spend real, value real, purchases int, result text,
  primary key(creative_key, adset_id));
create table test_reasons(creative_key text, adset_id text, reason_codes text, evidence text, pair_note text, timing text,
  page_type text, funnel_break text, primary key(creative_key, adset_id));
create table concept_conditions(concept_id text primary key, conditions text, top_loss_codes text, fix_hint text);
create table season_playbook(season_key text, season_name text, holiday_next text, window_open text, kind text, concept_id text,
  creative_key text, n_tests int, n_wins int, spend real, roas real, conditions text, loss_codes text, fix_hint text, best_lead text,
  confidence text, primary key(season_key, kind, concept_id, creative_key));
create table shopify_ref(key text primary key, value text, note text);
create table meta(key text primary key, value text);
"""


@pytest.fixture()
def adslib(tmp_path, monkeypatch):
    d = tmp_path / "ads_library"
    (d / "media" / "img").mkdir(parents=True)
    (d / "media" / "img" / "a.jpg").write_bytes(b"\xff\xd8\xff")
    (tmp_path / "secret.txt").write_text("x")
    db = sqlite3.connect(d / "ads_library.sqlite")
    db.executescript(SCHEMA)
    nxt = (date.today() + timedelta(days=40)).isoformat()
    past = (date.today() - timedelta(days=40)).isoformat()
    db.executemany("insert into campaigns values (?,?,?)", [("c1", "Camp CBO", "CBO"), ("c2", "Camp ASC", "ASC")])
    db.executemany("insert into adsets values (?,?,?)", [("s1", "c1", "Set 1"), ("s2", "c2", "Set 2")])
    db.executemany(
        "insert into creatives (creative_key,kind,file_path,thumb_path,spend,concept_id,season,last_date) values (?,?,?,?,?,?,?,?)",
        [
            ("i:aaa", "image", "media\\img\\a.jpg", "media\\img\\a.jpg", 500, "hand", "christmas", "2026-11-30"),
            ("i:bbb", "image", "media\\img\\b.jpg", "media\\img\\b.jpg", 200, "poster", "fall", "2026-10-01"),
            ("v:ccc", "video", None, None, 0, None, None, None),
        ],
    )
    db.executemany(
        "insert into ads (ad_id,adset_id,campaign_id,creative_key,effective_status,created_time,headline) values (?,?,?,?,?,?,?)",
        [("a1", "s1", "c1", "i:aaa", "ACTIVE", "2026-11-01", "Get the look"), ("a2", "s2", "c2", "i:bbb", "PAUSED", "2026-10-01", "Sale")],
    )
    db.executemany("insert into metrics_daily values (?,?,?,?,?)", [("a1", "2026-11-01", 100, 200, 5), ("a2", "2026-10-01", 50, 20, 0)])
    db.execute("insert into metrics_segment_daily values ('a1','2026-11-01','prospecting',80,150)")
    db.executemany(
        "insert into concepts values (?,?,?,?,?,?,?,?,?,?)",
        [("hand", "Tay đeo", "d", "win", 1, 3, 2, 500, 1.6, '["christmas"]'), ("poster", "Poster", "d", "stop", 1, 3, 0, 200, 0.4, "[]")],
    )
    db.execute("insert into concept_names values ('hand','Tay đeo + chú thích','d')")
    db.executemany(
        "insert into tests values (?,?,?,?,?,?,?)",
        [("i:aaa", "s1", "c1", 100, 200, 5, "win"), ("i:bbb", "s2", "c2", 50, 20, 0, "loss"), ("v:ccc", "s1", "c1", 5, 0, 0, "not_enough")],
    )
    db.execute("insert into test_reasons values ('i:aaa','s1',?,?,?,?,?,?)", (json.dumps(["W_DUNG_MUA"]), json.dumps({"roas": 2.0}), None, "dung_mua", "collection", None))
    db.execute("insert into test_reasons values ('i:bbb','s2',?,?,?,?,?,?)", (json.dumps(["LECH_MUA", "CAU_TRUC_CAMP"]), "{}", None, "lech", "dpa", None))
    db.execute("insert into concept_conditions values ('hand',?,?,?)", (json.dumps({"n_win": 2}), json.dumps([["KHAC", 1]]), "giữ SP cùng mùa"))
    db.executemany(
        "insert into season_playbook values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [
            ("valentine", "Valentine", nxt, nxt, "win", "hand", "i:aaa", 3, 2, 100, 2.0, "[]", "[]", "fix", "15-45", "vừa"),
            ("july4", "4/7", past, past, "loss", "hand", "i:bbb", 1, 0, 50, 0.4, "[]", '[["LECH_MUA",1]]', "fix", None, None),
        ],
    )
    db.executemany("insert into shopify_ref values (?,?,?)", [("breakeven_roas_meta", "1.07", ""), ("win_roas_meta", "1.3", "")])
    db.execute("insert into meta values ('built_at','2026-12-02')")
    db.commit()
    db.close()
    monkeypatch.setattr(al, "AL_DIR", d)
    monkeypatch.setattr(al, "DB_FILE", d / "ads_library.sqlite")
    monkeypatch.setattr(al, "_tls", al.threading.local())
    return d


def test_missing_db_is_503(client, tmp_path, monkeypatch):
    monkeypatch.setattr(al, "DB_FILE", tmp_path / "nope.sqlite")
    monkeypatch.setattr(al, "_tls", al.threading.local())
    assert client.get("/api/al/meta").status_code == 503


def test_meta_and_list(client, adslib):
    m = client.get("/api/al/meta").json()
    assert m["creatives"] == 3 and m["breakeven"] == 1.07 and m["spend"] == 150
    r = client.get("/api/al/creatives").json()
    assert r["total"] == 3  # v:ccc có test chi 5
    assert r["items"][0]["key"] == "i:aaa" and r["items"][0]["label"] == "win" and r["items"][0]["roas"] == 2.0
    assert r["items"][0]["thumb"] == "img/a.jpg" and r["items"][0]["concept_name"] == "Tay đeo + chú thích"


def test_filters_and_facets(client, adslib):
    assert client.get("/api/al/creatives?label=loss").json()["total"] == 1
    assert client.get("/api/al/creatives?label=nodata").json()["items"][0]["key"] == "v:ccc"
    assert client.get("/api/al/creatives?bm=ASC").json()["items"][0]["key"] == "i:bbb"
    assert client.get("/api/al/creatives?season=christmas&kind=image").json()["total"] == 1
    assert client.get("/api/al/creatives", params={"q": "Get the look"}).json()["total"] == 1
    assert client.get("/api/al/creatives?sort=bogus").status_code == 422
    f = client.get("/api/al/facets?label=win").json()
    assert f["total"] == 1
    assert {x["key"]: x["n"] for x in f["label"]}["loss"] == 1  # đếm bỏ qua nhóm của chính nó
    assert {x["key"] for x in f["bm"]} == {"CBO"}


def test_creative_detail(client, adslib):
    d = client.get("/api/al/creatives/i:aaa").json()
    assert d["live"] == 1 and d["copy"]["headline"] == "Get the look"
    assert d["segments"]["prospecting"]["roas"] == 1.88
    assert d["tests"][0]["reason_codes"] == ["W_DUNG_MUA"] and d["tests"][0]["evidence"]["roas"] == 2.0
    assert d["concept_conditions"]["fix_hint"] == "giữ SP cùng mùa"
    assert [s["season_key"] for s in d["next_seasons"]] == ["valentine"]  # mùa đã qua bị loại
    assert client.get("/api/al/creatives/nope").status_code == 404


def test_concepts_seasons_insight(client, adslib):
    c = client.get("/api/al/concepts").json()["items"]
    assert c[0]["concept_id"] == "hand" and c[0]["seasons"] == ["christmas"]
    s = client.get("/api/al/seasons").json()["items"]
    assert [x["season_key"] for x in s] == ["july4", "valentine"]
    assert s[1]["upcoming"] is True and s[1]["win"][0]["concept_name"] == "Tay đeo + chú thích" and s[0]["loss"][0]["thumb"] == "img/b.jpg"
    i = client.get("/api/al/insight").json()
    assert i["reasons"]["win"][0]["code"] == "W_DUNG_MUA" and {x["code"] for x in i["reasons"]["loss"]} == {"LECH_MUA", "CAU_TRUC_CAMP"}
    assert {b["bm"] for b in i["budget_modes"]} == {"CBO", "ASC"}


def test_media_path_safety(client, adslib):
    assert client.get("/api/al/media/img/a.jpg").status_code == 200
    assert client.get("/api/al/media/img/zzz.jpg").status_code == 404
    assert client.get("/api/al/media/..%2Fsecret.txt").status_code in (400, 404)
    assert client.get("/api/al/media/img/..%2F..%2Fsecret.txt").status_code in (400, 404)


def test_top_win_window(client, adslib):
    t = client.get("/api/al/top?days=30&n=10").json()
    assert t["d1"] == "2026-11-01"
    assert [x["key"] for x in t["items"]] == ["i:aaa"]
    x = t["items"][0]
    assert x["roas"] == 2.0 and x["purchases"] == 5 and x["spend"] == 100 and x["thumb"] == "img/a.jpg" and x["type"] == "image"
    # cửa sổ 7 ngày tính lùi từ ngày lớn nhất (01/11) nên a2 (01/10) không vào; a1 vẫn vào
    assert [y["key"] for y in client.get("/api/al/top?days=7").json()["items"]] == ["i:aaa"]
    assert client.get("/api/al/top?days=9").status_code == 422


def test_media_thumb_resizes_and_caches(client, adslib):
    from PIL import Image

    d = al.AL_DIR / "media" / "img"
    d.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (1080, 1350), (200, 100, 150)).save(d / "big.jpg", quality=95)
    r = client.get("/api/al/media/img/big.jpg?w=320")
    assert r.status_code == 200 and r.headers["content-type"] == "image/webp"
    import io
    im = Image.open(io.BytesIO(r.content))
    assert im.size == (320, 400)
    assert (al.AL_DIR / "thumbs" / "320" / "img" / "big.jpg.webp").is_file()
    # w lạ → ảnh gốc
    r2 = client.get("/api/al/media/img/big.jpg?w=333")
    assert r2.status_code == 200 and "jpeg" in r2.headers["content-type"]
    assert client.get("/api/al/media/../x.jpg?w=320").status_code in (400, 404)
