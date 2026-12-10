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

import asyncio
import base64
import hashlib
import io
import ipaddress
import socket
from urllib.parse import urljoin, urlparse

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

from flowboard.config import STORAGE_DIR
from flowboard.services import r2_store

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
_I_JSON = ("qa_json", "copy_json", "parts_json", "twin_json")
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
        try:  # 09/12: bản tự chỉnh NB3 (SVG nhiều lớp) chạy song song bản GPT
            c.execute("alter table items add column twin_json text")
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
    d["twin"] = _twin_view(d.get("twin_json"))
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


def _media_path(rel: str, fetch: bool = True):
    root = MEDIA.resolve()
    f = (root / rel.replace("\\", "/")).resolve()
    try:
        f.relative_to(root)
    except ValueError:
        raise HTTPException(400, "bad_path")
    if fetch and not f.is_file():
        r2_store.ensure_local(f)  # bản local đã dọn lên R2 → tải lại về cache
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
                _media_path(x["path"], fetch=False).unlink(missing_ok=True)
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
            _media_path(x["path"], fetch=False).unlink(missing_ok=True)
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
            _media_path(old, fetch=False).unlink(missing_ok=True)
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
    f = _media_path(path, fetch=False)
    if not f.is_file():
        rd = r2_store.redirect(f, 3600)
        if rd is not None:
            return rd
        raise HTTPException(404, "not_found")
    r2_store.note_use(f)
    return FileResponse(str(f), headers={"Cache-Control": "public, max-age=3600"})


# ── bản tự chỉnh NB3 (twin, 09/12) ────────────────────────────────────────
# Mỗi creative có 2 bản: image_path = Bản đẹp (GPT, runner + hàng đợi Codex) và twin = Bản tự chỉnh
# (Nano Banana 3 dựng SVG nhiều lớp từ ảnh nguồn, ảnh SP thay bằng ảnh tay đeo thật của item.ref_url).
# Hai luồng độc lập: bản này lỗi/hết lượt vẫn trả bản kia, lý do ghi ở twin.error.

_twin_tasks: dict = {}
_TWIN_BAN = re.compile(r"\d+\s*%|\$\s*\d|\bfree shipping\b|\bgiveaway\b|\bcode\b", re.I)


def _twin_set(item_id: str, **kw) -> None:
    with _wlock:
        db = _db()
        row = db.execute("select twin_json from items where id=?", (item_id,)).fetchone()
        cur = _loads(row["twin_json"]) if row else None
        cur = cur if isinstance(cur, dict) else {}
        cur.update(kw)
        cur["ts"] = _now()
        db.execute("update items set twin_json=? where id=?", (_dumps(cur), item_id))
        db.commit()


def _twin_view(t: Any) -> Optional[dict]:
    if not isinstance(t, dict):
        return None
    t = dict(t)
    if t.get("source") == "opus":   # 10/12: runner máy chính ghép lớp — quá 45 phút không cập nhật = runner chết giữa chừng
        if t.get("status") in ("queued", "running"):
            try:
                age = time.time() - time.mktime(time.strptime(str(t.get("ts"))[:19], "%Y-%m-%dT%H:%M:%S"))
            except ValueError:
                age = 0
            if age > 45 * 60:
                t.update(status="failed", error="Runner máy chính không phản hồi >45 phút — bấm Tạo lại bản tự chỉnh")
        t.pop("spec", None)
        return t
    if t.get("status") in ("queued", "running"):
        lj = t.get("layer_job_id")
        try:
            from flowboard.services import image_layers as IL  # noqa: PLC0415
            alive = (lj in IL._tasks) or (t.get("iid") in _twin_tasks)
            job = IL.load_job(lj) if lj else None
        except Exception:  # noqa: BLE001
            alive, job = False, None
        if job and job.get("status") in ("queued", "running"):
            t["step"] = job.get("step")
        if not alive:
            t.update(status="failed", error="Server khởi động lại giữa chừng — bấm Tạo lại bản tự chỉnh")
    return t


def _twin_prompt(lines: list) -> str:
    keep: list = []
    for x in lines:
        x = re.sub(r"\s+", " ", str(x or "")).strip().strip('"')
        if x and not _TWIN_BAN.search(x) and x.lower() not in [k.lower() for k in keep]:
            keep.append(x[:80])
    txt = "; ".join(f'"{x}"' for x in keep[:6])
    return (
        "Recreate this advertisement as a clean layered SVG for the nail brand Handora Nails. "
        "Keep the layout, composition and decorative elements as separate layers (background, cards and each product photo on its own layer). "
        + (f"Replace ALL text with exactly these lines, each as its own editable text element: {txt}. " if txt else
           "Keep the text as editable text but remove every brand name, price, percentage, date and handle. ")
        + 'Replace every competitor logo or brand name with the text "Handora Nails". '
        "Keep the main hand / nails product photo as ONE separate image layer (it will be swapped for the real product photo); "
        "no text, badge or sticker on top of the nails. Do not add prices, percentages, dates, discount codes, "
        "or any other words. Spell every word exactly."
    )


def _attrs(tag: str) -> dict:
    return dict(re.findall(r'([\w:-]+)="([^"]*)"', tag))


def _num(v: Any, dflt: float = 0.0) -> float:
    try:
        return float(re.sub(r"[^0-9.\-]", "", str(v)) or dflt)
    except ValueError:
        return dflt


def _swap_hand(ljid: str, hand: bytes) -> str:
    """Thay lớp ảnh SP (lớp ảnh lớn nhất không phải nền) bằng ảnh tay đeo thật. Trả '' nếu ok, lý do nếu không."""
    import cv2  # noqa: PLC0415
    import numpy as np  # noqa: PLC0415
    from flowboard.services import image_layers as IL  # noqa: PLC0415

    d = IL.job_dir(ljid)
    svg = (d / "design.svg").read_text(encoding="utf-8")
    hm = cv2.imdecode(np.frombuffer(hand, np.uint8), cv2.IMREAD_COLOR)
    if hm is None:
        return "không đọc được ảnh tay SP"
    cv2.imwrite(str(d / "hand_real.jpg"), hm, [cv2.IMWRITE_JPEG_QUALITY, 92])
    root = _attrs(re.search(r"<svg\b[^>]*>", svg).group(0))
    vb = [_num(x) for x in (root.get("viewBox") or "").replace(",", " ").split()]
    cw, ch = (vb[2], vb[3]) if len(vb) == 4 else (_num(root.get("width"), 1), _num(root.get("height"), 1))
    cands: list = []
    for m in re.finditer(r"<image\b[^>]*>", svg):
        a = _attrs(m.group(0))
        href = a.get("href") or a.get("xlink:href") or ""
        if not re.match(r"^[A-Za-z0-9._-]+$", href) or IL._BG_NAME.search(href) or not (d / href).exists():
            continue
        im = cv2.imdecode(np.frombuffer((d / href).read_bytes(), np.uint8), cv2.IMREAD_UNCHANGED)
        if im is None:
            continue
        ih, iw = im.shape[:2]
        ex, ey, ew, eh = _num(a.get("x")), _num(a.get("y")), _num(a.get("width"), iw), _num(a.get("height"), ih)
        if im.ndim == 3 and im.shape[2] == 4:
            ys, xs = np.where(im[:, :, 3] > 40)
            if len(xs) < 50:
                continue
            bx0, by0, bx1, by1 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
            if (bx1 - bx0) * (by1 - by0) >= 0.97 * iw * ih:   # alpha phủ kín = ảnh nền đặc
                if ew * eh >= 0.92 * cw * ch:
                    continue
        else:
            if ew * eh >= 0.92 * cw * ch:   # ảnh đặc full khung = nền
                continue
            bx0, by0, bx1, by1 = 0, 0, iw, ih
        s = max(ew / iw, eh / ih) if "slice" in (a.get("preserveAspectRatio") or "") else min(ew / iw, eh / ih)
        ox, oy = ex + (ew - iw * s) / 2, ey + (eh - ih * s) / 2
        rect = (ox + bx0 * s, oy + by0 * s, (bx1 - bx0) * s, (by1 - by0) * s)
        area = rect[2] * rect[3]
        if area < 0.04 * cw * ch:
            continue
        cands.append((area, m.start(), m.end(), rect))
    if not cands:
        return "bản NB3 không có lớp ảnh SP riêng — mở Chỉnh sửa > Tải lên để thêm ảnh tay"
    # mọi lớp ảnh SP (móng/khay/tay của mẫu gốc, tối đa 3 lớp lớn nhất) -> ảnh tay đeo thật; không để sót SP đối thủ
    out = svg
    for _a, s0, s1, (x, y, w, h) in sorted(sorted(cands, key=lambda c: -c[0])[:3], key=lambda c: -c[1]):
        tag = (f'<image href="hand_real.jpg" x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" '
               f'preserveAspectRatio="xMidYMid slice" data-name="Ảnh tay SP thật"/>')
        out = out[:s0] + tag + out[s1:]
    (d / "design.nb3.svg").write_text(svg, encoding="utf-8")
    (d / "design.svg").write_text(out, encoding="utf-8")
    return ""


def _swap_roles(ljid: str, regions: list, flat: Optional[bytes], hand: Optional[bytes]) -> str:
    """09/12 (Owner nhắc nhiều lần, Ersa -> Pearl Koi): thay lớp ảnh SP THEO NHÃN VÙNG của bước phân tích, không thay
    mọi lớp bằng cùng 1 ảnh tay. product_flatlay_white -> ảnh SP nền trắng; product_hand -> tay đã tách nền Canva (PNG RGBA).
    Trả '' nếu ok, ghi chú nếu phải chèn thêm lớp."""
    import cv2  # noqa: PLC0415
    import numpy as np  # noqa: PLC0415
    from flowboard.services import image_layers as IL  # noqa: PLC0415

    d = IL.job_dir(ljid)
    svg = (d / "design.svg").read_text(encoding="utf-8")
    root = _attrs(re.search(r"<svg\b[^>]*>", svg).group(0))
    vb = [_num(x) for x in (root.get("viewBox") or "").replace(",", " ").split()]
    cw, ch = (vb[2], vb[3]) if len(vb) == 4 else (_num(root.get("width"), 1), _num(root.get("height"), 1))
    assets = {}
    if flat:
        (d / "prod_flat.png").write_bytes(flat)
        assets["product_flatlay_white"] = ("prod_flat.png", "xMidYMid slice", "Ảnh SP nền trắng")
    full_hand = False
    if hand:
        hm = cv2.imdecode(np.frombuffer(hand, np.uint8), cv2.IMREAD_UNCHANGED)
        full_hand = hm is not None and hm.shape[1] >= 800 and abs(hm.shape[1] / hm.shape[0] - cw / ch) < 0.02
        (d / "prod_hand.png").write_bytes(hand)
        assets["product_hand"] = ("prod_hand.png", "xMidYMid meet", "Ảnh tay SP thật (tách nền Canva)")
    regs = []
    for r in regions or []:
        try:
            if r.get("role") in assets:
                x0, y0, x1, y1 = [float(v) for v in r["bbox"]]
                regs.append((r["role"], (x0 * cw, y0 * ch, x1 * cw, y1 * ch)))
        except (KeyError, TypeError, ValueError):
            continue
    if not regs:
        return "không có vùng SP gắn nhãn để thay"
    layers: list = []
    for m in re.finditer(r"<image\b[^>]*>", svg):
        a = _attrs(m.group(0))
        href = a.get("href") or a.get("xlink:href") or ""
        if not re.match(r"^[A-Za-z0-9._-]+$", href) or IL._BG_NAME.search(href) or not (d / href).exists():
            continue
        im = cv2.imdecode(np.frombuffer((d / href).read_bytes(), np.uint8), cv2.IMREAD_UNCHANGED)
        if im is None:
            continue
        ex, ey = _num(a.get("x")), _num(a.get("y"))
        ew, eh = _num(a.get("width"), im.shape[1]), _num(a.get("height"), im.shape[0])
        if ew * eh >= 0.92 * cw * ch:
            continue
        layers.append((m.start(), m.end(), (ex, ey, ex + ew, ey + eh)))

    def iou(a, b):
        ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
        iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
        inter = ix * iy
        u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
        return inter / u if u > 0 else 0.0

    end = svg.rfind("</svg>")
    subs: list = []
    missing: list = []
    used: set = set()
    for role, rb in regs:
        best = max(((iou(rb, L[2]), i) for i, L in enumerate(layers) if i not in used), default=(0.0, -1))
        href, par, name = assets[role]
        box = rb
        if role == "product_hand" and full_hand:   # runner gửi lớp tay full khung (đã tràn mép đúng như bản ghép)
            box, par = (0.0, 0.0, cw, ch), "none"
        tag = (f'<image href="{href}" x="{box[0]:.1f}" y="{box[1]:.1f}" width="{box[2] - box[0]:.1f}" '
               f'height="{box[3] - box[1]:.1f}" preserveAspectRatio="{par}" data-name="{name}"/>')
        if best[0] >= 0.2:
            used.add(best[1])
            s0, s1, _ = layers[best[1]]
            subs.append((s0, s1, tag))
        else:   # NB3 không tách lớp đúng vùng -> chèn lớp SP trên cùng đúng bbox vùng
            missing.append(role)
            subs.append((end, end, tag))
    out = svg
    for s0, s1, tag in sorted(subs, key=lambda t: -t[0]):
        out = out[:s0] + tag + out[s1:]
    (d / "design.nb3.svg").write_text(svg, encoding="utf-8")
    (d / "design.svg").write_text(out, encoding="utf-8")
    return ("chèn thêm lớp SP cho vùng: " + ", ".join(missing)) if missing else ""


async def _twin_run(iid: str, ljid: str, ref_url: Optional[str], roles: Optional[dict] = None) -> None:
    from flowboard.services import image_layers as IL  # noqa: PLC0415
    try:
        t = IL._tasks.get(ljid)
        if t is not None:
            try:
                await t
            except Exception:  # noqa: BLE001
                pass
        job = IL.load_job(ljid) or {}
        if job.get("status") != "done":
            err = job.get("error") or job.get("step") or "NB3 không trả kết quả"
            if re.search(r"quota|limit|RESOURCE_EXHAUSTED|429", str(err), re.I):
                err = f"Nano Banana 3 hết lượt: {err}"
            _twin_set(iid, status="failed", error=str(err)[:300])
            return
        note = "không có ảnh tay SP (item thiếu ref_url)"
        if roles and roles.get("regions"):   # 09/12: thay theo nhãn vùng (nền trắng / tay tách nền), không gộp hết thành ảnh tay
            def _rd(k: str) -> Optional[bytes]:
                return _media_path(roles[k]).read_bytes() if roles.get(k) and _media_path(roles[k]).is_file() else None
            try:
                note = _swap_roles(ljid, roles["regions"], _rd("flat_path"), _rd("hand_path"))
            except Exception as exc:  # noqa: BLE001
                note = f"thay lớp SP theo vùng lỗi: {exc}"[:200]
            _twin_set(iid, status="done", error=None, hand_swapped=not note or note.startswith("chèn"), note=note or None,
                      svg=f"/api/layer-jobs/{ljid}/files/design.svg")
            return
        if ref_url:
            try:
                note = _swap_hand(ljid, await IL.fetch_public(ref_url))
            except Exception as exc:  # noqa: BLE001
                note = f"thay ảnh tay lỗi: {exc}"[:200]
        _twin_set(iid, status="done", error=None, hand_swapped=not note, note=note or None,
                  svg=f"/api/layer-jobs/{ljid}/files/design.svg")
    except Exception as exc:  # noqa: BLE001
        _twin_set(iid, status="failed", error=f"Lỗi bản tự chỉnh: {exc}"[:300])
    finally:
        _twin_tasks.pop(iid, None)


@router.post("/items/{iid}/twin")
async def item_twin(iid: str, source: str = Form("source"), texts: Optional[str] = Form(None),
                    aspect: str = Form("4:5"), file: Optional[UploadFile] = File(None),
                    regions: Optional[str] = Form(None), flat: Optional[UploadFile] = File(None),
                    hand: Optional[UploadFile] = File(None)) -> dict:
    """Tạo Bản tự chỉnh (NB3 SVG nhiều lớp) cho 1 creative.
    Ảnh ad nguồn: runner gửi kèm file; bấm Tạo lại thì dùng lại ảnh đã lưu.
    ('Tách lớp để chỉnh' trên Bản đẹp GPT chạy thẳng trình sửa, không qua đây.)"""
    from flowboard.services import image_layers as IL  # noqa: PLC0415
    it = _item(_get_item(iid))
    if iid in _twin_tasks:
        raise HTTPException(409, "twin_running")
    prev = it.get("twin") or {}
    if file is None and _TWIN_MODE == "opus":   # 10/12: bấm Tạo lại -> xếp hàng cho runner máy chính (Opus ghép lớp)
        if prev.get("source") == "opus" and prev.get("status") in ("queued", "running") and \
                (_twin_view(prev) or {}).get("status") != "failed":
            raise HTTPException(409, "twin_running")
        _twin_set(iid, iid=iid, status="queued", source="opus", error=None, note=None,
                  step="Chờ runner máy chính (Opus ghép lớp)…", started=_now())
        return _item(_get_item(iid))
    src_rel = prev.get("src_path")
    raw = await file.read() if file is not None else b""
    if raw:
        src_rel = f"{_safe(it['job_id'])}/twin/{_safe(iid)}_src.png"
        f = _media_path(src_rel)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(raw)
    elif src_rel and _media_path(src_rel).is_file():
        raw = _media_path(src_rel).read_bytes()
    elif it.get("image_path") and _media_path(it["image_path"]).is_file():   # job cũ chưa lưu ảnh nguồn -> tách lớp ảnh GPT
        raw, source = _media_path(it["image_path"]).read_bytes(), "gpt"
    if not raw:
        raise HTTPException(422, "Thiếu ảnh nguồn")
    # 09/12: runner gửi nhãn vùng + ảnh SP nền trắng + tay tách nền Canva -> thay đúng tài sản theo vùng
    roles = {k: prev.get(k) for k in ("regions", "flat_path", "hand_path") if prev.get(k)}
    if regions:
        try:
            rg = json.loads(regions)
            roles["regions"] = [r for r in rg if isinstance(r, dict) and r.get("role") and r.get("bbox")][:24]
        except ValueError:
            pass
    for key, up in (("flat_path", flat), ("hand_path", hand)):
        b = await up.read() if up is not None else b""
        if b:
            rel = f"{_safe(it['job_id'])}/twin/{_safe(iid)}_{key.split('_')[0]}.png"
            _media_path(rel).parent.mkdir(parents=True, exist_ok=True)
            _media_path(rel).write_bytes(b)
            roles[key] = rel
    lines: list = []
    if texts:
        try:
            tj = json.loads(texts)
            arr = tj.get("slots") if isinstance(tj, dict) else tj
            lines = [s.get("text") if isinstance(s, dict) else s for s in arr or []]
        except ValueError:
            lines = [x for x in texts.split("\n") if x.strip()]
    if not lines:
        lines = prev.get("texts") or []
    lines = [str(x) for x in lines if x][:6]
    prompt = _twin_prompt(lines) if source != "gpt" else (
        IL.DEFAULT_SVG_PROMPT + " Keep the hand / nails product photo as ONE separate image layer; spell every text exactly as in the image.")
    if aspect not in IL.ASPECTS:
        aspect = "4:5"
    try:
        job = IL.start_job("svg", board_id=None, media_id=None, upload_b64=base64.b64encode(raw).decode(),
                           aspect=aspect, prompt=prompt, user_id=None, title=f"Ads {it['job_id']} · {iid} · tự chỉnh")
    except Exception as exc:  # noqa: BLE001
        _twin_set(iid, status="failed", error=f"Không tạo được job NB3: {exc}"[:300], source=source)
        return _item(_get_item(iid))
    _twin_set(iid, iid=iid, status="running", error=None, note=None, layer_job_id=job["id"], source=source,
              src_path=src_rel, texts=lines, hand_swapped=None, started=_now(), **roles)
    _twin_tasks[iid] = asyncio.create_task(_twin_run(iid, job["id"], it.get("ref_url"), roles or None))
    return _item(_get_item(iid))


# ── bản tự chỉnh kiểu Canva: Opus ghép lớp (10/12) ──────────────────────────
# Runner máy chính: Opus bóc lớp ảnh ref -> tạo lại TỪNG ảnh thành phần (Nano Banana / GPT Codex / ảnh tay thật,
# tách nền Canva) -> chữ là <text> thật -> ghép SVG nhiều lớp + PNG 1080x1350 -> gửi lên đây thành 1 layer job
# (trình sửa layer-editor mở được, mỗi lớp 1 <g> top-level). Tắt: FLOWBOARD_TWIN_MODE=nb3 (bấm Tạo lại chạy NB3 cũ).
import os as _os  # noqa: E402

_TWIN_MODE = _os.environ.get("FLOWBOARD_TWIN_MODE", "opus")
_ASSET_OK = re.compile(r"^[A-Za-z0-9._-]{1,120}$")


class TwinStatusBody(BaseModel):
    status: str
    step: Optional[str] = None
    error: Optional[str] = None


@router.post("/items/{iid}/twin-status")
def item_twin_status(iid: str, body: TwinStatusBody) -> dict:
    _get_item(iid)
    if body.status not in ("queued", "running", "failed"):
        raise HTTPException(400, "status sai")
    kw: dict = {"status": body.status, "source": "opus", "iid": iid}
    if body.step:
        kw["step"] = body.step[:200]
    if body.status == "failed":
        kw["error"] = (body.error or "Lỗi bản tự chỉnh")[:300]
    elif body.status == "running":
        kw["error"] = None
    _twin_set(iid, **kw)
    return {"ok": True}


@router.get("/twin-queue")
def twin_queue() -> dict:
    """Item đang chờ runner dựng bản tự chỉnh (bấm Tạo lại trên UI)."""
    db = _db()
    rows = db.execute("select id, job_id, twin_json from items where twin_json like '%\"queued\"%'").fetchall()
    out = []
    for r in rows:
        t = _loads(r["twin_json"])
        if isinstance(t, dict) and t.get("status") == "queued" and t.get("source") == "opus":
            out.append({"id": r["id"], "job_id": r["job_id"]})
    return {"items": out}


@router.post("/items/{iid}/twin-layers")
async def item_twin_layers(iid: str, request: Request) -> dict:
    """Nhận bản ghép lớp từ runner: design (SVG), png (1080x1350), asset_* (ảnh từng lớp), spec (JSON), note."""
    from flowboard.services import image_layers as IL  # noqa: PLC0415
    it = _item(_get_item(iid))
    form = await request.form()
    svg_up, png_up = form.get("design"), form.get("png")
    if svg_up is None or png_up is None or not hasattr(svg_up, "read"):
        raise HTTPException(422, "cần design + png")
    svg = (await svg_up.read()).decode("utf-8", "replace")
    png = await png_up.read()
    if "<svg" not in svg[:600] or png[:4] != b"\x89PNG":
        raise HTTPException(422, "design/png sai định dạng")
    blobs: dict = {}
    for k, v in form.multi_items():
        if not k.startswith("asset_") or not hasattr(v, "read"):
            continue
        name = _os.path.basename(str(v.filename or ""))
        if not _ASSET_OK.match(name) or name.startswith(".") or name in ("job.json", "design.svg", "opus.png", "spec.json"):
            continue
        blobs[name] = await v.read()
    # chặn SVG tham chiếu file ngoài thư mục job / URL lạ (chỉ cho tên file asset + data:)
    for href in re.findall(r'href="([^"]+)"', svg):
        if not (href.startswith("#") or href.startswith("data:") or href in blobs):
            raise HTTPException(422, f"SVG tham chiếu file lạ: {href[:60]}")
    ljid = uuid.uuid4().hex[:12]
    d = IL.job_dir(ljid)
    d.mkdir(parents=True, exist_ok=True)
    assets = []
    for name, raw in blobs.items():
        (d / name).write_bytes(raw)
        assets.append({"name": name, "mime": "image/png" if name.endswith(".png") else "image/jpeg", "note": ""})
    (d / "design.svg").write_text(svg, encoding="utf-8")
    (d / "opus.png").write_bytes(png)
    spec: Any = None
    try:
        spec = json.loads(str(form.get("spec") or "null"))
    except ValueError:
        spec = None
    if spec is not None:
        (d / "spec.json").write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
    now = time.time()
    IL._save({"id": ljid, "kind": "svg", "status": "done", "step": "Opus ghép lớp (Canva-style)", "board_id": None,
              "media_id": None, "aspect": "4:5", "title": f"Ads {it['job_id']} · {iid} · ghép lớp"[:120], "prompt": None,
              "user_id": None, "created_at": now, "finished_at": now, "assets": assets,
              "texts": re.findall(r"<text[^>]*>([^<]*)", svg)[:60], "source": "opus"})
    n_layers = len(re.findall(r"data-name=", svg))
    _twin_set(iid, iid=iid, status="done", error=None, source="opus", layer_job_id=ljid, step=None,
              svg=f"/api/layer-jobs/{ljid}/files/design.svg", png=f"/api/layer-jobs/{ljid}/files/opus.png",
              note=(str(form.get("note") or "")[:600] or None), hand_swapped=True, n_layers=n_layers,
              qa_score=(spec or {}).get("qa", {}).get("score") if isinstance(spec, dict) else None)
    return _item(_get_item(iid))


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
