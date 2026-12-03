"""Ads Scale (/api/as/*): lưu trạng thái job scale/clone creative win, item ảnh, feed đối thủ.

DB riêng STORAGE_DIR/ads_scale/scale.sqlite (tự tạo bảng), media STORAGE_DIR/ads_scale/media.
Đọc Thư viện Ads (ads_library.sqlite) CHỈ-ĐỌC. Runner (máy chính) poll /jobs?status=queued.
"""
from __future__ import annotations

import json
import re
import sqlite3
import threading
import time
import uuid
from typing import Any, List, Optional

import hashlib
import io
import ipaddress
import socket
from urllib.parse import urljoin, urlparse

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

from flowboard.config import STORAGE_DIR

AS_DIR = STORAGE_DIR / "ads_scale"
DB_FILE = AS_DIR / "scale.sqlite"
MEDIA = AS_DIR / "media"
AL_DB = STORAGE_DIR / "ads_library" / "ads_library.sqlite"

router = APIRouter(prefix="/api/as", tags=["ads-scale"])

PRESETS = [
    {"id": "P1", "name": "Bán chạy 30 ngày", "desc": "Top doanh thu 30 ngày gần nhất, đang ACTIVE, đúng mùa", "icon": "trending-up"},
    {"id": "P2", "name": "Đang lên", "desc": "Doanh thu 7 ngày gấp ≥2 lần nền 23 ngày trước (≥$100)", "icon": "rocket"},
    {"id": "P3", "name": "Mới nhất", "desc": "Sản phẩm mới đăng gần đây nhất", "icon": "sparkles"},
    {"id": "P4", "name": "SP trong ad win", "desc": "Sản phẩm xuất hiện trong creative đã thắng test", "icon": "trophy"},
    {"id": "P5", "name": "ATC cao", "desc": "Tỉ lệ thêm giỏ / click Meta cao (≥500 click)", "icon": "shopping-cart"},
    {"id": "P6", "name": "Hợp mùa Noel/Năm mới", "desc": "Bán chạy 30 ngày, lọc theo mùa hiện tại", "icon": "gift"},
    {"id": "P7", "name": "Cùng collection", "desc": "Sản phẩm cùng collection với sản phẩm của ad win", "icon": "layers"},
    {"id": "P8", "name": "Cùng màu / style", "desc": "Cùng style (cat eye, french tip, polka dot…) với mẫu thắng", "icon": "palette"},
    {"id": "P9", "name": "Bán được, chưa có ad", "desc": "Doanh thu 30 ngày ≥$150 nhưng chưa có creative nào", "icon": "package-search"},
    {"id": "P10", "name": "Tùy chọn", "desc": "Chọn tay, dán handle/link hoặc tìm theo tag", "icon": "hand"},
]

_tls = threading.local()
_wlock = threading.Lock()

_SCHEMA = """
create table if not exists jobs(
  id text primary key, kind text, source_key text, has_product int default 0, status text default 'draft', step int default 1,
  params_json text, analysis_json text, products_json text, progress_json text, cost_usd real default 0,
  created_by text, created_at text, updated_at text, error text);
create table if not exists items(
  id text primary key, job_id text, idx int, product_handle text, ref_url text, ref_score int, ref_status text,
  status text default 'pending', image_path text, qa_score int, qa_json text, reason text, copy_json text,
  cost_usd real default 0, updated_at text);
create index if not exists ix_items_job on items(job_id, idx);
create index if not exists ix_jobs_status on jobs(status, kind);
create table if not exists comp_ads(
  id text primary key, brand text, page_id text, start_date text, last_seen text, days_running int, versions int,
  type text, ad_kind text, season text, media_path text, thumb_path text, body text, title text, cta text, link text,
  active int, win_signal int, first_seen text, updated_at text);
create index if not exists ix_comp_brand on comp_ads(brand);
"""

_J_JSON = ("params_json", "analysis_json", "products_json", "progress_json")
_J_COLS = {"kind", "source_key", "has_product", "status", "step", "cost_usd", "error", *_J_JSON}
_I_JSON = ("qa_json", "copy_json", "parts_json")
_I_COLS = {"product_handle", "ref_url", "ref_score", "ref_status", "status", "image_path", "qa_score", "reason", "cost_usd", *_I_JSON}
_JOB_STATUS = {"draft", "queued", "running", "review", "done", "failed", "cancelled"}
_ITEM_STATUS = {"pending", "gen", "qa", "ready", "approved", "rejected", "redo", "failed"}


def _now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def _db() -> sqlite3.Connection:
    c = getattr(_tls, "conn", None)
    if c is None or getattr(_tls, "path", None) != str(DB_FILE):
        DB_FILE.parent.mkdir(parents=True, exist_ok=True)
        c = sqlite3.connect(str(DB_FILE), check_same_thread=False, timeout=30)
        c.row_factory = sqlite3.Row
        c.execute("pragma journal_mode=wal")
        c.execute("pragma busy_timeout=30000")
        c.executescript(_SCHEMA)
        try:  # 03/12: ảnh trung gian từng creative (mood/nền/cutout/ghép) cho bước 5
            c.execute("alter table items add column parts_json text")
        except sqlite3.OperationalError:
            pass
        _tls.conn, _tls.path = c, str(DB_FILE)
    return c


def _al() -> sqlite3.Connection:
    if not AL_DB.exists():
        raise HTTPException(503, "ads_library_missing")
    m = AL_DB.stat().st_mtime
    c = getattr(_tls, "al", None)
    if c is None or getattr(_tls, "al_m", None) != m:
        if c is not None:
            try:
                c.close()
            except Exception:
                pass
        c = sqlite3.connect(f"file:{AL_DB.as_posix()}?mode=ro&immutable=1", uri=True, check_same_thread=False)
        c.row_factory = sqlite3.Row
        _tls.al, _tls.al_m = c, m
    return c


def _write(sql: str, params: tuple | list = ()) -> sqlite3.Cursor:
    with _wlock:
        db = _db()
        cur = db.execute(sql, params)
        db.commit()
        return cur


def _loads(v: Any) -> Any:
    if isinstance(v, str) and v:
        try:
            return json.loads(v)
        except Exception:
            return v
    return v


def _dumps(v: Any) -> Optional[str]:
    return None if v is None else (v if isinstance(v, str) else json.dumps(v, ensure_ascii=False))


def _job(r: sqlite3.Row) -> dict:
    d = dict(r)
    for k in _J_JSON:
        d[k] = _loads(d.get(k))
    return d


def _item(r: sqlite3.Row) -> dict:
    d = dict(r)
    for k in _I_JSON:
        d[k] = _loads(d.get(k))
    d["image"] = d["image_path"]
    d["parts"] = d.get("parts_json") or []  # [{kind, path, label, ts}] -> ảnh qua /api/as/media/<path>
    return d


def _user() -> Optional[str]:
    try:
        from flowboard.services import kanban as kb
        u = kb.me()
        return str(getattr(u, "id", None) or getattr(u, "username", None) or "") or None if u else None
    except Exception:
        return None


def _get_job(jid: str) -> sqlite3.Row:
    r = _db().execute("select * from jobs where id=?", (jid,)).fetchone()
    if r is None:
        raise HTTPException(404, "job_not_found")
    return r


def _get_item(iid: str) -> sqlite3.Row:
    r = _db().execute("select * from items where id=?", (iid,)).fetchone()
    if r is None:
        raise HTTPException(404, "item_not_found")
    return r


def _safe(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", name)[:120] or "x"


def _media_path(rel: str):
    root = MEDIA.resolve()
    f = (root / rel.replace("\\", "/")).resolve()
    try:
        f.relative_to(root)
    except ValueError:
        raise HTTPException(400, "bad_path")
    return f


# ── meta / candidates ─────────────────────────────────────────────────────

@router.get("/meta")
def meta() -> dict:
    db = _db()
    n = db.execute("select count(*) from jobs").fetchone()[0]
    last = db.execute("select max(updated_at) from comp_ads").fetchone()[0]
    return {"n_jobs": n, "last_feed_update": last, "presets": PRESETS}


def _has(db, t: str) -> bool:
    return db.execute("select 1 from sqlite_master where name=?", (t,)).fetchone() is not None


@router.get("/candidates")
def candidates(limit: int = Query(default=60, ge=1, le=300)) -> dict:
    db = _al()
    cl = _has(db, "concepts")
    rows = db.execute(
        "select c.creative_key k, c.thumb_path, c.file_path, c.subject, c.format, c.offer_image, c.concept_id, "
        "g.sp, g.val, g.win, "
        + ("cc.label clabel, coalesce(cn.name, cc.name) cname " if cl else "null clabel, null cname ")
        + "from creatives c "
        "left join (select creative_key, sum(spend) sp, sum(value) val, "
        "max(case when result in ('win','win_retarget') then 1 else 0 end) win from tests group by 1) g on g.creative_key = c.creative_key "
        + ("left join concepts cc on cc.concept_id = c.concept_id left join concept_names cn on cn.concept_id = c.concept_id " if cl else "")
        + "where coalesce(g.sp, 0) > 0 and (g.win = 1 or cc.label in ('win','win_conditional')) "
        if cl else
        "select c.creative_key k, c.thumb_path, c.file_path, c.subject, c.format, c.offer_image, c.concept_id, g.sp, g.val, g.win, "
        "null clabel, null cname from creatives c left join (select creative_key, sum(spend) sp, sum(value) val, "
        "max(case when result in ('win','win_retarget') then 1 else 0 end) win from tests group by 1) g on g.creative_key = c.creative_key "
        "where coalesce(g.sp,0) > 0 and g.win = 1").fetchall()
    out = []
    for r in rows:
        sp = r["sp"] or 0
        roas = (r["val"] or 0) / sp if sp else 0
        raw = roas * min(1.0, sp / 300.0)
        th = (r["thumb_path"] or "").replace("\\", "/")
        if th.startswith("media/"):
            th = th[6:]
        subj = (r["subject"] or "").lower()
        guess = bool(subj and subj not in ("", "none", "no_product", "text", "other")) or bool(r["offer_image"]) or bool(r["format"] and "hand" in str(r["format"]).lower())
        out.append({"key": r["k"], "thumb": th or None, "name": r["cname"] or r["concept_id"] or r["k"], "roas": round(roas, 2),
                    "spend": round(sp, 2), "_raw": raw, "concept": r["concept_id"], "has_product_guess": guess})
    mx = max((x["_raw"] for x in out), default=0) or 1
    for x in out:
        x["win_score"] = round(100 * x.pop("_raw") / mx)
    out.sort(key=lambda x: -x["win_score"])
    return {"items": out[:limit], "total": len(out)}


# ── jobs ──────────────────────────────────────────────────────────────────

class JobCreate(BaseModel):
    kind: str
    source_key: str
    has_product: Optional[bool] = None
    params: Optional[dict] = None


@router.post("/jobs")
def job_create(body: JobCreate) -> dict:
    if body.kind not in ("scale", "clone"):
        raise HTTPException(422, "bad_kind")
    if body.source_key.startswith("ext:") and body.kind != "clone":
        raise HTTPException(422, "ext_requires_clone")
    if not body.source_key.strip():
        raise HTTPException(422, "source_key_required")
    jid = uuid.uuid4().hex[:12]
    now = _now()
    _write("insert into jobs(id,kind,source_key,has_product,status,step,params_json,progress_json,cost_usd,created_by,created_at,updated_at)"
           " values (?,?,?,?,?,?,?,?,?,?,?,?)",
           (jid, body.kind, body.source_key, 1 if body.has_product else 0, "draft", 1,
            _dumps(body.params or {}), _dumps({"pct": 0, "stage": "", "eta_s": None, "cost_usd": 0, "log": []}), 0, _user(), now, now))
    return _job(_get_job(jid))


@router.get("/jobs")
def jobs_list(status: Optional[str] = None, kind: Optional[str] = None, limit: int = Query(default=100, ge=1, le=500)) -> dict:
    cl, p = [], []
    if status:
        cl.append(f"status in ({','.join('?' * len(status.split(',')))})")
        p += status.split(",")
    if kind:
        cl.append("kind = ?")
        p.append(kind)
    w = (" where " + " and ".join(cl)) if cl else ""
    rows = _db().execute(f"select * from jobs{w} order by created_at desc limit ?", [*p, limit]).fetchall()
    return {"items": [_job(r) for r in rows]}


@router.get("/jobs/{jid}")
def job_get(jid: str) -> dict:
    d = _job(_get_job(jid))
    d["items"] = [_item(r) for r in _db().execute("select * from items where job_id=? order by idx", (jid,))]
    return d


class JobPatch(BaseModel):
    kind: Optional[str] = None
    source_key: Optional[str] = None
    has_product: Optional[Any] = None
    status: Optional[str] = None
    step: Optional[int] = None
    cost_usd: Optional[float] = None
    error: Optional[str] = None
    params_json: Optional[Any] = None
    analysis_json: Optional[Any] = None
    products_json: Optional[Any] = None
    progress_json: Optional[Any] = None


@router.patch("/jobs/{jid}")
def job_patch(jid: str, body: JobPatch) -> dict:
    _get_job(jid)
    data = body.model_dump(exclude_unset=True)
    if "status" in data and data["status"] not in _JOB_STATUS:
        raise HTTPException(422, "bad_status")
    if "has_product" in data:
        data["has_product"] = 1 if data["has_product"] else 0
    sets, p = [], []
    for k, v in data.items():
        if k in _J_COLS:
            sets.append(f"{k}=?")
            p.append(_dumps(v) if k in _J_JSON else v)
    if sets:
        sets.append("updated_at=?")
        p += [_now(), jid]
        _write(f"update jobs set {','.join(sets)} where id=?", p)
    return _job(_get_job(jid))


@router.post("/jobs/{jid}/queue")
def job_queue(jid: str, body: Optional[dict] = None) -> dict:
    r = _get_job(jid)
    if r["status"] in ("running",):
        raise HTTPException(409, "already_running")
    if body and isinstance(body.get("params"), dict):
        merged = {**(_loads(r["params_json"]) or {}), **body["params"]}
        _write("update jobs set params_json=? where id=?", (_dumps(merged), jid))
    _write("update jobs set status='queued', error=null, updated_at=? where id=?", (_now(), jid))
    return _job(_get_job(jid))


@router.post("/jobs/{jid}/cancel")
def job_cancel(jid: str) -> dict:
    _get_job(jid)
    _write("update jobs set status='cancelled', updated_at=? where id=?", (_now(), jid))
    return _job(_get_job(jid))


# ── items ─────────────────────────────────────────────────────────────────

class ItemIn(BaseModel):
    id: Optional[str] = None
    idx: Optional[int] = None
    product_handle: Optional[str] = None
    ref_url: Optional[str] = None
    ref_score: Optional[int] = None
    ref_status: Optional[str] = None
    status: Optional[str] = None
    image_path: Optional[str] = None
    qa_score: Optional[int] = None
    qa_json: Optional[Any] = None
    copy_json: Optional[Any] = None
    cost_usd: Optional[float] = None


@router.post("/jobs/{jid}/items")
def items_create(jid: str, items: List[ItemIn], replace: bool = True) -> dict:
    _get_job(jid)
    now = _now()
    with _wlock:
        db = _db()
        if replace:
            db.execute("delete from items where job_id=?", (jid,))
        for i, it in enumerate(items):
            st = it.status or "pending"
            if st not in _ITEM_STATUS:
                db.rollback()
                raise HTTPException(422, "bad_status")
            iid = it.id or uuid.uuid4().hex[:12]
            db.execute(
                "insert or replace into items(id,job_id,idx,product_handle,ref_url,ref_score,ref_status,status,image_path,qa_score,qa_json,"
                "copy_json,cost_usd,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (iid, jid, it.idx if it.idx is not None else i, it.product_handle, it.ref_url, it.ref_score, it.ref_status, st,
                 it.image_path, it.qa_score, _dumps(it.qa_json), _dumps(it.copy_json), it.cost_usd or 0, now))
        db.commit()
    return {"items": [_item(r) for r in _db().execute("select * from items where job_id=? order by idx", (jid,))]}


class ItemPatch(BaseModel):
    product_handle: Optional[str] = None
    ref_url: Optional[str] = None
    ref_score: Optional[int] = None
    ref_status: Optional[str] = None
    status: Optional[str] = None
    image_path: Optional[str] = None
    qa_score: Optional[int] = None
    reason: Optional[str] = None
    cost_usd: Optional[float] = None
    qa_json: Optional[Any] = None
    copy_json: Optional[Any] = None


@router.patch("/items/{iid}")
def item_patch(iid: str, body: ItemPatch) -> dict:
    _get_item(iid)
    data = body.model_dump(exclude_unset=True)
    if "status" in data and data["status"] not in _ITEM_STATUS:
        raise HTTPException(422, "bad_status")
    sets, p = [], []
    for k, v in data.items():
        if k in _I_COLS:
            sets.append(f"{k}=?")
            p.append(_dumps(v) if k in _I_JSON else v)
    if sets:
        sets.append("updated_at=?")
        p += [_now(), iid]
        _write(f"update items set {','.join(sets)} where id=?", p)
    return _item(_get_item(iid))


_PART_KINDS = {"mood1", "mood2", "mood3", "mood4", "bg", "cutout", "hand", "compose", "text"}


@router.post("/items/{iid}/part")
async def item_part(iid: str, kind: str = Form(...), label: Optional[str] = Form(None), file: UploadFile = File(...)) -> dict:
    """Ảnh trung gian của 1 creative (runner gửi): kind mood1..3 | bg | cutout | hand | compose | text. Cùng kind -> thay ảnh cũ."""
    it = _get_item(iid)
    if kind not in _PART_KINDS:
        raise HTTPException(422, "bad_kind")
    data = await file.read()
    if not data:
        raise HTTPException(422, "empty_file")
    ext = ".jpg" if data[:3] == b"\xff\xd8\xff" else ".png"
    rel = f"{_safe(it['job_id'])}/parts/{_safe(iid)}_{_safe(kind)}_{int(time.time() * 1000)}{ext}"
    f = _media_path(rel)
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(data)
    with _wlock:
        db = _db()
        row = db.execute("select parts_json from items where id=?", (iid,)).fetchone()
        parts = _loads(row["parts_json"]) if row else None
        parts = [x for x in (parts or []) if isinstance(x, dict)]
        for x in [x for x in parts if x.get("kind") == kind]:
            try:
                _media_path(x["path"]).unlink(missing_ok=True)
            except Exception:
                pass
        parts = [x for x in parts if x.get("kind") != kind] + [{"kind": kind, "path": rel, "label": label or kind, "ts": _now()}]
        db.execute("update items set parts_json=?, updated_at=? where id=?", (_dumps(parts), _now(), iid))
        db.commit()
    return _item(_get_item(iid))


@router.delete("/items/{iid}/parts")
def item_parts_clear(iid: str) -> dict:
    """Xoá ảnh trung gian cũ (runner gọi trước khi làm lại creative)."""
    it = _get_item(iid)
    for x in _loads(it["parts_json"]) or []:
        try:
            _media_path(x["path"]).unlink(missing_ok=True)
        except Exception:
            pass
    _write("update items set parts_json=null, updated_at=? where id=?", (_now(), iid))
    return _item(_get_item(iid))


@router.post("/items/{iid}/image")
async def item_image(iid: str, file: UploadFile = File(...)) -> dict:
    it = _get_item(iid)
    data = await file.read()
    if not data:
        raise HTTPException(422, "empty_file")
    # tên file mới mỗi lần (làm lại): Cloudflare cache /media 4h theo URL -> cùng tên sẽ hiện ảnh cũ
    rel = f"{_safe(it['job_id'])}/{_safe(iid)}_{int(time.time() * 1000)}.png"
    f = _media_path(rel)
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(data)
    old = it["image_path"]
    if old and old != rel:
        try:
            _media_path(old).unlink(missing_ok=True)
        except Exception:
            pass
    _write("update items set image_path=?, updated_at=? where id=?", (rel, _now(), iid))
    return _item(_get_item(iid))


class Decision(BaseModel):
    decision: str
    reason: Optional[str] = None


@router.post("/items/{iid}/decision")
def item_decision(iid: str, body: Decision) -> dict:
    _get_item(iid)
    if body.decision == "approve":
        _write("update items set status='approved', reason=null, updated_at=? where id=?", (_now(), iid))
    elif body.decision == "reject":
        if not (body.reason or "").strip():
            raise HTTPException(422, "reason_required")
        _write("update items set status='rejected', reason=?, updated_at=? where id=?", (body.reason.strip(), _now(), iid))
    else:
        raise HTTPException(422, "bad_decision")
    return _item(_get_item(iid))


@router.post("/items/{iid}/redo")
def item_redo(iid: str) -> dict:
    it = _get_item(iid)
    _write("update items set status='redo', updated_at=? where id=?", (_now(), iid))
    return _item(_get_item(iid))


@router.get("/media/{path:path}")
def media(path: str):
    f = _media_path(path)
    if not f.is_file():
        raise HTTPException(404, "not_found")
    return FileResponse(str(f), headers={"Cache-Control": "public, max-age=3600"})


# ── feed đối thủ ──────────────────────────────────────────────────────────

_FEED_COLS = ["id", "brand", "page_id", "start_date", "last_seen", "days_running", "versions", "type", "ad_kind", "season",
              "media_path", "thumb_path", "body", "title", "cta", "link", "active", "win_signal", "first_seen"]


@router.get("/feed")
def feed(brand: Optional[str] = None, type: Optional[str] = None, kind: Optional[str] = None, season: Optional[str] = None,
         active: Optional[int] = None, win: Optional[int] = None, d0: Optional[str] = None, d1: Optional[str] = None,
         page: int = Query(default=1, ge=1), per: int = Query(default=48, ge=1, le=200)) -> dict:
    cl, p = [], []
    for col, v in (("brand", brand), ("type", type), ("ad_kind", kind), ("season", season)):
        if v:
            cl.append(f"{col} = ?")
            p.append(v)
    if active is not None:
        cl.append("active = ?")
        p.append(active)
    if win:
        cl.append("win_signal = 1")
    if d0:
        cl.append("coalesce(last_seen, start_date, '9999') >= ?")
        p.append(d0)
    if d1:
        cl.append("coalesce(start_date, '0000') <= ?")
        p.append(d1)
    w = (" where " + " and ".join(cl)) if cl else ""
    db = _db()
    total = db.execute(f"select count(*) from comp_ads{w}", p).fetchone()[0]
    rows = db.execute(f"select * from comp_ads{w} order by win_signal desc, days_running desc, start_date desc limit ? offset ?",
                      [*p, per, (page - 1) * per]).fetchall()
    return {"total": total, "items": [dict(r) for r in rows]}


@router.get("/feed/item/{aid}")
def feed_item(aid: str) -> dict:
    r = _db().execute("select * from comp_ads where id=?", (aid,)).fetchone()
    if not r:
        raise HTTPException(404, "not_found")
    return dict(r)


@router.get("/feed/facets")
def feed_facets() -> dict:
    db = _db()

    def f(col: str):
        return [{"key": r["k"], "n": r["n"]} for r in db.execute(
            f"select {col} k, count(*) n from comp_ads where {col} is not null and {col} != '' group by 1 order by n desc")]
    return {"brand": f("brand"), "type": f("type"), "kind": f("ad_kind"), "season": f("season"),
            "total": db.execute("select count(*) from comp_ads").fetchone()[0],
            "last_update": db.execute("select max(updated_at) from comp_ads").fetchone()[0]}


@router.post("/feed/import")
def feed_import(ads: List[dict]) -> dict:
    now = _now()
    n = 0
    with _wlock:
        db = _db()
        for a in ads:
            if not a.get("id"):
                continue
            vals = [a.get(c) for c in _FEED_COLS]
            ph = ",".join("?" * (len(_FEED_COLS) + 1))
            sets = ",".join(f"{c}=coalesce(excluded.{c}, {c})" for c in _FEED_COLS if c not in ("id", "first_seen")) + ",updated_at=excluded.updated_at"
            if vals[_FEED_COLS.index("first_seen")] is None:
                vals[_FEED_COLS.index("first_seen")] = now
            db.execute(f"insert into comp_ads({','.join(_FEED_COLS)},updated_at) values ({ph}) "
                       f"on conflict(id) do update set {sets}", [*vals, now])
            n += 1
        db.commit()
    return {"upserted": n}


@router.post("/feed/media")
async def feed_media(path: str = Form(...), file: UploadFile = File(...)) -> dict:
    rel = "feed/" + "/".join(_safe(x) for x in path.replace("\\", "/").split("/") if x and x != "..")
    f = _media_path(rel)
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(await file.read())
    return {"path": rel}


# ── mẫu ngoài (ảnh creative tự đưa vào) ──────────────────────────────────

_MAX_IMG = 15 * 1024 * 1024
_UA = {"User-Agent": "Mozilla/5.0 (compatible; Flowboard)"}


def _check_host(url: str) -> None:
    u = urlparse(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise HTTPException(422, "bad_url")
    try:
        infos = socket.getaddrinfo(u.hostname, None)
    except OSError:
        raise HTTPException(422, "dns_fail")
    for i in infos:
        ip = ipaddress.ip_address(i[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
            raise HTTPException(422, "private_host")


def _fetch(url: str, _depth: int = 0) -> tuple[bytes, str]:
    """Tải 1 URL (≤15MB, timeout 30s, chặn host nội bộ). Trả (bytes, content-type)."""
    import httpx
    _check_host(url)
    try:
        with httpx.stream("GET", url, timeout=30, follow_redirects=False, headers=_UA) as r:
            if r.status_code in (301, 302, 303, 307, 308) and r.headers.get("location") and _depth < 4:
                nxt = urljoin(url, r.headers["location"])
            else:
                nxt = None
                if r.status_code >= 400:
                    raise HTTPException(422, f"fetch_status_{r.status_code}")
                buf = bytearray()
                for ch in r.iter_bytes():
                    buf += ch
                    if len(buf) > _MAX_IMG + 400_000:
                        raise HTTPException(413, "too_large")
                return bytes(buf), (r.headers.get("content-type") or "").split(";")[0].strip().lower()
    except httpx.HTTPError as e:
        raise HTTPException(422, f"fetch_failed: {e.__class__.__name__}")
    return _fetch(nxt, _depth + 1)


_OG1 = re.compile(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)', re.I)
_OG2 = re.compile(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image', re.I)


def _get_image_bytes(url: str) -> bytes:
    data, ct = _fetch(url)
    if ct.startswith("text/html"):
        html = data.decode("utf-8", "ignore")
        m = _OG1.search(html) or _OG2.search(html)
        if not m:
            raise HTTPException(422, "no_image_in_page")
        data, ct = _fetch(urljoin(url, m.group(1)))
    if not ct.startswith("image/"):
        raise HTTPException(422, "not_image")
    return data


@router.post("/sources")
async def source_create(request: Request) -> dict:
    ctype = (request.headers.get("content-type") or "").lower()
    src_url = None
    if ctype.startswith("multipart/"):
        form = await request.form()
        up = form.get("file")
        if up is None or not hasattr(up, "read"):
            raise HTTPException(422, "file_required")
        raw = await up.read()
    else:
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(422, "bad_body")
        src_url = str((body or {}).get("url") or "").strip()
        if not src_url:
            raise HTTPException(422, "url_required")
        raw = _get_image_bytes(src_url)
    if not raw:
        raise HTTPException(422, "empty")
    if len(raw) > _MAX_IMG:
        raise HTTPException(413, "too_large")
    from PIL import Image
    try:
        im = Image.open(io.BytesIO(raw))
        im.load()
    except Exception:
        raise HTTPException(422, "not_image")
    sha = hashlib.sha1(raw).hexdigest()[:16]
    alpha = im.mode in ("RGBA", "LA") or "transparency" in im.info
    ext = "png" if alpha else "jpg"
    im = im.convert("RGBA" if alpha else "RGB")
    d = MEDIA / "ext"
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{sha}.orig").write_bytes(raw)
    if alpha:
        im.save(d / f"{sha}.png", "PNG")
    else:
        im.save(d / f"{sha}.jpg", "JPEG", quality=92)
    return {"path": f"ext/{sha}.{ext}", "sha": sha, "width": im.width, "height": im.height, "src_url": src_url}


# ── brand DNA ─────────────────────────────────────────────────────────────

def _brand_dir():
    return AS_DIR / "brand"


@router.get("/brand")
def brand_get() -> Any:
    f = _brand_dir() / "brand-dna.json"
    if not f.is_file():
        return {}
    try:
        return json.loads(f.read_text(encoding="utf-8"))
    except Exception:
        return {}


@router.put("/brand")
def brand_put(body: dict) -> dict:
    d = _brand_dir()
    d.mkdir(parents=True, exist_ok=True)
    (d / "brand-dna.json").write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
    return {"ok": True}


@router.post("/brand/file")
async def brand_file(path: str = Form(...), file: UploadFile = File(...)) -> dict:
    root = _brand_dir().resolve()
    f = (root / path.replace("\\", "/")).resolve()
    try:
        f.relative_to(root)
    except ValueError:
        raise HTTPException(400, "bad_path")
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(await file.read())
    return {"path": path}


@router.get("/brand/page")
def brand_page():
    f = _brand_dir() / "brand-guideline.html"
    if not f.is_file():
        raise HTTPException(404, "not_found")
    return FileResponse(str(f), media_type="text/html")
