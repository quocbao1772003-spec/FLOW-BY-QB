"""Kho media trên Cloudflare R2 (09/12/2026).

Thiết kế "lưu trữ 2 tầng", không đổi đường dẫn trong DB:
- Khoá R2 = đường dẫn tương đối dưới STORAGE_DIR (vd `media/<id>.png`,
  `ads_scale/media/ext/abc.jpg`), nên mọi đường dẫn/ID đã lưu vẫn đúng.
- File mới vẫn ghi local như cũ; luồng nền (`sync_loop`) đẩy file trong các thư
  mục OFFLOAD_DIRS lên R2 rồi ghi vào chỉ mục `r2_index.sqlite`.
- Ổ server chỉ giữ cache: khi tổng file đã lên R2 vượt R2_CACHE_GB thì xoá bản
  local ít dùng nhất (LRU theo lần phục vụ gần nhất do `note_use` ghi lại + mtime;
  file mới < R2_CACHE_MIN_AGE_H giờ không xoá).
- Đọc: route trả ảnh → còn local thì trả file, không còn thì 302 sang
  https://media.flowytb.app/<khoá>. Code xử lý ảnh cần bytes → `ensure_local`
  tải lại từ R2 về cache.

Cấu hình (.env, không commit): R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY,
R2_BUCKET (mặc định flowboard-media), R2_PUBLIC_BASE (mặc định https://media.flowytb.app),
R2_CACHE_GB (mặc định 3), R2_SYNC_SECONDS (mặc định 60), R2_UPLOAD_THREADS (mặc định 6),
R2_DISABLE=1 để tắt.
Thiếu khoá → enabled()=False và mọi hàm trả về hành vi cũ (chỉ local).
"""
from __future__ import annotations

import logging
import os
import sqlite3
import threading
import time
from pathlib import Path
from typing import Iterable, Optional

from flowboard.config import STORAGE_DIR

logger = logging.getLogger(__name__)

# Thư mục (tương đối STORAGE_DIR) được đẩy lên R2 + được phép xoá bản local.
# design_library/thumbs KHÔNG nằm ở đây: 160k file ~10KB (1,7GB) — đẩy lên R2 sẽ
# tốn vài giờ và 160k object chỉ để lấy 1,7GB; để nguyên trên ổ cho rẻ.
OFFLOAD_DIRS = (
    "media",
    "ads_scale/media",
    "ads_library/media",
    "ads_library/thumbs",
    "music",
)
_SKIP_SUFFIX = (".tmp", ".part", ".sqlite", ".sqlite-wal", ".sqlite-shm", ".db", ".db-wal", ".db-shm", ".lock")
_MIN_FILE_AGE_S = 30  # file vừa ghi < 30s có thể còn đang ghi dở

_INDEX_PATH = STORAGE_DIR / "r2_index.sqlite"
_db_lock = threading.Lock()
_client_lock = threading.Lock()
_client = None
_neg: dict[str, float] = {}  # khoá đã hỏi R2 mà không có → thời điểm, tránh HEAD lặp


def _env(name: str, default: str = "") -> str:
    return (os.getenv(name) or default).strip()


def enabled() -> bool:
    return (
        _env("R2_DISABLE") not in ("1", "true", "yes")
        and bool(_env("R2_ENDPOINT") and _env("R2_ACCESS_KEY_ID") and _env("R2_SECRET_ACCESS_KEY"))
    )


def bucket() -> str:
    return _env("R2_BUCKET", "flowboard-media")


def public_base() -> str:
    return _env("R2_PUBLIC_BASE", "https://media.flowytb.app").rstrip("/")


def cache_bytes() -> int:
    try:
        return int(float(_env("R2_CACHE_GB", "3")) * (1 << 30))
    except ValueError:
        return 3 << 30


def _min_age_s() -> float:
    try:
        return float(_env("R2_CACHE_MIN_AGE_H", "24")) * 3600
    except ValueError:
        return 86400.0


def client():
    global _client
    with _client_lock:
        if _client is None:
            import boto3  # type: ignore
            from botocore.config import Config  # type: ignore

            _client = boto3.client(
                "s3",
                endpoint_url=_env("R2_ENDPOINT"),
                aws_access_key_id=_env("R2_ACCESS_KEY_ID"),
                aws_secret_access_key=_env("R2_SECRET_ACCESS_KEY"),
                region_name="auto",
                config=Config(
                    retries={"max_attempts": 4, "mode": "standard"},
                    connect_timeout=10,
                    read_timeout=120,
                    max_pool_connections=32,
                ),
            )
        return _client


# ── chỉ mục local ─────────────────────────────────────────────────────────

def _conn() -> sqlite3.Connection:
    c = sqlite3.connect(str(_INDEX_PATH), timeout=30)
    c.execute("pragma journal_mode=wal")
    c.execute(
        "create table if not exists objects ("
        " key text primary key, size integer not null, mtime real not null,"
        " uploaded_at real not null, atime real not null default 0)"
    )
    return c


def _q(sql: str, args: tuple = ()) -> list:
    with _db_lock:
        c = _conn()
        try:
            rows = c.execute(sql, args).fetchall()
            c.commit()
            return rows
        finally:
            c.close()


def _many(sql: str, rows: Iterable[tuple]) -> None:
    with _db_lock:
        c = _conn()
        try:
            c.executemany(sql, list(rows))
            c.commit()
        finally:
            c.close()


def key_for(path: Path | str) -> Optional[str]:
    """Khoá R2 của 1 file dưới STORAGE_DIR, None nếu nằm ngoài/không thuộc OFFLOAD_DIRS."""
    try:
        rel = Path(path).resolve().relative_to(STORAGE_DIR.resolve()).as_posix()
    except (ValueError, OSError):
        return None
    if ".." in rel.split("/") or not any(rel == d or rel.startswith(d + "/") for d in OFFLOAD_DIRS):
        return None
    return rel


def path_for(key: str) -> Path:
    return STORAGE_DIR / key


def public_url(key: str) -> str:
    from urllib.parse import quote

    return f"{public_base()}/{quote(key)}"


def indexed(key: str) -> Optional[tuple[int, float]]:
    rows = _q("select size, mtime from objects where key=?", (key,))
    return (rows[0][0], rows[0][1]) if rows else None


def find_key(prefix: str) -> Optional[str]:
    """Khoá đầu tiên bắt đầu bằng prefix (vd 'media/<id>.' khi không biết đuôi file)."""
    esc = prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    rows = _q("select key from objects where key like ? escape '\\' order by key limit 1", (esc + "%",))
    return rows[0][0] if rows else None


def _touch(key: str) -> None:
    try:
        _q("update objects set atime=? where key=?", (time.time(), key))
    except Exception:  # noqa: BLE001
        pass


_use_seen: dict[str, float] = {}


def note_use(path: Path | str) -> None:
    """Ghi nhận route vừa phục vụ file này để LRU biết nó còn dùng (tối đa 1 lần/giờ/khoá).

    Không dùng st_atime của ổ: `upload_file` đọc file nên tự đẩy atime lên "vừa xong"
    → mọi file vừa đẩy lên R2 sẽ không bao giờ bị dọn.
    """
    if not enabled():
        return
    try:
        key = key_for(path)
        if not key:
            return
        now = time.time()
        if now - _use_seen.get(key, 0.0) < 3600:
            return
        if len(_use_seen) > 50000:
            _use_seen.clear()
        _use_seen[key] = now
        _touch(key)
    except Exception:  # noqa: BLE001
        pass


def _remote_has(key: str) -> bool:
    """Có trên R2 không: chỉ mục trước, rồi HEAD (cache âm 5 phút)."""
    if indexed(key):
        return True
    if not enabled():
        return False
    if time.time() - _neg.get(key, 0) < 300:
        return False
    try:
        h = client().head_object(Bucket=bucket(), Key=key)
    except Exception:  # noqa: BLE001
        _neg[key] = time.time()
        return False
    now = time.time()
    _q(
        "insert or replace into objects(key,size,mtime,uploaded_at,atime) values(?,?,?,?,?)",
        (key, int(h.get("ContentLength") or 0), 0.0, now, now),
    )
    return True


# ── API cho route / xử lý ảnh ─────────────────────────────────────────────

def ensure_local(path: Path | str) -> bool:
    """Bảo đảm file có trên ổ (tải từ R2 về cache nếu đã bị xoá local). True nếu có."""
    p = Path(path)
    key = key_for(p)
    if p.is_file():
        if key and enabled():
            _touch(key)
        return True
    if not key or not enabled() or not _remote_has(key):
        return False
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(p.name + ".r2part")
        client().download_file(bucket(), key, str(tmp))
        tmp.replace(p)
        st = p.stat()
        now = time.time()
        _q(
            "insert or replace into objects(key,size,mtime,uploaded_at,atime) values(?,?,?,"
            " coalesce((select uploaded_at from objects where key=?),?),?)",
            (key, st.st_size, st.st_mtime, key, now, now),
        )
        logger.info("r2: tải lại %s (%d B)", key, st.st_size)
        return True
    except Exception:  # noqa: BLE001
        logger.exception("r2: tải %s thất bại", key)
        return False


def remote_url(path: Path | str) -> Optional[str]:
    """URL công khai nếu file KHÔNG còn local nhưng có trên R2 (route dùng để 302)."""
    p = Path(path)
    if p.is_file() or not enabled():
        return None
    key = key_for(p)
    if key and _remote_has(key):
        return public_url(key)
    return None


def redirect(path: Path | str, cache_seconds: int = 86400):
    """RedirectResponse sang R2 hoặc None (file còn local / không có trên R2)."""
    url = remote_url(path)
    if not url:
        return None
    from fastapi.responses import RedirectResponse

    return RedirectResponse(url, status_code=302, headers={"Cache-Control": f"private, max-age={cache_seconds}"})


# ── đồng bộ + dọn cache ───────────────────────────────────────────────────

def _walk() -> Iterable[tuple[str, os.stat_result]]:
    root = STORAGE_DIR
    for d in OFFLOAD_DIRS:
        base = root / d
        if not base.is_dir():
            continue
        stack = [base]
        while stack:
            cur = stack.pop()
            try:
                it = os.scandir(cur)
            except OSError:
                continue
            with it:
                for e in it:
                    try:
                        if e.is_dir(follow_symlinks=False):
                            stack.append(Path(e.path))
                        elif e.is_file(follow_symlinks=False) and not e.name.endswith(_SKIP_SUFFIX) \
                                and not e.name.endswith(".r2part"):
                            yield Path(e.path).relative_to(root).as_posix(), e.stat()
                    except OSError:
                        continue


def _content_type(key: str) -> str:
    import mimetypes

    ct = mimetypes.guess_type(key)[0]
    if key.endswith(".webp"):
        ct = "image/webp"
    return ct or "application/octet-stream"


def _upload_threads() -> int:
    try:
        return max(1, min(32, int(_env("R2_UPLOAD_THREADS", "6") or 6)))
    except ValueError:
        return 6


def _upload_one(item: tuple[str, os.stat_result]) -> Optional[tuple]:
    key, st = item
    path = STORAGE_DIR / key
    extra = {"ContentType": _content_type(key), "CacheControl": "public, max-age=31536000, immutable"}
    try:
        if st.st_size <= 8 << 20:
            # File nhỏ (thumb/ảnh): 1 PUT thẳng — `upload_file` dựng TransferManager
            # riêng cho từng file, 17GB toàn file nhỏ nên chậm hơn nhiều.
            with open(path, "rb") as fh:
                client().put_object(Bucket=bucket(), Key=key, Body=fh, **extra)
        else:
            client().upload_file(str(path), bucket(), key, ExtraArgs=extra)
        return (key, st.st_size, st.st_mtime, time.time(), max(st.st_atime, st.st_mtime))
    except Exception:  # noqa: BLE001
        logger.exception("r2: đẩy %s thất bại", key)
        return None


def sync_once(max_upload: int = 2000) -> dict:
    """Đẩy file mới/đổi lên R2 rồi dọn cache. Trả số liệu."""
    if not enabled():
        return {"enabled": False}
    idx = {k: (s, m) for k, s, m in _q("select key, size, mtime from objects")}
    now = time.time()
    todo: list[tuple[str, os.stat_result]] = []
    local: list[tuple[str, os.stat_result]] = []
    for key, st in _walk():
        local.append((key, st))
        cur = idx.get(key)
        if cur and cur[0] == st.st_size and (cur[1] == 0.0 or abs(cur[1] - st.st_mtime) < 1):
            continue
        if now - st.st_mtime < _MIN_FILE_AGE_S:
            continue
        todo.append((key, st))
    pending = max(0, len(todo) - max_upload)
    # Ưu tiên file mới (trong 24h): ảnh vừa tạo phải lên R2 trong 1-2 vòng,
    # kể cả khi còn cả chục nghìn file cũ đang chờ đẩy. Phần còn lại theo thứ tự
    # cũ-trước để dọn ổ (evict chỉ xoá file đã lên R2 và > R2_CACHE_MIN_AGE_H).
    fresh = [t for t in todo if now - t[1].st_mtime < 86400]
    stale = [t for t in todo if now - t[1].st_mtime >= 86400]
    fresh.sort(key=lambda t: t[1].st_mtime, reverse=True)
    fresh = fresh[: min(500, max_upload)]
    todo = fresh + stale[: max(0, max_upload - len(fresh))]
    up = fail = 0
    done: list[tuple] = []

    def _flush() -> None:
        nonlocal done
        if done:
            _many("insert or replace into objects(key,size,mtime,uploaded_at,atime) values(?,?,?,?,?)", done)
            done = []

    workers = _upload_threads()
    if workers > 1 and len(todo) > 1:
        # R2 nằm xa (độ trễ mỗi PUT ~1s) → đẩy song song mới kịp 17GB lần đầu.
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="r2up") as ex:
            for res in ex.map(_upload_one, todo):
                if res is None:
                    fail += 1
                    continue
                done.append(res)
                up += 1
                if len(done) >= 100:
                    _flush()
    else:
        for item in todo:
            res = _upload_one(item)
            if res is None:
                fail += 1
                continue
            done.append(res)
            up += 1
    _flush()
    ev = evict(local)
    return {"enabled": True, "local_files": len(local), "uploaded": up, "failed": fail,
            "pending": pending, **ev}


def evict(local: Optional[list] = None, limit_bytes: Optional[int] = None) -> dict:
    """Xoá bản local của file ĐÃ có trên R2 (khớp size) cho tới khi ≤ limit (LRU)."""
    limit = cache_bytes() if limit_bytes is None else limit_bytes
    if local is None:
        local = list(_walk())
    idx = {k: (s, a) for k, s, a in _q("select key, size, atime from objects")}
    now = time.time()
    min_age = _min_age_s()
    total = 0
    cand = []
    for key, st in local:
        total += st.st_size
        ent = idx.get(key)
        if not ent or ent[0] != st.st_size:
            continue  # chưa lên R2 (hoặc đã đổi) → giữ
        last = max(ent[1] or 0, st.st_mtime)
        if now - last < min_age:
            continue
        cand.append((last, key, st.st_size))
    cand.sort()
    freed = removed = 0
    for _last, key, size in cand:
        if total <= limit:
            break
        try:
            (STORAGE_DIR / key).unlink()
            total -= size
            freed += size
            removed += 1
        except OSError:
            continue
    if removed:
        logger.info("r2: dọn cache %d file, %.1f MB; còn %.2f GB local", removed, freed / 1e6, total / 2**30)
    return {"local_bytes": total, "evicted": removed, "freed_bytes": freed}


def reindex_from_remote() -> dict:
    """Nạp chỉ mục từ danh sách object trên R2 (sau khi rclone đẩy dữ liệu cũ)."""
    if not enabled():
        return {"enabled": False}
    n = 0
    rows = []
    now = time.time()
    pag = client().get_paginator("list_objects_v2")
    for page in pag.paginate(Bucket=bucket()):
        for o in page.get("Contents", []):
            key = o["Key"]
            p = STORAGE_DIR / key
            try:
                st = p.stat()
                mt = st.st_mtime if st.st_size == o["Size"] else 0.0
                at = max(st.st_atime, st.st_mtime)
            except OSError:
                mt, at = 0.0, 0.0
            rows.append((key, int(o["Size"]), mt, now, at))
            n += 1
            if len(rows) >= 1000:
                _many("insert or replace into objects(key,size,mtime,uploaded_at,atime) values(?,?,?,?,?)", rows)
                rows = []
    if rows:
        _many("insert or replace into objects(key,size,mtime,uploaded_at,atime) values(?,?,?,?,?)", rows)
    return {"enabled": True, "indexed": n}


async def sync_loop() -> None:
    import asyncio

    if not enabled():
        logger.info("r2: tắt (thiếu R2_* trong env)")
        return
    period = max(15.0, float(_env("R2_SYNC_SECONDS", "60") or 60))
    logger.info("r2: bật, bucket=%s, cache %.1f GB", bucket(), cache_bytes() / 2**30)
    while True:
        try:
            r = await asyncio.to_thread(sync_once)
            if r.get("uploaded") or r.get("evicted") or r.get("failed"):
                logger.info("r2 sync: %s", r)
            # Còn tồn đọng (lần đầu 17GB) → chạy tiếp ngay, đừng chờ 1 phút.
            if r.get("pending"):
                await asyncio.sleep(5)
                continue
        except Exception:  # noqa: BLE001
            logger.exception("r2 sync lỗi")
        await asyncio.sleep(period)


if __name__ == "__main__":  # python -m flowboard.services.r2_store reindex|sync|evict
    import json
    import sys

    logging.basicConfig(level=logging.INFO)
    cmd = sys.argv[1] if len(sys.argv) > 1 else "sync"
    if cmd == "reindex":
        print(json.dumps(reindex_from_remote()))
    elif cmd == "evict":
        gb = float(sys.argv[2]) if len(sys.argv) > 2 else None
        print(json.dumps(evict(limit_bytes=int(gb * 2**30) if gb is not None else None)))
    else:
        print(json.dumps(sync_once(max_upload=10**9)))
