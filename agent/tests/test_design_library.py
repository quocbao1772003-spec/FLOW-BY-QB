"""Thư viện thiết kế (/api/dl/*): dựng 1 SQLite mẫu nhỏ đúng schema của ddb_ui_build.py rồi gọi API."""
import json
import sqlite3

import pytest

from flowboard.routes import design_library as dl

SCHEMA = '''
create table product(uid text primary key, sku text unique, brand text, handle text, url text, title text, price real, compare_at real,
  price_tier text, price_rank_pct real, published_at text, img text, images text, analysed int, analysis_mode text, confidence real,
  complexity text, three_d_level text, difficulty text, shape text, length text, palette text, base_colors text, color_harmony text,
  layout text, hero_nails int, hero_positions text, popularity real, popularity_pct real, best_rank int, units_90d int, units_365d int,
  review_count int, rating real, seo_name text, seo_title text, meta_desc text, name_type text, story text, inspiration text, mood text,
  target_customer text, audience text, nails text, tags_text text);
create table tag(id integer primary key, grp text, key text, searches int, n int, unique(grp,key));
create table product_tag(uid text, tag_id int);
create table element(id text primary key, code text, uid text, position text, role text, category text, subtype text, shape_desc text,
  colors text, finish text, size text, placement text, quality text, ip int, img text, bbox text, what text, make text, paint_style text,
  color_pairing text, what_key text, occasions text, seasons text, holidays text, audience text, age_band text, confidence real, popularity_pct real);
create table similar(uid text, other text, score int, why text);
create table review(id text primary key, uid text, rating int, date text, body text, has_photo int, verified int, topics text, sentiment text);
create table symbol(element text, meanings text, brands text, uids text);
create table meta(key text primary key, value text);
create virtual table product_fts using fts5(uid unindexed, sku, title, handle, words, tokenize="unicode61 remove_diacritics 2");
'''


@pytest.fixture()
def dlib(tmp_path, monkeypatch):
    d = tmp_path / "design_library"
    (d / "thumbs" / "p").mkdir(parents=True)
    (d / "thumbs" / "p" / ("a" * 16 + ".webp")).write_bytes(b"RIFF0000WEBP")
    db = sqlite3.connect(d / "design_library.sqlite")
    db.executescript(SCHEMA)
    prods = [
        ("handora__choco", "HD-FL-0087", "handora", "Choco Bloom", 27.19, 1, 90.8, "p/" + "a" * 16 + ".webp"),
        ("handora__petal", "HD-3D-0088", "handora", "Petal Aura", 27.19, 1, 80.0, None),
        ("ersa__holly", "ER-HS-0010", "ersa", "Holly Berries", 22.0, 1, 50.0, None),
        ("ersa__plain", "ER-XX-0011", "ersa", "Plain Nude", 18.0, 0, 10.0, None),
    ]
    for u, sku, b, t, pr, an, pop, img in prods:
        db.execute("insert into product (uid,sku,brand,title,price,analysed,popularity,img,images,nails,palette) values (?,?,?,?,?,?,?,?,?,?,?)",
                   (u, sku, b, t, pr, an, pop, img, "[]", "[]", json.dumps({"dominant": {"hex": "#DBBDA4", "pct": .4}})))
        db.execute("insert into product_fts values (?,?,?,?,?)", (u, sku, t, u.split("__")[1], ""))
    tags = [(1, "three_d", "sculpted_flower"), (2, "season", "fall"), (3, "season", "winter"), (4, "motif", "flower"), (5, "brand", "handora"), (6, "brand", "ersa")]
    for i, g, k in tags:
        db.execute("insert into tag values (?,?,?,?,?)", (i, g, k, None, 0))
    for u, t in [("handora__choco", 1), ("handora__choco", 2), ("handora__choco", 4), ("handora__choco", 5),
                 ("handora__petal", 1), ("handora__petal", 4), ("handora__petal", 5), ("ersa__holly", 3), ("ersa__holly", 6), ("ersa__plain", 6)]:
        db.execute("insert into product_tag values (?,?)", (u, t))
    db.execute("insert into similar values ('handora__choco','handora__petal',71,?)", (json.dumps([["three_d", "sculpted_flower"]]),))
    for i, (u, q, what) in enumerate([("handora__choco", "a", "daisy"), ("handora__petal", "b", "daisy"), ("handora__petal", "c", "orchid")]):
        db.execute("insert into element (id,code,uid,position,category,subtype,quality,ip,img,what,what_key,colors) values (?,?,?,?,?,?,?,?,?,?,?,?)",
                   (f"e{i}", f"C{i}", u, f"P{i+1}", "3d_sculpted", "flower", q, 0, "e/" + "b" * 16 + ".webp", what + " flower", what, "[]"))
    db.execute("insert into review values ('r1','handora__choco',5,'2026-11-01','Love them',1,1,'[]','pos')")
    db.execute("insert into meta values ('products','4')")
    db.commit(); db.close()
    monkeypatch.setattr(dl, "DL_DIR", d)
    monkeypatch.setattr(dl, "DB_FILE", d / "design_library.sqlite")
    monkeypatch.setattr(dl, "_conn", None)
    return d


def test_missing_db_is_503(client, tmp_path, monkeypatch):
    monkeypatch.setattr(dl, "DB_FILE", tmp_path / "nope.sqlite")
    monkeypatch.setattr(dl, "_conn", None)
    assert client.get("/api/dl/meta").status_code == 503


def test_products_default_only_analysed(client, dlib):
    r = client.get("/api/dl/products").json()
    assert r["total"] == 3
    assert r["items"][0]["sku"] == "HD-FL-0087"  # có ảnh + phổ biến nhất lên đầu
    assert client.get("/api/dl/products?analysed=0").json()["total"] == 4


def test_tag_filter_and_or_within_group(client, dlib):
    assert client.get("/api/dl/products?tags=three_d:sculpted_flower").json()["total"] == 2
    assert client.get("/api/dl/products?tags=season:fall,season:winter").json()["total"] == 2  # OR trong nhóm
    assert client.get("/api/dl/products?tags=three_d:sculpted_flower,season:fall").json()["total"] == 1  # AND giữa nhóm


def test_search_vietnamese_synonym_and_sku(client, dlib):
    r = client.get("/api/dl/products", params={"q": "hoa nặn 3D"}).json()
    assert {i["uid"] for i in r["items"]} == {"handora__choco", "handora__petal"}
    assert client.get("/api/dl/products?q=hd-fl-0087").json()["items"][0]["title"] == "Choco Bloom"
    assert client.get("/api/dl/products?q=holly").json()["total"] == 1


def test_facets_counts_ignore_own_group(client, dlib):
    f = client.get("/api/dl/facets?tags=season:fall").json()
    seasons = {x["key"]: x for x in f["groups"]["season"]}
    assert seasons["winter"]["n"] == 1 and seasons["fall"]["on"] is True
    assert f["total"] == 1


def test_product_card_and_similar(client, dlib):
    d = client.get("/api/dl/products/HD-FL-0087").json()
    assert d["uid"] == "handora__choco"
    assert d["tags"]["three_d"][0]["has_elements"] is True
    assert d["reviews"]["dist"] == {"5": 1}
    assert d["palette"]["dominant"]["hex"] == "#DBBDA4"
    s = client.get("/api/dl/products/handora__choco/similar").json()
    assert s["items"][0]["score"] == 71
    assert client.get("/api/dl/products/nope").status_code == 404


def test_elements_by_tag_and_detail(client, dlib):
    e = client.get("/api/dl/elements?tag=three_d:sculpted_flower").json()
    assert e["total"] == 3 and e["category"] == "3d_sculpted" and e["subtype"] == "flower"
    assert e["whats"][0] == {"key": "daisy", "n": 2}
    assert client.get("/api/dl/elements?tag=three_d:sculpted_flower&what=orchid").json()["total"] == 1
    d = client.get("/api/dl/elements/e0").json()
    assert d["source"]["sku"] == "HD-FL-0087"
    assert [x["uid"] for x in d["also_in"]] == ["handora__petal"]


def test_img_path_safety(client, dlib):
    assert client.get("/api/dl/img/p/" + "a" * 16 + ".webp").status_code == 200
    assert client.get("/api/dl/img/p/..%2F..%2Fsecret.webp").status_code in (400, 404)
    assert client.get("/api/dl/img/x/" + "a" * 16 + ".webp").status_code == 400


def test_img_nail_crop_kind(client, dlib):
    # ảnh crop móng (u8) phục vụ qua /img/n/...
    from flowboard.routes import design_library as dl
    d = dl.DL_DIR / "thumbs" / "n"; d.mkdir(parents=True, exist_ok=True)
    (d / ("b" * 16 + ".webp")).write_bytes(b"RIFF0000WEBP")
    assert client.get("/api/dl/img/n/" + "b" * 16 + ".webp").status_code == 200
    assert client.get("/api/dl/img/x/" + "b" * 16 + ".webp").status_code == 400
