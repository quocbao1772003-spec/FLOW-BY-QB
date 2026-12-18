"""Thư viện mail — tra cứu chỉ-đọc mail đối thủ kéo từ Milled (Glamnetic, sau thêm brand khác).

Dữ liệu = 1 file SQLite dựng bởi Phòng Email (email/library/milled/tools/build_db.py) + thư mục media/,
đặt ở STORAGE_DIR/mail_library/ (mail_library.sqlite + media/shot|thumb|html/<brand>/<post_slug>.*).
Thay dữ liệu = chép đè, không cần restart (kết nối mở lại khi mtime đổi — khuôn ads_library.py).
DB chưa có → trả rỗng + "missing": true (không 500).

GET /api/ml/meta
GET /api/ml/facets?brand=&template=&occasion=&offer_type=&month=&has_model=&d0=&d1=&q=
GET /api/ml/mails?...&sort=new|old&page=&per=
GET /api/ml/mails/{key:path}        (key = "<brand>/<post_slug>")
GET /api/ml/calendar?brand=&d0=&d1=
GET /api/ml/templates?brand=
GET /api/ml/dash                    (dash.json do sync_klaviyo_dash.py ghi; 404 nếu chưa có)
GET /api/ml/media/{path}            (shot|thumb|html/<brand>/<file>)
"""
from __future__ import annotations

import json
import sqlite3
import threading
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse

from flowboard.config import STORAGE_DIR
from flowboard.services import r2_store

ML_DIR = STORAGE_DIR / "mail_library"
DB_FILE = ML_DIR / "mail_library.sqlite"

router = APIRouter(prefix="/api/ml", tags=["mail-library"])

_JSON = {"sections", "palette"}
_NOTE = "Chưa có dữ liệu Thư viện mail trên server."
_tls = threading.local()

# Chiều lọc: tên tham số → cột
_DIMS = {
    "brand": "m.brand",
    "template": "coalesce(m.template, '')",
    "occasion": "coalesce(m.occasion, '')",
    "offer_type": "coalesce(m.offer_type, '')",
    "month": "substr(m.sent_date, 1, 7)",
    "has_model": "case when m.has_model is null then '' else cast(m.has_model as text) end",
}


def _db() -> Optional[sqlite3.Connection]:
    """Kết nối riêng từng thread (dùng chung 1 kết nối giữa request song song làm lẫn kết quả). None = chưa có DB."""
    if not DB_FILE.exists():
        return None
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
    for k in _JSON:
        if k in d and isinstance(d[k], str):
            try:
                d[k] = json.loads(d[k])
            except Exception:
                d[k] = []
        elif k in d and d[k] is None:
            d[k] = []
    return d


def _where(f: dict, skip: Optional[str] = None):
    cl, p = ["1=1"], []
    for k, col in _DIMS.items():
        v = f.get(k)
        if v is None or v == "" or k == skip:
            continue
        cl.append(f"{col} = ?")
        p.append("" if v == "_none" else str(v))  # "_none" = chưa gắn thẻ (cột rỗng)
    if f.get("d0") and skip != "d":
        cl.append("m.sent_date >= ?")
        p.append(f["d0"])
    if f.get("d1") and skip != "d":
        cl.append("m.sent_date <= ?")
        p.append(f["d1"])
    if f.get("q"):
        cl.append("(m.subject like ? or m.preheader like ?)")
        p += [f"%{f['q']}%"] * 2
    return " where " + " and ".join(cl), p


def _filters(brand, template, occasion, offer_type, month, has_model, d0, d1, q) -> dict:
    return {"brand": brand, "template": template, "occasion": occasion, "offer_type": offer_type, "month": month,
            "has_model": has_model, "d0": d0, "d1": d1, "q": q}


_CARD = ("m.key, m.brand, m.post_slug, m.subject, m.preheader, m.sent_at, m.sent_date, m.dow, m.hour_et, m.template, "
         "m.template_vi, m.occasion, m.offer_type, m.offer_value, m.has_model, m.thumb, m.shot, m.shot_w, m.shot_h")


@router.get("/meta")
def meta():
    db = _db()
    if db is None:
        return {"missing": True, "note": _NOTE, "total": 0, "brands": [], "d0": None, "d1": None, "tagged": 0}
    brands = [dict(r) for r in db.execute(
        "select b.slug, b.name, b.domain, b.visible_count, b.hidden_count, b.pulled_at, "
        "(select count(*) from mails x where x.brand = b.slug) n from brands b order by n desc")]
    t = db.execute("select count(*) n, min(sent_date) d0, max(sent_date) d1, count(template) tagged, count(shot) shots from mails").fetchone()
    return {"missing": False, "note": None, "total": t["n"], "d0": t["d0"], "d1": t["d1"], "tagged": t["tagged"],
            "shots": t["shots"], "brands": brands}


@router.get("/facets")
def facets(brand: Optional[str] = None, template: Optional[str] = None, occasion: Optional[str] = None,
           offer_type: Optional[str] = None, month: Optional[str] = None, has_model: Optional[str] = None,
           d0: Optional[str] = None, d1: Optional[str] = None, q: Optional[str] = None):
    db = _db()
    empty = {k: [] for k in _DIMS}
    if db is None:
        return {"missing": True, "note": _NOTE, "total": 0, **empty}
    f = _filters(brand, template, occasion, offer_type, month, has_model, d0, d1, q)
    out: dict = {"missing": False, "note": None}
    for k, col in _DIMS.items():
        w, p = _where(f, skip=k)  # đếm bỏ qua nhóm của chính nó → lọc chéo
        nm = "max(m.template_vi)" if k == "template" else "null"
        rows = db.execute(f"select {col} k, count(*) n, {nm} name from mails m{w} group by k order by n desc, k", p).fetchall()
        items = [{"key": r["k"], "n": r["n"], "name": r["name"]} for r in rows]
        if k == "month":
            items.sort(key=lambda x: x["key"], reverse=True)
        out[k] = items
    w, p = _where(f)
    out["total"] = db.execute(f"select count(*) from mails m{w}", p).fetchone()[0]
    return out


@router.get("/mails")
def mails(brand: Optional[str] = None, template: Optional[str] = None, occasion: Optional[str] = None,
          offer_type: Optional[str] = None, month: Optional[str] = None, has_model: Optional[str] = None,
          d0: Optional[str] = None, d1: Optional[str] = None, q: Optional[str] = None,
          sort: str = Query("new", pattern="^(new|old)$"), page: int = Query(1, ge=1), per: int = Query(48, ge=1, le=200)):
    db = _db()
    if db is None:
        return {"missing": True, "note": _NOTE, "total": 0, "items": []}
    w, p = _where(_filters(brand, template, occasion, offer_type, month, has_model, d0, d1, q))
    total = db.execute(f"select count(*) from mails m{w}", p).fetchone()[0]
    order = "m.sent_at desc" if sort == "new" else "m.sent_at asc"
    rows = db.execute(f"select {_CARD} from mails m{w} order by {order} limit ? offset ?", p + [per, (page - 1) * per]).fetchall()
    return {"missing": False, "note": None, "total": total, "items": [dict(r) for r in rows]}


@router.get("/mails/{key:path}")
def mail(key: str):
    db = _db()
    if db is None:
        raise HTTPException(status_code=404, detail="mail_library_missing")
    r = db.execute("select m.*, b.name brand_name, b.domain from mails m left join brands b on b.slug = m.brand where m.key = ?", (key,)).fetchone()
    if r is None:
        raise HTTPException(status_code=404, detail="not_found")
    d = _row(r)
    d["permalink"] = f"https://milled.com/{d['brand']}/{d['post_slug']}"
    return d


@router.get("/calendar")
def calendar(brand: Optional[str] = None, d0: Optional[str] = None, d1: Optional[str] = None):
    db = _db()
    if db is None:
        return {"missing": True, "note": _NOTE, "days": [], "weeks": [], "hours": [], "dows": []}
    w, p = _where({"brand": brand, "d0": d0, "d1": d1})
    days = []
    for r in db.execute(f"select m.sent_date d, count(*) n, group_concat(coalesce(m.occasion, ''), '|') oc from mails m{w} group by m.sent_date order by m.sent_date", p):
        occ: dict = {}
        for o in (r["oc"] or "").split("|"):
            if o:
                occ[o] = occ.get(o, 0) + 1
        days.append({"date": r["d"], "n": r["n"], "occasions": [{"key": k, "n": v} for k, v in sorted(occ.items(), key=lambda x: -x[1])]})
    # tuần = thứ Hai đầu tuần (strftime %w: 0=CN → lùi (w+6)%7 ngày)
    weeks = [dict(r) for r in db.execute(
        f"select date(m.sent_date, '-' || ((cast(strftime('%w', m.sent_date) as int) + 6) % 7) || ' days') wk, count(*) n from mails m{w} group by wk order by wk", p)]
    hours = [dict(r) for r in db.execute(f"select m.hour_et h, count(*) n from mails m{w} group by m.hour_et order by m.hour_et", p)]
    dows = [dict(r) for r in db.execute(f"select m.dow d, count(*) n from mails m{w} group by m.dow order by m.dow", p)]
    return {"missing": False, "note": None, "days": days, "weeks": weeks, "hours": hours, "dows": dows}


@router.get("/templates")
def templates(brand: Optional[str] = None):
    db = _db()
    if db is None:
        return {"missing": True, "note": _NOTE, "items": []}
    w, p = _where({"brand": brand})
    groups = db.execute(
        f"select m.template k, max(m.template_vi) vi, count(*) n, max(m.sent_date) last from mails m{w} group by m.template order by (m.template is null), n desc", p).fetchall()
    items = []
    for g in groups:
        cond = "m.template is null" if g["k"] is None else "m.template = ?"
        ex = db.execute(
            f"select {_CARD} from mails m{w} and {cond} order by m.sent_at desc limit 6",
            p + ([] if g["k"] is None else [g["k"]])).fetchall()
        items.append({"key": g["k"] or "", "name": g["vi"] or g["k"] or "Chưa gắn khuôn", "n": g["n"], "last": g["last"], "examples": [dict(r) for r in ex]})
    return {"missing": False, "note": None, "items": items}


@router.get("/dash")
def dash():
    """Số liệu tab Mail Handora / Số liệu — file dash.json do Phòng Email đồng bộ (đặt ở ML_DIR/dash.json)."""
    f = ML_DIR / "dash.json"
    if not f.is_file():
        raise HTTPException(status_code=404, detail="dash_missing")
    try:
        data = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise HTTPException(status_code=404, detail="dash_unreadable")
    return JSONResponse(data, headers={"Cache-Control": "no-cache"})


# html mail của đối thủ: chặn script/form/iframe; ảnh/CSS từ CDN của họ vẫn xem được.
_HTML_CSP = ("sandbox; default-src 'none'; img-src * data:; style-src 'unsafe-inline' *; font-src * data:; "
             "media-src *; base-uri 'none'; form-action 'none'")


@router.get("/media/{path:path}")
def media(path: str):
    root = (ML_DIR / "media").resolve()
    f = (root / path.replace("\\", "/")).resolve()
    try:
        f.relative_to(root)
    except ValueError:
        raise HTTPException(status_code=400, detail="bad_path")
    if not f.is_file():
        rd = r2_store.redirect(f, 86400)
        if rd is not None:
            return rd
        raise HTTPException(status_code=404, detail="not_found")
    r2_store.note_use(f)
    if f.suffix.lower() in (".html", ".htm"):
        return FileResponse(str(f), media_type="text/html; charset=utf-8",
                            headers={"Content-Security-Policy": _HTML_CSP, "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=86400"})
    return FileResponse(str(f), headers={"Cache-Control": "public, max-age=86400"})
