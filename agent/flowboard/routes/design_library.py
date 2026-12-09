"""Thư viện thiết kế nails (Design Library) — tra cứu chỉ-đọc.

Dữ liệu là 1 file SQLite dựng sẵn ngoài app (Team-ý-tưởng-2/scripts/ddb_ui_build.py) cùng thư mục thumbnail,
đặt ở STORAGE_DIR/design_library/ (design_library.sqlite + thumbs/). Thay dữ liệu = chép đè thư mục, không cần
restart: kết nối được mở lại khi file đổi mtime.

GET /api/dl/meta
GET /api/dl/facets?q=&tags=g:k,g:k&brand=&analysed=1
GET /api/dl/products?q=&tags=&brand=&analysed=1&sort=pop|new|price_asc|price_desc|match&page=&per=
GET /api/dl/products/{sku_or_uid}
GET /api/dl/products/{uid}/similar?limit=24
GET /api/dl/elements?tag=g:k&category=&subtype=&what=&uid=&q=&page=&per=
GET /api/dl/elements/{element_id}
GET /api/dl/img/{kind}/{name}   kind ∈ p (480), pl (1280), e (crop)
"""
from __future__ import annotations

import json
import re
import sqlite3
import threading
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse

from flowboard.config import STORAGE_DIR
from flowboard.services import r2_store

DL_DIR = STORAGE_DIR / "design_library"
DB_FILE = DL_DIR / "design_library.sqlite"

router = APIRouter(prefix="/api/dl", tags=["design-library"])

# Nhóm lọc hiển thị ở cột 1 (đúng 8 nhóm Owner yêu cầu) + nhóm phụ.
GROUPS = ["season", "occasion", "trend", "motif", "technique", "three_d", "shape", "color", "audience", "age"]
EXTRA_GROUPS = ["finish", "style", "vibe", "length", "tier", "brand"]
# Element: tag sản phẩm → loại element đã crop
TAG_TO_ELEMENT = {
    ("three_d", "sculpted_flower"): ("3d_sculpted", "flower"), ("three_d", "sculpted_bow"): ("3d_sculpted", "bow"),
    ("three_d", "sculpted_heart"): ("3d_sculpted", "heart"), ("three_d", "sculpted_fruit"): ("3d_sculpted", "fruit"),
    ("three_d", "sculpted_animal"): ("3d_sculpted", "animal"), ("three_d", "sculpted_character"): ("3d_sculpted", "character"),
    ("three_d", "sculpted_other"): ("3d_sculpted", "other"), ("three_d", "rhinestone"): ("3d_charms", "rhinestone"),
    ("three_d", "pearl"): ("3d_charms", "pearl"), ("three_d", "metal_charm"): ("3d_charms", "metal"),
    ("three_d", "chain"): ("3d_charms", "chain"), ("three_d", "gold_line_3d"): ("3d_charms", "metal"),
    ("technique", "gel_3d_sculpt"): ("3d_sculpted", None), ("technique", "rhinestone_application"): ("3d_charms", "rhinestone"),
    ("technique", "pearl_application"): ("3d_charms", "pearl"), ("technique", "charm_application"): ("3d_charms", None),
    ("technique", "cat_eye"): ("finishes", "cat_eye"), ("technique", "ombre"): ("finishes", "ombre"),
    ("technique", "chrome_rub"): ("finishes", "chrome"), ("technique", "aura_airbrush"): ("finishes", "aura"),
    ("technique", "foil_transfer"): ("finishes", "foil"), ("technique", "marble_swirl"): ("finishes", "marble"),
    ("technique", "glitter_gradient"): ("finishes", "glitter"), ("technique", "dotting"): ("2d_motifs", "polka_dot"),
    ("technique", "hand_painted"): ("2d_motifs", None), ("technique", "line_art"): ("2d_motifs", "line_swirl"),
    ("technique", "french_classic"): ("french_variants", "french_classic"), ("technique", "french_v"): ("french_variants", "french_v"),
    ("technique", "french_diagonal"): ("french_variants", "french_diagonal"), ("technique", "french_outline"): ("french_variants", "french_outline"),
    ("technique", "french_double"): ("french_variants", "french_double"), ("technique", "french_micro"): ("french_variants", "french_micro"),
    ("motif", "flower"): ("2d_motifs", "floral"), ("motif", "leaf"): ("2d_motifs", "floral"), ("motif", "polka_dot"): ("2d_motifs", "polka_dot"),
    ("motif", "heart"): ("2d_motifs", "heart"), ("motif", "star"): ("2d_motifs", "star"), ("motif", "checker"): ("2d_motifs", "checker"),
    ("motif", "plaid"): ("2d_motifs", "checker"), ("motif", "swirl"): ("2d_motifs", "line_swirl"), ("motif", "wave"): ("2d_motifs", "line_swirl"),
    ("motif", "fruit"): ("2d_motifs", "fruit"), ("motif", "cherry"): ("2d_motifs", "fruit"), ("motif", "lettering"): ("2d_motifs", "lettering"),
    ("motif", "animal_print_leopard"): ("2d_motifs", "animal_print"), ("motif", "animal_print_zebra"): ("2d_motifs", "animal_print"),
    ("motif", "animal_print_cow"): ("2d_motifs", "animal_print"), ("motif", "animal_print_snake"): ("2d_motifs", "animal_print"),
    ("motif", "animal_print_croc"): ("2d_motifs", "animal_print"), ("motif", "tortoise_shell"): ("2d_motifs", "animal_print"),
    ("motif", "bow"): ("3d_sculpted", "bow"), ("motif", "animal"): ("3d_sculpted", "animal"), ("motif", "character"): ("3d_sculpted", "character"),
    ("finish", "cat_eye"): ("finishes", "cat_eye"), ("finish", "chrome"): ("finishes", "chrome"), ("finish", "ombre"): ("finishes", "ombre"),
    ("finish", "glitter"): ("finishes", "glitter"), ("finish", "jelly"): ("finishes", "jelly"), ("finish", "aura"): ("finishes", "aura"),
    ("finish", "aurora"): ("finishes", "aurora"), ("finish", "pearl"): ("finishes", "pearl"), ("finish", "marble"): ("finishes", "marble"),
    ("finish", "foil"): ("finishes", "foil"), ("finish", "shimmer"): ("finishes", "shimmer"), ("finish", "metallic"): ("finishes", "metallic"),
    ("finish", "milky"): ("finishes", "milky"), ("finish", "sheer"): ("finishes", "sheer"), ("finish", "glossy"): ("finishes", "glossy"),
    ("finish", "smoke"): ("finishes", "smoke"), ("finish", "holographic"): ("finishes", "holographic"), ("finish", "velvet"): ("finishes", "velvet"),
    ("style", "french_tip"): ("french_variants", None), ("style", "cat_eye"): ("finishes", "cat_eye"), ("style", "chrome"): ("finishes", "chrome"),
    ("style", "polka_dots"): ("2d_motifs", "polka_dot"), ("style", "floral"): ("2d_motifs", "floral"), ("style", "3d_art"): ("3d_sculpted", None),
    ("style", "coquette_bow"): ("3d_sculpted", "bow"), ("style", "luxury_rhinestone"): ("3d_charms", "rhinestone"),
    ("style", "animal_print"): ("2d_motifs", "animal_print"), ("style", "ombre"): ("finishes", "ombre"), ("style", "aura"): ("finishes", "aura"),
    ("style", "glitter"): ("finishes", "glitter"), ("style", "marble"): ("finishes", "marble"), ("style", "character_cute"): ("3d_sculpted", "character"),
}
_JSON_COLS = {"images", "palette", "base_colors", "hero_positions", "audience", "nails", "colors", "bbox", "color_pairing",
              "occasions", "seasons", "holidays", "age_band", "topics", "why"}

_lock = threading.Lock()
_conn: Optional[sqlite3.Connection] = None
_conn_mtime = 0.0


def _db() -> sqlite3.Connection:
    global _conn, _conn_mtime
    if not DB_FILE.exists():
        raise HTTPException(status_code=503, detail="design_library_missing")
    m = DB_FILE.stat().st_mtime
    with _lock:
        if _conn is None or m != _conn_mtime:
            if _conn is not None:
                try:
                    _conn.close()
                except Exception:
                    pass
            c = sqlite3.connect(f"file:{DB_FILE.as_posix()}?mode=ro&immutable=1", uri=True, check_same_thread=False)
            c.row_factory = sqlite3.Row
            _conn, _conn_mtime = c, m
        return _conn


def _row(r: sqlite3.Row) -> dict:
    d = dict(r)
    for k in list(d):
        if k in _JSON_COLS and isinstance(d[k], str):
            try:
                d[k] = json.loads(d[k])
            except Exception:
                pass
    return d


def _parse_tags(tags: Optional[str]) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for t in (tags or "").split(","):
        g, _, k = t.strip().partition(":")
        if g and k:
            out.setdefault(g, []).append(k)
    return out


def _fts_query(q: str) -> str:
    words = re.findall(r"[\w\-]+", q.lower(), flags=re.UNICODE)
    return " ".join(f'"{w}"*' for w in words[:8])


# Từ tiếng Việt thường gõ → tag (ô tìm hiểu cả tiếng Việt)
VI_SYNONYMS = {
    "hoa nặn 3d": ("three_d", "sculpted_flower"), "hoa 3d": ("three_d", "sculpted_flower"), "nơ 3d": ("three_d", "sculpted_bow"),
    "tim 3d": ("three_d", "sculpted_heart"), "nặn 3d": ("technique", "gel_3d_sculpt"), "mắt mèo": ("technique", "cat_eye"),
    "tráng gương": ("technique", "chrome_rub"), "chrome": ("technique", "chrome_rub"), "vẽ tay": ("technique", "hand_painted"),
    "đá": ("three_d", "rhinestone"), "ngọc trai": ("three_d", "pearl"), "chấm bi": ("motif", "polka_dot"), "french": ("technique", "french_classic"),
    "ombre": ("technique", "ombre"), "giáng sinh": ("season", "christmas"), "noel": ("season", "christmas"), "valentine": ("season", "valentine"),
    "halloween": ("season", "halloween"), "tết": ("season", "lunar_new_year"), "cưới": ("occasion", "wedding_bridal"),
    "cô dâu": ("occasion", "wedding_bridal"), "hoa": ("motif", "flower"), "nơ": ("motif", "bow"), "bướm": ("motif", "butterfly"),
    "da báo": ("motif", "animal_print_leopard"), "sao": ("motif", "star"), "tim": ("motif", "heart"), "trái tim": ("motif", "heart"),
    "bông tuyết": ("motif", "snowflake"), "con vật": ("motif", "animal"), "nhân vật": ("motif", "character"),
}


def _match_tags(q: str) -> list[tuple[str, str]]:
    ql = q.strip().lower()
    if not ql:
        return []
    hits = []
    if ql in VI_SYNONYMS:
        hits.append(VI_SYNONYMS[ql])
    key = ql.replace(" ", "_")
    for r in _db().execute("select grp,key from tag where key = ? or key like ? order by n desc limit 6", (key, f"%{key}%")):
        if (r["grp"], r["key"]) not in hits and r["grp"] != "brand":
            hits.append((r["grp"], r["key"]))
    return hits[:6]


def _where(q: Optional[str], tags: Optional[str], brand: Optional[str], analysed: int, skip_group: Optional[str] = None):
    clauses, params = [], []
    if analysed:
        clauses.append("p.analysed = 1")
    if brand:
        bs = [b for b in brand.split(",") if b]
        clauses.append(f"p.brand in ({','.join('?' * len(bs))})")
        params += bs
    for g, keys in _parse_tags(tags).items():
        if g == skip_group:
            continue
        clauses.append(
            "p.uid in (select pt.uid from product_tag pt join tag t on t.id = pt.tag_id where t.grp = ? and t.key in (%s))"
            % ",".join("?" * len(keys)))
        params += [g, *keys]
    if q and q.strip():
        qs = q.strip()
        if re.fullmatch(r"[A-Za-z]{2}-[A-Za-z0-9]{2}-\d{1,4}", qs):
            clauses.append("p.sku = ?")
            params.append(qs.upper())
        else:
            tagm = _match_tags(qs)
            sub = ["p.uid in (select uid from product_fts where product_fts match ?)"]
            params_q: list = [_fts_query(qs) or '""']
            for g, k in tagm:
                sub.append("p.uid in (select pt.uid from product_tag pt join tag t on t.id = pt.tag_id where t.grp = ? and t.key = ?)")
                params_q += [g, k]
            clauses.append("(" + " or ".join(sub) + ")")
            params += params_q
    return (" where " + " and ".join(clauses)) if clauses else "", params


@router.get("/meta")
def meta() -> dict:
    db = _db()
    m = {r["key"]: json.loads(r["value"]) for r in db.execute("select key, value from meta")}
    m["groups"] = GROUPS
    m["extra_groups"] = EXTRA_GROUPS
    return m


class _Index:
    """Chỉ mục trong RAM (nạp 1 lần / mỗi file DB): tag → tập uid, để đếm facet nhanh trên server yếu."""

    def __init__(self, db: sqlite3.Connection):
        self.by_tag: dict[tuple[str, str], set[str]] = {}
        self.searches: dict[tuple[str, str], Optional[int]] = {}
        for r in db.execute("select t.grp, t.key, t.searches, pt.uid from product_tag pt join tag t on t.id = pt.tag_id"):
            self.by_tag.setdefault((r["grp"], r["key"]), set()).add(r["uid"])
            self.searches[(r["grp"], r["key"])] = r["searches"]
        self.analysed = {r["uid"] for r in db.execute("select uid from product where analysed = 1")}
        self.all = {r["uid"] for r in db.execute("select uid from product")}
        self.brand: dict[str, set[str]] = {}
        for r in db.execute("select uid, brand from product"):
            self.brand.setdefault(r["brand"], set()).add(r["uid"])


_idx: Optional[_Index] = None
_idx_mtime = 0.0


def _index() -> _Index:
    global _idx, _idx_mtime
    db = _db()
    if _idx is None or _idx_mtime != _conn_mtime:
        _idx, _idx_mtime = _Index(db), _conn_mtime
    return _idx


def _q_uids(q: Optional[str]) -> Optional[set[str]]:
    if not q or not q.strip():
        return None
    w, p = _where(q, None, None, 0)
    return {r[0] for r in _db().execute(f"select p.uid from product p {w}", p)}


@router.get("/facets")
def facets(q: Optional[str] = None, tags: Optional[str] = None, brand: Optional[str] = None,
           analysed: int = Query(default=1, ge=0, le=1)) -> dict:
    ix = _index()
    active = _parse_tags(tags)
    brands = [b for b in (brand or "").split(",") if b]
    base = set(ix.analysed if analysed else ix.all)
    qu = _q_uids(q)
    if qu is not None:
        base &= qu
    group_sets = {g: set().union(*(ix.by_tag.get((g, k), set()) for k in keys)) for g, keys in active.items()}
    brand_set = set().union(*(ix.brand.get(b, set()) for b in brands)) if brands else None

    def scope(skip: Optional[str]) -> set[str]:
        s = base
        for g, gs in group_sets.items():
            if g != skip:
                s = s & gs
        if brand_set is not None and skip != "brand":
            s = s & brand_set
        return s

    out: dict[str, list] = {}
    by_grp: dict[str, list[tuple[str, set[str]]]] = {}
    for (g, k), us in ix.by_tag.items():
        by_grp.setdefault(g, []).append((k, us))
    for g in GROUPS + EXTRA_GROUPS:
        sc = scope(g)
        rows = []
        for k, us in by_grp.get(g, []):
            n = len(us & sc) if len(us) < len(sc) else len(sc & us)
            if n or k in active.get(g, []) or (g == "brand" and k in brands):
                rows.append({"key": k, "n": n, "searches": ix.searches.get((g, k)),
                             "on": k in active.get(g, []) or (g == "brand" and k in brands)})
        rows.sort(key=lambda r: -r["n"])
        out[g] = rows
    return {"total": len(scope(None)), "groups": out, "matched_tags": [{"grp": g, "key": k} for g, k in _match_tags(q or "")]}


def _card(r: sqlite3.Row) -> dict:
    return {"uid": r["uid"], "sku": r["sku"], "brand": r["brand"], "title": r["title"], "price": r["price"],
            "img": r["img"], "tier": r["price_tier"], "analysed": bool(r["analysed"]), "popularity": r["popularity"]}


@router.get("/products")
def products(q: Optional[str] = None, tags: Optional[str] = None, brand: Optional[str] = None,
             analysed: int = Query(default=1, ge=0, le=1), sort: str = "pop",
             page: int = Query(default=1, ge=1), per: int = Query(default=40, ge=1, le=200)) -> dict:
    db = _db()
    w, p = _where(q, tags, brand, analysed)
    order = {"pop": "p.popularity desc", "new": "p.published_at desc", "price_asc": "p.price asc",
             "price_desc": "p.price desc"}.get(sort, "p.popularity desc")
    # mẫu có ảnh lên trước
    total = db.execute(f"select count(*) from product p {w}", p).fetchone()[0]
    rows = db.execute(f"select * from product p {w} order by (p.img is null), {order} limit ? offset ?",
                      [*p, per, (page - 1) * per]).fetchall()
    return {"total": total, "page": page, "per": per, "items": [_card(r) for r in rows]}


def _get_product(key: str) -> sqlite3.Row:
    r = _db().execute("select * from product where uid = ? or sku = ?", (key, key.upper())).fetchone()
    if r is None:
        raise HTTPException(status_code=404, detail="not_found")
    return r


@router.get("/products/{key}")
def product(key: str) -> dict:
    db = _db()
    r = _get_product(key)
    d = _row(r)
    d.pop("tags_text", None)
    tags: dict[str, list] = {}
    for t in db.execute("select t.grp, t.key, t.searches, t.n from product_tag pt join tag t on t.id = pt.tag_id where pt.uid = ?",
                        (d["uid"],)):
        tags.setdefault(t["grp"], []).append({"key": t["key"], "n": t["n"], "searches": t["searches"],
                                              "has_elements": (t["grp"], t["key"]) in TAG_TO_ELEMENT})
    d["tags"] = tags
    els = [_row(e) for e in db.execute("select * from element where uid = ? order by position", (d["uid"],))]
    d["elements"] = els
    revs = [_row(x) for x in db.execute("select * from review where uid = ? order by has_photo desc, length(body) desc limit 6", (d["uid"],))]
    dist = {str(x["rating"]): x["c"] for x in db.execute("select rating, count(*) c from review where uid = ? group by rating", (d["uid"],))}
    d["reviews"] = {"items": revs, "dist": dist}
    syms = [dict(x) for x in db.execute("select element, meanings, brands from symbol where '|' || uids || '|' like ?", (f"%|{d['uid']}|%",))]
    d["symbols"] = syms
    if d["brand"] == "handora":
        d["rank_of"] = db.execute("select count(*) from product where brand = 'handora' and units_90d > 0").fetchone()[0]
    return d


@router.get("/products/{key}/similar")
def similar(key: str, limit: int = Query(default=24, ge=1, le=60)) -> dict:
    db = _db()
    r = _get_product(key)
    rows = db.execute("select s.score, s.why, p.* from similar s join product p on p.uid = s.other where s.uid = ? "
                      "order by s.score desc limit ?", (r["uid"], limit)).fetchall()
    return {"uid": r["uid"], "items": [{**_card(x), "score": x["score"], "why": json.loads(x["why"] or "[]")} for x in rows]}


def _el_where(tag: Optional[str], category: Optional[str], subtype: Optional[str], what: Optional[str],
              uid: Optional[str], q: Optional[str], brand: Optional[str]):
    clauses, params = ["e.img is not null", "e.ip = 0"], []
    if tag:
        g, _, k = tag.partition(":")
        m = TAG_TO_ELEMENT.get((g, k))
        if m:
            category, subtype = m[0], m[1] or subtype
        elif g and k:
            clauses.append("e.uid in (select pt.uid from product_tag pt join tag t on t.id = pt.tag_id where t.grp = ? and t.key = ?)")
            params += [g, k]
    if category:
        clauses.append("e.category = ?"); params.append(category)
    if subtype:
        clauses.append("e.subtype = ?"); params.append(subtype)
    if what:
        clauses.append("e.what_key = ?"); params.append(what.lower())
    if uid:
        clauses.append("e.uid = ?"); params.append(uid)
    if brand:
        clauses.append("e.uid like ?"); params.append(f"{brand}__%")
    if q:
        clauses.append("(e.what like ? or e.shape_desc like ?)"); params += [f"%{q}%", f"%{q}%"]
    return " where " + " and ".join(clauses), params, category, subtype


@router.get("/elements")
def elements(tag: Optional[str] = None, category: Optional[str] = None, subtype: Optional[str] = None,
             what: Optional[str] = None, uid: Optional[str] = None, q: Optional[str] = None, brand: Optional[str] = None,
             page: int = Query(default=1, ge=1), per: int = Query(default=60, ge=1, le=200)) -> dict:
    db = _db()
    w, p, cat, sub = _el_where(tag, category, subtype, what, uid, q, brand)
    total = db.execute(f"select count(*) from element e {w}", p).fetchone()[0]
    n_products = db.execute(f"select count(distinct e.uid) from element e {w}", p).fetchone()[0]
    # nhóm con "là gì" (loài hoa, con vật…) — chỉ có khi u2 đã chạy
    w2, p2, _, _ = _el_where(tag, category, subtype, None, uid, q, brand)
    whats = [{"key": r["what_key"], "n": r["n"]} for r in db.execute(
        f"select e.what_key, count(*) n from element e {w2} and e.what_key is not null "
        f"group by e.what_key order by n desc limit 16", p2)]
    # quality a/b trước, mỗi SP tối đa 2 crop ở trang đầu cho đa dạng
    rows = db.execute(
        f"select * from (select e.*, row_number() over (partition by e.uid order by e.quality) rn from element e {w}) "
        f"order by (rn > 2), quality, popularity_pct desc limit ? offset ?", [*p, per, (page - 1) * per]).fetchall()
    items = []
    for r in rows:
        d = _row(r)
        d.pop("rn", None)
        items.append(d)
    return {"total": total, "products": n_products, "category": cat, "subtype": sub, "whats": whats, "items": items}


@router.get("/elements/{element_id}")
def element(element_id: str) -> dict:
    db = _db()
    r = db.execute("select * from element where id = ? or code = ?", (element_id, element_id)).fetchone()
    if r is None:
        raise HTTPException(status_code=404, detail="not_found")
    d = _row(r)
    src = db.execute("select * from product where uid = ?", (d["uid"],)).fetchone()
    d["source"] = _card(src) if src else None
    if src is not None:
        d["source"]["img_large"] = (src["img"] or "").replace("p/", "pl/", 1) or None
    # mẫu khác có cùng loại element (ưu tiên cùng 'what')
    key_sql = "e.what_key = ?" if d.get("what_key") else "e.category = ? and e.subtype = ?"
    key_p = [d["what_key"]] if d.get("what_key") else [d["category"], d["subtype"]]
    rows = db.execute(f"select p.*, min(e.id) eid from element e join product p on p.uid = e.uid where {key_sql} and e.uid != ? "
                      f"group by p.uid order by p.popularity desc limit 12", [*key_p, d["uid"]]).fetchall()
    d["also_in"] = [{**_card(x), "element_id": x["eid"]} for x in rows]
    return d


_SAFE = re.compile(r"^[a-f0-9]{16}\.webp$")


@router.get("/img/{kind}/{name}")
def img(kind: str, name: str):
    if kind not in ("p", "pl", "e", "n") or not _SAFE.match(name):
        raise HTTPException(status_code=400, detail="bad_path")
    f = DL_DIR / "thumbs" / kind / name
    if not f.exists():
        rd = r2_store.redirect(f, 604800)
        if rd is not None:
            return rd
        raise HTTPException(status_code=404, detail="not_found")
    r2_store.note_use(f)
    return FileResponse(str(f), media_type="image/webp", headers={"Cache-Control": "public, max-age=604800, immutable"})
