"""Feed đối thủ v2 (/api/af/*) — contract: docs/design/ads-feed/CONTRACT.md.

Dùng chung DB ads_scale/scale.sqlite (bảng comp_ads), tự ALTER thêm cột mới + bảng competitors.
Không sửa ads_scale.py; chỉ mượn helper kết nối/khoá ghi.
"""
from __future__ import annotations

import json
import re
import time
from typing import Any, List, Optional
from urllib.parse import parse_qs, unquote, urlparse

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from flowboard.routes import ads_scale as sc

router = APIRouter(prefix="/api/af", tags=["ads-feed"])

_NEW_COLS = {
    "page_name": "text", "end_date": "text", "link_desc": "text", "media_list": "text", "platforms": "text",
    "countries": "text", "target_json": "text", "reposts": "int", "score": "int", "score_json": "text",
    "w": "int", "h": "int",
}
_JSON_COLS = ("media_list", "platforms", "countries", "target_json", "score_json")
_BASE_COLS = ["id", "brand", "page_id", "start_date", "last_seen", "days_running", "versions", "type", "ad_kind", "season",
              "media_path", "thumb_path", "body", "title", "cta", "link", "active", "first_seen"]
_ALL_COLS = _BASE_COLS + list(_NEW_COLS) + ["win_signal"]

_COMP_SCHEMA = """
create table if not exists competitors(
  id integer primary key autoincrement, name text, page_id text, query text, ads_url text, active int default 1,
  priority int default 0, added_by text, created_at text, last_scraped text, n_ads int, status text,
  err text, scrape_now int default 0);
create index if not exists ix_comp_ads_start on comp_ads(start_date);
"""
_ready: set[str] = set()


def _db():
    db = sc._db()
    key = str(sc.DB_FILE)
    if key not in _ready:
        with sc._wlock:
            have = {r[1] for r in db.execute("pragma table_info(comp_ads)")}
            for c, t in _NEW_COLS.items():
                if c not in have:
                    try:
                        db.execute(f"alter table comp_ads add column {c} {t}")
                    except Exception:
                        pass
            db.executescript(_COMP_SCHEMA)
            db.commit()
        _ready.add(key)
    return db


def _write(sql: str, params: tuple | list = ()):
    db = _db()
    with sc._wlock:
        cur = db.execute(sql, params)
        db.commit()
        return cur


def _j(v: Any) -> Any:
    if isinstance(v, str) and v:
        try:
            return json.loads(v)
        except Exception:
            return None
    return v


def _dump(v: Any) -> Optional[str]:
    return None if v is None else (v if isinstance(v, str) else json.dumps(v, ensure_ascii=False))


# ── điểm hiệu quả ─────────────────────────────────────────────────────────

def compute_score(days: Any, versions: Any, reposts: Any, active: Any) -> tuple[int, dict]:
    d = min(max(int(days or 0), 0), 90) / 90 * 50
    v = min(max(int(versions or 0), 0), 10) / 10 * 25
    r = min(max(int(reposts or 1) - 1, 0), 4) / 4 * 15
    a = 10 if active else 0
    total = round(d + v + r + a)
    label = "Rất hiệu quả" if total >= 70 else ("Khá" if total >= 45 else "Chưa rõ")
    return total, {"days": round(d, 1), "versions": round(v, 1), "reposts": round(r, 1), "active": a, "label": label}


def _fix_days(d: dict) -> bool:
    """Ad còn chạy mà days_running=0/thấp (runner cũ lấy end=start): tính lại tới hôm nay. True nếu đổi."""
    try:
        if d.get("active") and d.get("start_date"):
            import datetime as _dt
            n = (_dt.date.today() - _dt.date.fromisoformat(str(d["start_date"])[:10])).days
            if n > int(d.get("days_running") or 0):
                d["days_running"] = n
                return True
    except Exception:
        pass
    return False


def _row(r) -> dict:
    d = dict(r)
    if _fix_days(d):
        total, parts = compute_score(d.get("days_running"), d.get("versions"), d.get("reposts"), d.get("active"))
        d["score"], d["score_json"] = total, json.dumps(parts, ensure_ascii=False)
    for k in _JSON_COLS:
        d[k] = _j(d.get(k))
    d["media_list"] = d.get("media_list") or []
    d["platforms"] = d.get("platforms") or []
    d["countries"] = d.get("countries") or []
    d["target"] = d.pop("target_json", None) or {"has_data": False}
    d["score_parts"] = d.pop("score_json", None)
    if d["score_parts"] is None and d.get("score") is not None:
        d["score_parts"] = compute_score(d.get("days_running"), d.get("versions"), d.get("reposts"), d.get("active"))[1]
    return d


# ── competitors ───────────────────────────────────────────────────────────

_C_PATCH = {"name", "page_id", "query", "active", "priority", "scrape_now", "status", "err", "n_ads", "last_scraped"}


def parse_input(text: str) -> dict:
    """Link Ads Library / link facebook / page id số / tên → {name, page_id, query, ads_url}."""
    t = (text or "").strip()
    if not t:
        raise HTTPException(422, "empty_input")
    out: dict = {"name": None, "page_id": None, "query": None, "ads_url": None}
    if re.fullmatch(r"\d{5,}", t):
        out["page_id"] = t
        return out
    if re.match(r"^(https?://|(www\.)?facebook\.com|fb\.com|m\.facebook\.com)", t, re.I):
        u = urlparse(t if "//" in t else "https://" + t)
        host = (u.hostname or "").lower()
        if not (host.endswith("facebook.com") or host.endswith("fb.com")):
            raise HTTPException(422, "bad_url")
        qs = {k: v[0] for k, v in parse_qs(u.query).items() if v}
        if "/ads/library" in u.path:
            out["ads_url"] = t
            if qs.get("view_all_page_id"):
                out["page_id"] = qs["view_all_page_id"]
            elif qs.get("id") and re.fullmatch(r"\d+", qs["id"]):
                out["name"] = f"Ad {qs['id']}"
            if qs.get("q"):
                out["query"] = unquote(qs["q"])
            if not (out["page_id"] or out["query"] or out["name"]):
                raise HTTPException(422, "no_page_in_url")
            return out
        slug = [x for x in u.path.split("/") if x]
        if not slug:
            raise HTTPException(422, "no_page_in_url")
        if slug[0] == "profile.php" and qs.get("id"):
            out["page_id"] = qs["id"]
        else:
            out["query"] = slug[0]
            out["name"] = slug[0]
        return out
    out["name"] = t
    out["query"] = t
    return out


class CompIn(BaseModel):
    input: str
    name: Optional[str] = None


@router.get("/competitors")
def comp_list(due: int = 0) -> dict:
    db = _db()
    w = ""
    if due:
        cut = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(time.time() - 20 * 3600))
        w = f" where c.active=1 and (c.scrape_now=1 or c.last_scraped is null or c.last_scraped < '{cut}')"
    rows = db.execute(
        "select c.*, (select count(*) from comp_ads a where lower(a.brand)=lower(c.name) "
        "or (c.page_id is not null and a.page_id=c.page_id)) n_ads_db "
        f"from competitors c{w} order by c.priority desc, c.id").fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("/competitors")
def comp_add(body: CompIn) -> dict:
    p = parse_input(body.input)
    name = (body.name or "").strip() or p["name"] or p["query"] or p["page_id"]
    db = _db()
    ex = None
    if p["page_id"]:
        ex = db.execute("select * from competitors where page_id=?", (p["page_id"],)).fetchone()
    if ex is None and name:
        ex = db.execute("select * from competitors where lower(name)=lower(?)", (name,)).fetchone()
    if ex is not None:
        _write("update competitors set scrape_now=1, active=1 where id=?", (ex["id"],))
        return {"item": dict(db.execute("select * from competitors where id=?", (ex["id"],)).fetchone()), "existing": True}
    cur = _write(
        "insert into competitors(name,page_id,query,ads_url,active,priority,added_by,created_at,status,scrape_now) "
        "values (?,?,?,?,1,0,?,?,'pending',1)",
        (name, p["page_id"], p["query"], p["ads_url"], sc._user(), sc._now()))
    return {"item": dict(db.execute("select * from competitors where id=?", (cur.lastrowid,)).fetchone()), "existing": False}


@router.patch("/competitors/{cid}")
def comp_patch(cid: int, body: dict) -> dict:
    db = _db()
    if not db.execute("select 1 from competitors where id=?", (cid,)).fetchone():
        raise HTTPException(404, "not_found")
    sets = {k: v for k, v in body.items() if k in _C_PATCH}
    if sets:
        _write(f"update competitors set {','.join(k + '=?' for k in sets)} where id=?", [*sets.values(), cid])
    return {"item": dict(db.execute("select * from competitors where id=?", (cid,)).fetchone())}


@router.delete("/competitors/{cid}")
def comp_del(cid: int) -> dict:
    db = _db()
    if not db.execute("select 1 from competitors where id=?", (cid,)).fetchone():
        raise HTTPException(404, "not_found")
    _write("update competitors set active=0, scrape_now=0 where id=?", (cid,))
    return {"ok": True}


# ── feed ──────────────────────────────────────────────────────────────────

_SORT = {
    "newest": "coalesce(start_date,'') desc, score desc",
    "score": "coalesce(score,0) desc, coalesce(start_date,'') desc",
    "days": "coalesce(days_running,0) desc, coalesce(start_date,'') desc",
    "versions": "coalesce(versions,0) desc, coalesce(start_date,'') desc",
}


@router.get("/feed")
def feed(brand: List[str] = Query(default=[]), type: List[str] = Query(default=[]), kind: Optional[str] = None,
         season: Optional[str] = None, active: Optional[int] = None, win: Optional[int] = None,
         d0: Optional[str] = None, d1: Optional[str] = None, q: Optional[str] = None, min_score: Optional[int] = None,
         sort: str = "newest", page: int = Query(default=1, ge=1), per: int = Query(default=48, ge=1, le=200)) -> dict:
    cl: list[str] = []
    p: list[Any] = []
    for col, vals in (("brand", brand), ("type", type)):
        if vals:
            cl.append(f"{col} in ({','.join('?' * len(vals))})")
            p += vals
    for col, v in (("ad_kind", kind), ("season", season)):
        if v:
            cl.append(f"{col} = ?")
            p.append(v)
    if active is not None:
        cl.append("active = ?")
        p.append(active)
    if win:
        cl.append("win_signal = 1")
    if d0:
        cl.append("coalesce(end_date, last_seen, start_date, '9999') >= ?")
        p.append(d0)
    if d1:
        cl.append("coalesce(start_date, '0000') <= ?")
        p.append(d1)
    if q:
        cl.append("(body like ? or title like ? or link_desc like ?)")
        p += [f"%{q}%"] * 3
    if min_score is not None:
        cl.append("coalesce(score,0) >= ?")
        p.append(min_score)
    w = (" where " + " and ".join(cl)) if cl else ""
    db = _db()
    total = db.execute(f"select count(*) from comp_ads{w}", p).fetchone()[0]
    rows = db.execute(f"select * from comp_ads{w} order by {_SORT.get(sort, _SORT['newest'])} limit ? offset ?",
                      [*p, per, (page - 1) * per]).fetchall()
    return {"total": total, "items": [_row(r) for r in rows]}


@router.get("/feed/item/{aid}")
def feed_item(aid: str) -> dict:
    db = _db()
    r = db.execute("select * from comp_ads where id=?", (aid,)).fetchone()
    if not r:
        raise HTTPException(404, "not_found")
    d = _row(r)
    sib = db.execute(
        "select id, thumb_path, media_path, score from comp_ads where brand=? and coalesce(ad_kind,'')=coalesce(?,'') and id!=? "
        "order by coalesce(score,0) desc, coalesce(start_date,'') desc limit 12", (r["brand"], r["ad_kind"], aid)).fetchall()
    d["siblings"] = [dict(s) for s in sib]
    return d


@router.get("/facets")
def facets() -> dict:
    db = _db()

    def f(col: str):
        return [{"key": r["k"], "n": r["n"]} for r in db.execute(
            f"select {col} k, count(*) n from comp_ads where {col} is not null and {col} != '' group by 1 order by n desc")]
    return {"brand": f("brand"), "type": f("type"), "kind": f("ad_kind"), "season": f("season"),
            "total": db.execute("select count(*) from comp_ads").fetchone()[0],
            "last_update": db.execute("select max(updated_at) from comp_ads").fetchone()[0],
            "competitors": db.execute("select count(*) from competitors where active=1").fetchone()[0],
            "active": [{"key": int(r[0] or 0), "n": r[1]} for r in db.execute(
                "select coalesce(active,0), count(*) from comp_ads group by 1")]}


def _feed_rel(p: Optional[str]) -> Optional[str]:
    """Đường dẫn media luôn nằm dưới feed/ (như /api/as/feed/media)."""
    if not p or re.match(r"^(https?:)?//", p) or p.startswith(("/", "feed/")):
        return p
    return "feed/" + p.replace("\\", "/")


def _thumb_size(rel: Optional[str]) -> tuple[Optional[int], Optional[int]]:
    if not rel:
        return None, None
    try:
        from PIL import Image  # type: ignore
        f = sc._media_path(rel)
        if f.is_file():
            with Image.open(f) as im:
                return im.size
    except Exception:
        pass
    return None, None


@router.post("/feed/import")
def feed_import(ads: List[dict]) -> dict:
    now = sc._now()
    n = 0
    db = _db()
    with sc._wlock:
        for a in ads:
            if not a.get("id"):
                continue
            old = db.execute("select * from comp_ads where id=?", (a["id"],)).fetchone()
            cur = dict(old) if old else {}
            for c in _ALL_COLS:
                if c in ("win_signal", "score", "score_json"):
                    continue
                v = a.get(c)
                if v is None:
                    continue
                cur[c] = _dump(v) if c in _JSON_COLS else v
            if "active" in cur and cur["active"] is not None:
                cur["active"] = int(bool(cur["active"]))
            for c in ("media_path", "thumb_path"):
                cur[c] = _feed_rel(cur.get(c))
            if cur.get("media_list"):
                cur["media_list"] = json.dumps([_feed_rel(x) for x in (_j(cur["media_list"]) or [])], ensure_ascii=False)
            cur.setdefault("first_seen", now)
            if not cur.get("w") and cur.get("thumb_path"):
                cur["w"], cur["h"] = _thumb_size(cur["thumb_path"])
            _fix_days(cur)
            sc_, parts = compute_score(cur.get("days_running"), cur.get("versions"), cur.get("reposts"), cur.get("active"))
            cur["score"], cur["score_json"], cur["win_signal"] = sc_, json.dumps(parts, ensure_ascii=False), int(sc_ >= 60)
            cur["updated_at"] = now
            cols = [c for c in cur if c in _ALL_COLS or c == "updated_at"]
            sets = ",".join(f"{c}=excluded.{c}" for c in cols if c != "id")
            db.execute(f"insert into comp_ads({','.join(cols)}) values ({','.join('?' * len(cols))}) "
                       f"on conflict(id) do update set {sets}", [cur[c] for c in cols])
            n += 1
        db.commit()
    return {"upserted": n}
