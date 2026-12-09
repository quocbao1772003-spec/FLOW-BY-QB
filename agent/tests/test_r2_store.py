"""Tests for the Cloudflare R2 offload layer (`services/r2_store.py`).

Run against moto so no real bucket is touched. R2_ENDPOINT is pinned to
s3.amazonaws.com because moto only intercepts AWS hosts; the store treats the
endpoint opaquely, so this exercises the exact production code path.
"""
from __future__ import annotations

import os
import time

import pytest
from moto import mock_aws

from flowboard.services import media as media_service
from flowboard.services import r2_store

BUCKET = "flowboard-media-test"
PUBLIC_BASE = "https://media.flowytb.app"


@pytest.fixture
def r2(tmp_path, monkeypatch):
    """Isolated storage root + index + env, with a mocked S3 bucket behind the client."""
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    monkeypatch.setattr(r2_store, "STORAGE_DIR", tmp_path)
    monkeypatch.setattr(r2_store, "_INDEX_PATH", tmp_path / "r2_index.sqlite")
    monkeypatch.setattr(media_service, "MEDIA_CACHE_DIR", media_dir)

    monkeypatch.setenv("R2_ENDPOINT", "https://s3.amazonaws.com")
    monkeypatch.setenv("R2_ACCESS_KEY_ID", "test-key-id")
    monkeypatch.setenv("R2_SECRET_ACCESS_KEY", "test-secret")
    monkeypatch.setenv("R2_BUCKET", BUCKET)
    monkeypatch.setenv("R2_PUBLIC_BASE", PUBLIC_BASE)
    monkeypatch.setenv("R2_CACHE_GB", "100")  # nothing evicted unless a test says so
    monkeypatch.setenv("R2_CACHE_MIN_AGE_H", "24")
    monkeypatch.delenv("R2_DISABLE", raising=False)

    monkeypatch.setattr(r2_store, "_client", None)
    r2_store._neg.clear()
    try:
        with mock_aws():
            import boto3

            boto3.client("s3", region_name="us-east-1").create_bucket(Bucket=BUCKET)
            r2_store._client = None  # build lazily inside the mock
            yield tmp_path
    finally:
        r2_store._client = None
        r2_store._neg.clear()


def _write(root, rel: str, data: bytes, age_s: float = 3600) -> "os.PathLike":
    p = root / rel.replace("/", os.sep)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    t = time.time() - age_s
    os.utime(p, (t, t))
    return p


def _keys() -> list[str]:
    return [o["Key"] for o in r2_store.client().list_objects_v2(Bucket=BUCKET).get("Contents", [])]


# ── disabled path: no keys → old local-only behaviour ────────────────────────


def test_disabled_without_keys_keeps_old_behaviour(monkeypatch, tmp_path):
    for name in ("R2_ENDPOINT", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.delenv("R2_DISABLE", raising=False)

    assert r2_store.enabled() is False
    assert r2_store.sync_once() == {"enabled": False}
    # No upload attempt, no download attempt, no remote URL → caller keeps 404/local.
    assert r2_store.ensure_local(tmp_path / "media" / "abc.png") is False
    assert r2_store.remote_url(tmp_path / "media" / "abc.png") is None
    assert r2_store.redirect(tmp_path / "media" / "abc.png") is None


def test_disable_flag_turns_store_off(r2, monkeypatch):
    assert r2_store.enabled() is True
    monkeypatch.setenv("R2_DISABLE", "1")
    assert r2_store.enabled() is False


# ── upload + index ──────────────────────────────────────────────────────────


def test_sync_uploads_files_and_records_index(r2):
    a = _write(r2, "media/aaaa1111.png", b"png-a")
    b = _write(r2, "media/thumbs/aaaa1111_w320.jpg", b"thumb-a")

    res = r2_store.sync_once()

    assert res["enabled"] is True
    assert res["uploaded"] == 2, res
    assert res["failed"] == 0
    assert sorted(_keys()) == ["media/aaaa1111.png", "media/thumbs/aaaa1111_w320.jpg"]
    assert r2_store.indexed("media/aaaa1111.png")[0] == a.stat().st_size
    assert r2_store.indexed("media/thumbs/aaaa1111_w320.jpg")[0] == b.stat().st_size
    assert r2_store.find_key("media/aaaa1111.") == "media/aaaa1111.png"
    # Nothing evicted: cache room is 100 GB and the files are brand new.
    assert a.is_file() and b.is_file()


def test_sync_skips_files_still_being_written(r2):
    _write(r2, "media/fresh2222.png", b"fresh", age_s=0)
    res = r2_store.sync_once()
    assert res["uploaded"] == 0
    assert "media/fresh2222.png" not in _keys()


def test_sync_uploads_in_parallel(r2, monkeypatch):
    monkeypatch.setenv("R2_UPLOAD_THREADS", "4")
    for i in range(9):
        _write(r2, f"media/par{i:05d}.png", b"p%d" % i)

    res = r2_store.sync_once()

    assert res["uploaded"] == 9, res
    assert res["failed"] == 0
    assert len(_keys()) == 9
    assert r2_store.indexed("media/par00004.png")[0] == 2


# ── ensure_local: re-download an evicted file ────────────────────────────────


def test_ensure_local_downloads_evicted_file(r2):
    path = _write(r2, "media/bbbb2222.png", b"original-bytes")
    r2_store.sync_once()
    path.unlink()
    assert not path.exists()

    assert r2_store.ensure_local(path) is True
    assert path.read_bytes() == b"original-bytes"
    assert r2_store.indexed("media/bbbb2222.png")[0] == len(b"original-bytes")
    assert not path.with_name(path.name + ".r2part").exists()


def test_ensure_local_false_when_nowhere(r2):
    assert r2_store.ensure_local(r2 / "media" / "cccc3333.png") is False


# ── route: 302 to the public domain when only R2 has the file ───────────────


def test_media_route_redirects_to_public_r2_url(r2, client):
    mid = "dddd4444"
    _write(r2, f"media/{mid}.png", b"remote-only")
    r2_store.sync_once()
    (r2 / "media" / f"{mid}.png").unlink()

    resp = client.get(f"/media/{mid}", follow_redirects=False)

    assert resp.status_code == 302, resp.text
    assert resp.headers["location"] == f"{PUBLIC_BASE}/media/{mid}.png"


def test_media_route_still_404s_without_r2_object(r2, client):
    resp = client.get("/media/eeee5555", follow_redirects=False)
    assert resp.status_code == 404


# ── LRU eviction ────────────────────────────────────────────────────────────


def test_evict_removes_only_uploaded_and_old_files(r2):
    old = _write(r2, "media/old11111.png", b"x" * 100, age_s=48 * 3600)
    new = _write(r2, "media/new22222.png", b"y" * 100, age_s=60)  # < R2_CACHE_MIN_AGE_H

    r2_store.sync_once()
    unsynced = _write(r2, "media/notup3333.png", b"z" * 100, age_s=48 * 3600)  # never pushed

    # Pretend the cache budget is exhausted: only the old, already-uploaded file may go.
    res = r2_store.evict(limit_bytes=0)

    assert res["evicted"] == 1, res
    assert res["freed_bytes"] == 100
    assert not old.exists()
    assert new.is_file(), "file younger than R2_CACHE_MIN_AGE_H must be kept"
    assert unsynced.is_file(), "file not on R2 yet must be kept"


def test_evict_keeps_files_served_recently(r2):
    served = _write(r2, "media/served4444.png", b"s" * 100, age_s=48 * 3600)
    idle = _write(r2, "media/idle55555.png", b"i" * 100, age_s=48 * 3600)
    r2_store.sync_once()

    r2_store._use_seen.clear()
    r2_store.note_use(served)  # route just served it → atime = now
    res = r2_store.evict(limit_bytes=100)  # room for one file only

    assert res["evicted"] == 1, res
    assert served.is_file()
    assert not idle.exists()


def test_sync_uploads_fresh_files_before_an_old_backlog(r2):
    for i in range(5):
        _write(r2, f"media/backlog{i:04d}.png", b"b%d" % i, age_s=48 * 3600)
    _write(r2, "media/hotnew0001.png", b"hot", age_s=120)

    res = r2_store.sync_once(max_upload=2)  # one slot left after the hot file

    assert res["uploaded"] == 2, res
    assert res["pending"] == 4, res
    keys = _keys()
    assert "media/hotnew0001.png" in keys, "file mới phải lên trước backlog cũ"
    assert len(keys) == 2


def test_cache_settings_come_from_env(r2, monkeypatch):
    monkeypatch.setenv("R2_CACHE_GB", "5")
    monkeypatch.setenv("R2_CACHE_MIN_AGE_H", "6")
    assert r2_store.cache_bytes() == 5 << 30
    assert r2_store._min_age_s() == 6 * 3600
