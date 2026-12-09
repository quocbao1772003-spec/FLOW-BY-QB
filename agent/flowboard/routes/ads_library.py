"""Thư viện Ads — tra cứu chỉ-đọc creative Meta + lý do thắng/thua + gợi ý mùa tới.

Dữ liệu = 1 file SQLite dựng bởi Phòng Meta Ads (ads-library/data/ads_library.sqlite) + thư mục media/,
đặt ở STORAGE_DIR/ads_library/ (ads_library.sqlite + media/img|vid|oth). Thay dữ liệu = chép đè, không cần
restart: kết nối mở lại khi mtime đổi (khuôn design_library.py).

GET /api/al/meta
GET /api/al/facets?concept=&label=&clabel=&season=&kind=&bm=&q=
GET /api/al/creatives?...&sort=spend|roas|new&page=&per=
GET /api/al/creatives/{key}
GET /api/al/concepts
GET /api/al/seasons
GET /api/al/insight
GET /api/al/top?days=7|14|30&n=10   (top creative win trong N ngày gần nhất)
GET /api/al/media/{path}   (img/xxx.jpg, vid/xxx.mp4 ...)
"""
from __future__ import annotations

import json
import sqlite3
import threading
from datetime import date
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse

from flowboard.config import STORAGE_DIR
from flowboard.services import r2_store

AL_DIR = STORAGE_DIR / "ads_library"
DB_FILE = AL_DIR / "ads_library.sqlite"

router = APIRouter(prefix="/api/al", tags=["ads-library"])


_JSON = {"conditions", "top_loss_codes", "reason_codes", "evidence", "loss_codes", "seasons", "products"}

# Nhãn creative = kết quả tốt nhất trong các lần test (rk: 5 win … 1 chưa đủ data)
_LABEL_OF = {5: "win", 4: "win_retarget", 3: "loss", 2: "neutral", 1: "nodata"}
_RANK_OF = {v: k for k, v in _LABEL_OF.items()}


_tls = threading.local()


def _db() -> sqlite3.Connection:
    # 1 kết nối / thread: dùng chung 1 kết nối giữa các request song song làm lẫn kết quả (IndexError / 500)
    if not DB_FILE.exists():
        raise HTTPException(status_code=503, detail="ads_library_missing")
    m = DB_FILE.stat().st_mtime
    c = getattr(_tls, "conn", None)
    if c is None or getattr(_tls, "mtime", None) != m:
        if c is not None:
            try:
                c.close()
            except Exception:
                pass
        c = sqlite3.connect(f"file:{DB_FILE.as_posix()}?mode=ro&immutable=1", uri=True, check_same_thread=False)
        c.row_factory = sqlite3.Row
        _tls.conn, _tls.mtime = c, m
    return c


def _row(r: sqlite3.Row) -> dict:
    d = dict(r)
    for k in list(d):
        if k in _JSON and isinstance(d[k], str):
            try:
                d[k] = json.loads(d[k])
            except Exception:
                pass
    return d


def _media(p: Optional[str]) -> Optional[str]:
    """'media\\img\\x.jpg' -> 'img/x.jpg' (đường dẫn cho endpoint /media)."""
    if not p:
        return None
    s = p.replace("\\", "/")
    return s[6:] if s.startswith("media/") else s


_AGG = """
select t.creative_key k, sum(t.spend) sp, sum(t.value) val, sum(t.purchases) pur, count(*) n_tests,
       max(case t.result when 'win' then 5 when 'win_retarget' then 4 when 'loss' then 3 when 'neutral' then 2 else 1 end) rk
from tests t group by t.creative_key
"""
_BASE = f"""
from creatives c
left join ({_AGG}) g on g.k = c.creative_key
left join concepts cc on cc.concept_id = c.concept_id
left join concept_names cn on cn.concept_id = c.concept_id
"""
_SEL = ("select c.*, g.sp, g.val, g.pur, g.n_tests, g.rk, coalesce(cn.name, cc.name) cname, cc.label clabel, "
        "exists(select 1 from ads x where x.creative_key = c.creative_key and x.effective_status = 'ACTIVE') is_live " + _BASE)


_LIVE = "select creative_key from ads where effective_status = 'ACTIVE' and creative_key is not null"


def _where(concept, label, clabel, season, kind, bm, q, status=None, d0=None, d1=None):
    cl, p = ["coalesce(g.sp, c.spend, 0) > 0"], []
    if status == "live":
        cl.append(f"c.creative_key in ({_LIVE})")
    elif status == "off":
        cl.append(f"c.creative_key not in ({_LIVE})")
    if d0:
        cl.append("coalesce(c.last_date, '9999') >= ?")
        p.append(d0)
    if d1:
        cl.append("coalesce(c.first_date, '0000') <= ?")
        p.append(d1)
    if concept:
        cl.append("c.concept_id = ?")
        p.append(concept)
    if label == "nodata":
        cl.append("coalesce(g.rk, 1) = 1")
    elif label in _RANK_OF:
        cl.append("g.rk = ?")
        p.append(_RANK_OF[label])
    if clabel:
        cl.append("cc.label = ?")
        p.append(clabel)
    if season:
        cl.append("c.season = ?")
        p.append(season)
    if kind:
        cl.append("c.kind = ?")
        p.append(kind)
    if bm:
        cl.append("c.creative_key in (select t.creative_key from tests t join campaigns ca on ca.campaign_id = t.campaign_id where ca.budget_mode = ?)")
        p.append(bm)
    if q:
        cl.append("(c.creative_key like ? or c.creative_key in (select creative_key from ads where name like ? or headline like ? or primary_text like ?))")
        p += [f"%{q}%"] * 4
    return " where " + " and ".join(cl), p


def _card(r: sqlite3.Row) -> dict:
    sp = r["sp"] or r["spend"] or 0
    return {
        "key": r["creative_key"], "kind": r["kind"], "thumb": _media(r["thumb_path"]), "file": _media(r["file_path"]),
        "spend": round(sp, 2), "roas": round(r["val"] / r["sp"], 2) if r["sp"] and r["val"] is not None else None,
        "purchases": r["pur"] or 0, "label": _LABEL_OF.get(r["rk"] or 1, "nodata"), "n_tests": r["n_tests"] or 0,
        "concept_id": r["concept_id"], "concept_name": r["cname"] or r["concept_id"], "concept_label": r["clabel"],
        "season": r["season"], "first_date": r["first_date"], "last_date": r["last_date"],
        "w": r["width"], "h": r["height"], "live": bool(r["is_live"]) if "is_live" in r.keys() else None,
    }


@router.get("/meta")
def meta() -> dict:
    db = _db()
    d = {r["key"]: r["value"] for r in db.execute("select key,value from meta")}
    ref = {r["key"]: r["value"] for r in db.execute("select key,value from shopify_ref")}
    t = db.execute("select sum(spend) sp, sum(value) v, min(date) d0, max(date) d1 from metrics_daily").fetchone()
    f = lambda k: float(ref.get(k) or 0)
    return {
        "built_at": d.get("built_at"), "creatives": db.execute("select count(*) from creatives").fetchone()[0],
        "ads": db.execute("select count(*) from ads").fetchone()[0], "concepts": db.execute("select count(*) from concepts").fetchone()[0],
        "spend": round(t["sp"] or 0), "roas": round((t["v"] or 0) / t["sp"], 2) if t["sp"] else None, "d0": t["d0"], "d1": t["d1"],
        "breakeven": f("breakeven_roas_meta"), "win_roas": f("win_roas_meta"), "aov": f("aov_meta"),
        "cpa_be": f("cpa_breakeven"), "ctr_median": f("link_ctr_median"), "k_meta": f("K_meta_to_shopify"),
    }


@router.get("/facets")
def facets(concept: Optional[str] = None, label: Optional[str] = None, clabel: Optional[str] = None, season: Optional[str] = None,
           kind: Optional[str] = None, bm: Optional[str] = None, q: Optional[str] = None,
           status: Optional[str] = None, d0: Optional[str] = None, d1: Optional[str] = None) -> dict:
    db = _db()
    cur = {"concept": concept, "label": label, "clabel": clabel, "season": season, "kind": kind, "bm": bm}
    ex = dict(status=status, d0=d0, d1=d1)

    def count(col: str, skip: str):
        a = {**cur, skip: None}
        w, p = _where(a["concept"], a["label"], a["clabel"], a["season"], a["kind"], a["bm"], q, **ex)
        return db.execute(f"select {col} k, count(*) n {_BASE} {w} and {col} is not null group by 1 order by n desc", p).fetchall()

    names = {r["concept_id"]: r["name"] for r in db.execute("select concept_id,name from concept_names")}
    out: dict = {
        "label": [{"key": _LABEL_OF.get(r["k"], "nodata"), "n": r["n"]} for r in count("coalesce(g.rk,1)", "label")],
        "clabel": [{"key": r["k"], "n": r["n"]} for r in count("cc.label", "clabel")],
        "concept": [{"key": r["k"], "name": names.get(r["k"], r["k"]), "n": r["n"]} for r in count("c.concept_id", "concept")],
        "season": [{"key": r["k"], "n": r["n"]} for r in count("c.season", "season")],
        "kind": [{"key": r["k"], "n": r["n"]} for r in count("c.kind", "kind")],
    }
    w, p = _where(concept, label, clabel, season, kind, None, q, **ex)
    out["bm"] = [{"key": r["bm"], "n": r["n"]} for r in db.execute(
        f"select ca.budget_mode bm, count(distinct c.creative_key) n {_BASE} join tests t on t.creative_key = c.creative_key "
        f"join campaigns ca on ca.campaign_id = t.campaign_id {w} group by 1 order by n desc", p)]
    w, p = _where(concept, label, clabel, season, kind, bm, q, None, d0, d1)
    out["status"] = [
        {"key": "live", "n": db.execute(f"select count(*) {_BASE} {w} and c.creative_key in ({_LIVE})", p).fetchone()[0]},
        {"key": "off", "n": db.execute(f"select count(*) {_BASE} {w} and c.creative_key not in ({_LIVE})", p).fetchone()[0]},
    ]
    w, p = _where(concept, label, clabel, season, kind, bm, q, **ex)
    out["total"] = db.execute(f"select count(*) {_BASE} {w}", p).fetchone()[0]
    return out


@router.get("/creatives")
def creatives(concept: Optional[str] = None, label: Optional[str] = None, clabel: Optional[str] = None, season: Optional[str] = None,
              kind: Optional[str] = None, bm: Optional[str] = None, q: Optional[str] = None,
              status: Optional[str] = None, d0: Optional[str] = None, d1: Optional[str] = None,
              sort: str = Query(default="spend", pattern="^(spend|roas|new)$"),
              page: int = Query(default=1, ge=1), per: int = Query(default=48, ge=1, le=200)) -> dict:
    db = _db()
    w, p = _where(concept, label, clabel, season, kind, bm, q, status, d0, d1)
    total = db.execute(f"select count(*) {_BASE} {w}", p).fetchone()[0]
    order = {"spend": "coalesce(g.sp, c.spend, 0) desc",
             "roas": "(case when coalesce(g.sp,0) >= 50 then g.val / g.sp else -1 end) desc",
             "new": "c.last_date desc, c.spend desc"}[sort]
    rows = db.execute(f"{_SEL} {w} order by {order} limit ? offset ?", [*p, per, (page - 1) * per]).fetchall()
    return {"total": total, "items": [_card(r) for r in rows]}


def _has(db, table: str) -> bool:
    return db.execute("select 1 from sqlite_master where name = ?", (table,)).fetchone() is not None


@router.get("/daily")
def daily(key: str) -> dict:
    """Chuỗi ngày của 1 creative (gộp mọi ad set) + vòng đời từng lần test → biểu đồ."""
    db = _db()
    rows = db.execute(
        "select m.date d, sum(m.spend) sp, sum(m.value) v, sum(m.purchases) p, sum(m.link_clicks) lc, sum(m.impressions) imp, "
        "sum(m.frequency * m.impressions) / nullif(sum(m.impressions), 0) fr from metrics_daily m join ads a on a.ad_id = m.ad_id "
        "where a.creative_key = ? group by 1 order by 1", (key,)).fetchall()
    days = [{"d": r["d"], "spend": round(r["sp"] or 0, 2), "value": round(r["v"] or 0, 2), "pur": r["p"] or 0,
             "ctr": round(100 * (r["lc"] or 0) / r["imp"], 2) if r["imp"] else None, "freq": round(r["fr"], 2) if r["fr"] else None}
            for r in rows]
    life = []
    if _has(db, "test_lifecycle"):
        life = [_row(x) for x in db.execute(
            "select l.*, s.name adset from test_lifecycle l left join adsets s on s.adset_id = l.adset_id "
            "where l.creative_key = ? order by l.spend desc", (key,))]
    return {"days": days, "lifecycle": life}


@router.get("/templates")
def templates(limit: int = Query(default=60, ge=1, le=200)) -> dict:
    """Template win: creative thắng (ROAS ≥ ngưỡng thắng, đủ data) xếp theo điểm = ROAS × log(chi); kèm gợi ý scale."""
    db = _db()
    ref = {r["key"]: r["value"] for r in db.execute("select key,value from shopify_ref")}
    win = float(ref.get("win_roas_meta") or 1.3)
    life = "left join (select creative_key, max(peak_roas) peak, sum(label='win_late_off') late, avg(fatigue_day) fd " \
           "from test_lifecycle group by 1) l on l.creative_key = c.creative_key" if _has(db, "test_lifecycle") else \
           "left join (select null creative_key, null peak, null late, null fd) l on 0"
    rows = db.execute(
        f"select c.*, g.sp, g.val, g.pur, g.n_tests, g.rk, coalesce(cn.name, cc.name) cname, cc.label clabel, l.peak, l.late, l.fd {_BASE} {life} "
        "where g.sp >= 150 and g.val / g.sp >= ? and g.pur >= 5 "
        "order by (g.val / g.sp) * (1 + ln(g.sp)) desc limit ?", (win, limit)).fetchall()
    out = []
    for r in rows:
        d = _card(r)
        d["peak_roas"] = round(r["peak"], 2) if r["peak"] else None
        d["late_off"] = r["late"] or 0
        d["fatigue_day"] = round(r["fd"] + 1) if r["fd"] is not None else None
        nxt = db.execute("select season_name, holiday_next, window_open from season_playbook where concept_id = ? and kind = 'win' "
                         "and holiday_next >= ? order by holiday_next limit 2", (r["concept_id"], date.today().isoformat())).fetchall() \
            if r["concept_id"] and _has(db, "season_playbook") else []
        d["scale_to"] = [dict(x) for x in nxt]
        out.append(d)
    return {"items": out, "win_roas": win}


@router.get("/top")
def top(days: int = Query(default=7), n: int = Query(default=10, ge=1, le=50)) -> dict:
    """Top creative win trong N ngày gần nhất (lùi từ ngày lớn nhất của metrics_daily).

    Win = chi >= $30, >= 2 purchase, ROAS >= 1.3; xếp theo ROAS x ln(1+chi) như /templates."""
    if days not in (7, 14, 30):
        raise HTTPException(status_code=422, detail="days must be 7, 14 or 30")
    db = _db()
    end = db.execute("select max(date) from metrics_daily").fetchone()[0]
    if not end:
        return {"items": [], "days": days, "d0": None, "d1": None}
    rows = db.execute(
        "select a.creative_key k, sum(m.spend) sp, sum(m.value) val, sum(m.purchases) pur "
        "from metrics_daily m join ads a on a.ad_id = m.ad_id "
        "where a.creative_key is not null and m.date > date(?, ?) and m.date <= ? "
        "group by a.creative_key having sp >= 30 and pur >= 2 and val / sp >= 1.3 "
        "order by (val / sp) * ln(1 + sp) desc limit ?", (end, f"-{days} day", end, n)).fetchall()
    out = []
    for r in rows:
        c = db.execute(
            "select c.kind, c.thumb_path, coalesce(cn.name, cc.name) cname, c.concept_id from creatives c "
            "left join concepts cc on cc.concept_id = c.concept_id left join concept_names cn on cn.concept_id = c.concept_id "
            "where c.creative_key = ?", (r["k"],)).fetchone()
        if not c:
            continue
        nm = c["cname"] or c["concept_id"] or "Chưa gắn concept"
        out.append({"key": r["k"], "name": nm, "concept": c["cname"] or c["concept_id"], "thumb": _media(c["thumb_path"]),
                    "spend": round(r["sp"], 2), "roas": round(r["val"] / r["sp"], 2), "purchases": int(r["pur"] or 0), "type": c["kind"]})
    return {"items": out, "days": days, "d0": db.execute("select date(?, ?)", (end, f"-{days - 1} day")).fetchone()[0], "d1": end}


@router.get("/structure")
def structure() -> dict:
    """Cấu trúc camp: xếp hạng theo từng chiều cài đặt + top/bottom ad set có cài đặt chi tiết + đề xuất setup."""
    db = _db()
    out: dict = {"rank": {}, "top": [], "bottom": [], "reco": []}
    if _has(db, "setup_rank"):
        for r in db.execute("select * from setup_rank order by dim, spend desc"):
            out["rank"].setdefault(r["dim"], []).append(dict(r))
    if _has(db, "camp_setup"):
        cols = ("id, name, budget_mode, objective, optimization_goal, bid_strategy, budget, attribution, audience_type, age_min, age_max, "
                "genders, geo, placements, n_ads_active_avg, spend, roas, purchases, cpa, days, win_rate, status")
        out["top"] = [dict(r) for r in db.execute(
            f"select {cols} from camp_setup where level = 'adset' and spend >= 1000 order by roas desc limit 8")]
        out["bottom"] = [dict(r) for r in db.execute(
            f"select {cols} from camp_setup where level = 'adset' and spend >= 1000 order by roas asc limit 5")]
    if _has(db, "setup_reco"):
        out["reco"] = [dict(r) for r in db.execute("select * from setup_reco order by section, rank")]
    return out


@router.get("/audience")
def audience() -> dict:
    """Chân dung khách hàng: aud_rank (section → danh sách) + tóm tắt nếu có."""
    db = _db()
    # aud_rank dạng dài (section, key, label, metric, value, extra) → dạng rộng: sections[section] = [{key,label,extra,<metric>:value...}]
    out: dict = {"sections": {}}
    if _has(db, "aud_rank"):
        rows: dict = {}
        for r in db.execute("select section, key, label, metric, value, extra from aud_rank order by section, rowid"):
            k = (r["section"], r["key"])
            if k not in rows:
                ex = r["extra"]
                if isinstance(ex, str) and ex[:1] in "{[":
                    try:
                        ex = json.loads(ex)
                    except Exception:
                        pass
                rows[k] = {"key": r["key"], "label": r["label"] or r["key"], "extra": ex or None}
                out["sections"].setdefault(r["section"], []).append(rows[k])
            rows[k][r["metric"]] = r["value"]
    return out


@router.get("/elements")
def elements() -> dict:
    """Xếp hạng yếu tố creative (đa nhãn) + concept có độ tin cậy + tổ hợp."""
    db = _db()
    out: dict = {"elements": [], "concepts": [], "pairs": []}
    names = {r[0]: r[1] for r in db.execute("select * from element_names")} if _has(db, "element_names") else {}
    if _has(db, "element_rank"):
        out["elements"] = [{**dict(r), "name": names.get(r["element"], r["element"])} for r in db.execute(
            "select * from element_rank order by (rank is null), rank, roas_shrunk desc")]
    if _has(db, "concept_rank"):
        cn = {r[0]: r[1] for r in db.execute("select concept_id, name from concept_names")}
        out["concepts"] = [{**dict(r), "name": cn.get(r["concept_id"], r["concept_id"])} for r in db.execute(
            "select * from concept_rank order by (rank is null), rank, roas_shrunk desc")]
    if _has(db, "combo_rank"):
        out["pairs"] = [{**dict(r), "name_a": names.get(r["element_a"], r["element_a"]), "name_b": names.get(r["element_b"], r["element_b"])}
                        for r in db.execute("select * from combo_rank order by roas_shrunk desc limit 30")]
    out["names"] = names
    return out


@router.get("/creatives/{key:path}")
def creative(key: str) -> dict:
    db = _db()
    r = db.execute(f"{_SEL} where c.creative_key = ?", (key,)).fetchone()
    if r is None:
        raise HTTPException(status_code=404, detail="not_found")
    d = _card(r)
    d["width"], d["height"] = r["width"], r["height"]
    d["tags"] = {k: r[k] for k in ("subject", "season", "style", "main_color", "offer_image", "offer_copy", "copy_angle", "text_area_pct", "format")}
    ad = db.execute("select * from ads where creative_key = ? order by created_time desc limit 1", (key,)).fetchone()
    d["copy"] = {"headline": ad["headline"], "body": ad["primary_text"], "link": ad["link"], "cta": ad["cta"], "name": ad["name"]} if ad else None
    d["live"] = db.execute("select count(*) from ads where creative_key = ? and effective_status = 'ACTIVE'", (key,)).fetchone()[0]
    d["segments"] = {x["segment"]: {"spend": round(x["sp"] or 0), "roas": round((x["v"] or 0) / x["sp"], 2) if x["sp"] else None}
                     for x in db.execute(
                         "select g.segment, sum(g.spend) sp, sum(g.value) v from metrics_segment_daily g join ads a on a.ad_id = g.ad_id "
                         "where a.creative_key = ? group by 1", (key,))}
    d["tests"] = [_row(t) for t in db.execute(
        "select t.*, s.name adset, ca.name camp, ca.budget_mode bm, tr.reason_codes, tr.evidence, tr.pair_note, tr.timing, tr.page_type, "
        "tr.funnel_break from tests t left join adsets s on s.adset_id = t.adset_id left join campaigns ca on ca.campaign_id = t.campaign_id "
        "left join test_reasons tr on tr.creative_key = t.creative_key and tr.adset_id = t.adset_id "
        "where t.creative_key = ? and t.spend >= 1 order by t.spend desc limit 30", (key,))]
    cid = d["concept_id"]
    d["concept"], d["concept_conditions"], d["next_seasons"], d["same_concept"] = None, None, [], []
    if cid:
        c = db.execute("select * from concepts where concept_id = ?", (cid,)).fetchone()
        cc = db.execute("select * from concept_conditions where concept_id = ?", (cid,)).fetchone()
        d["concept"] = _row(c) if c else None
        d["concept_conditions"] = _row(cc) if cc else None
        d["next_seasons"] = [_row(x) for x in db.execute(
            "select * from season_playbook where concept_id = ? and holiday_next >= ? order by holiday_next, kind desc limit 6",
            (cid, date.today().isoformat()))]
        d["same_concept"] = [_card(x) for x in db.execute(
            f"{_SEL} where c.concept_id = ? and c.creative_key != ? and coalesce(g.sp,0) > 0 order by g.sp desc limit 12", (cid, key))]
    return d


@router.get("/concepts")
def concepts() -> dict:
    db = _db()
    names = {r["concept_id"]: r["name"] for r in db.execute("select concept_id,name from concept_names")}
    items = []
    for r in db.execute("select * from concepts order by case label when 'win' then 0 when 'win_conditional' then 1 else 2 end, spend desc"):
        d = _row(r)
        d["name"] = names.get(d["concept_id"], d["name"])
        items.append(d)
    return {"items": items}


@router.get("/seasons")
def seasons() -> dict:
    db = _db()
    names = {r["concept_id"]: r["name"] for r in db.execute("select concept_id,name from concept_names")}
    thumbs = {r["creative_key"]: r["thumb_path"] for r in db.execute("select creative_key, thumb_path from creatives")}
    by: dict = {}
    for r in db.execute("select * from season_playbook order by holiday_next, kind desc, roas desc"):
        d = _row(r)
        d["concept_name"] = names.get(d["concept_id"], d["concept_id"])
        d["thumb"] = _media(thumbs.get(d["creative_key"]))
        s = by.setdefault(d["season_key"], {
            "season_key": d["season_key"], "season_name": d["season_name"], "holiday_next": d["holiday_next"],
            "window_open": d["window_open"], "best_lead": d["best_lead"], "confidence": d["confidence"], "win": [], "loss": []})
        s["win" if d["kind"] == "win" else "loss"].append(d)
    today = date.today().isoformat()
    items = sorted(by.values(), key=lambda s: s["holiday_next"] or "9")
    for s in items:
        s["upcoming"] = (s["holiday_next"] or "") >= today
    return {"today": today, "items": items}


@router.get("/insight")
def insight() -> dict:
    db = _db()
    lab = [dict(r) for r in db.execute(
        "select label, count(*) n, round(sum(spend)) sp, round(sum(roas*spend)/nullif(sum(spend),0),2) roas from concepts group by 1")]
    bm = [dict(r) for r in db.execute(
        "select ca.budget_mode bm, count(distinct ca.campaign_id) n, round(sum(m.spend)) sp, round(sum(m.value)/sum(m.spend),2) roas "
        "from metrics_daily m join ads a on a.ad_id = m.ad_id join campaigns ca on ca.campaign_id = a.campaign_id group by 1 order by sp desc")]
    codes: dict = {"win": {}, "loss": {}}
    for r in db.execute("select reason_codes from test_reasons"):
        try:
            cs = json.loads(r["reason_codes"] or "[]")
        except Exception:
            cs = []
        for c in cs:
            k = "win" if str(c).startswith("W_") else "loss"
            codes[k][c] = codes[k].get(c, 0) + 1
    reasons = {k: sorted(({"code": c, "n": n} for c, n in v.items()), key=lambda x: -x["n"]) for k, v in codes.items()}
    return {"meta": meta(), "labels": lab, "budget_modes": bm, "reasons": reasons, "concepts": concepts()["items"]}


_THUMB_W = (160, 320, 480, 640)
_THUMB_LOCK = threading.Lock()


def _thumb(f, rel: str, w: int):
    """Bản thu nhỏ webp rộng w px, cache ở AL_DIR/thumbs/<w>/<rel>.webp (tạo 1 lần)."""
    out = AL_DIR / "thumbs" / str(w) / (rel + ".webp")
    if out.is_file() and out.stat().st_mtime >= f.stat().st_mtime:
        return out
    from PIL import Image  # type: ignore

    with _THUMB_LOCK:
        if out.is_file() and out.stat().st_mtime >= f.stat().st_mtime:
            return out
        out.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(f) as im:
            im = im.convert("RGB")
            if im.width > w:
                im = im.resize((w, max(1, round(im.height * w / im.width))), Image.LANCZOS)
            tmp = out.with_suffix(".tmp")
            im.save(tmp, "WEBP", quality=80, method=4)
            tmp.replace(out)
    return out


@router.get("/media/{path:path}")
def media(path: str, w: Optional[int] = Query(None)):
    root = (AL_DIR / "media").resolve()
    rel = path.replace("\\", "/")
    f = (root / rel).resolve()
    try:
        f.relative_to(root)
    except ValueError:
        raise HTTPException(status_code=400, detail="bad_path")
    if w and w in _THUMB_W and not f.is_file():
        tf = AL_DIR / "thumbs" / str(w) / (rel + ".webp")
        if tf.is_file():
            r2_store.note_use(tf)
            return FileResponse(str(tf), media_type="image/webp", headers={"Cache-Control": "public, max-age=604800, immutable"})
        rd = r2_store.redirect(tf, 604800)
        if rd is not None:
            return rd
    if not f.is_file():
        rd = r2_store.redirect(f, 86400)
        if rd is not None:
            return rd
        raise HTTPException(status_code=404, detail="not_found")
    cache = {"Cache-Control": "public, max-age=604800, immutable"} if w else {"Cache-Control": "public, max-age=86400"}
    if w and w in _THUMB_W and f.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp"):
        try:
            th = _thumb(f, str(f.relative_to(root)).replace("\\", "/"), w)
            r2_store.note_use(th)
            return FileResponse(str(th), media_type="image/webp", headers=cache)
        except Exception:
            pass  # ảnh hỏng/không đọc được → trả ảnh gốc
    r2_store.note_use(f)
    return FileResponse(str(f), headers=cache)
