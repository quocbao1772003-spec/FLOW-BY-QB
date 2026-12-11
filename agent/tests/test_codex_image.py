"""Codex image queue (Owner 08/12/2026): OPENAI:* jobs go to the Codex queue,
the main-PC worker claims / completes / fails them; no API call is made."""
from __future__ import annotations

import asyncio

import pytest

from flowboard.db import get_session
from flowboard.db.models import CodexJob, Request
from flowboard.services import codex_image as cx
from flowboard.services import openai_image as svc

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


@pytest.fixture(autouse=True)
def _codex_backend(monkeypatch, tmp_path):
    # Owner 11/12 tối: default backend is the API; these tests cover the Codex queue mode.
    monkeypatch.setenv("FLOWBOARD_OPENAI_IMAGE_BACKEND", "codex")
    monkeypatch.delenv("FLOWBOARD_CODEX_API_FALLBACK", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setattr(cx, "_worker_seen", {})
    monkeypatch.setattr(cx, "FALLBACK_FILE", tmp_path / "codex_api_fallback.json")
    monkeypatch.setattr(cx, "_api_sem", None)


def _req(status="running") -> int:
    with get_session() as s:
        r = Request(type="gen_image", params={}, status=status)
        s.add(r)
        s.commit()
        s.refresh(r)
        return r.id


def _params(rid, **kw):
    return {"prompt": "a nail", "image_model": "OPENAI:gpt-image-2.6-sunburst", "size": "1072x1344",
            "variant_count": 1, "__request_id": rid, **kw}


def test_default_backend_is_api_codex_mode_locks_api_post(monkeypatch):
    monkeypatch.delenv("FLOWBOARD_OPENAI_IMAGE_BACKEND", raising=False)
    assert cx.backend() == "api"
    monkeypatch.setenv("FLOWBOARD_OPENAI_IMAGE_BACKEND", "codex")
    assert cx.backend() == "codex"
    with pytest.raises(svc.OpenAIImageError, match="OPENAI_API_DISABLED"):
        asyncio.run(svc._post("sk-x", "/images/generations", json={}))


def test_gen_goes_through_queue_and_returns_media():
    rid = _req()

    async def scenario():
        task = asyncio.create_task(svc.run(_params(rid)))
        job = None
        for _ in range(50):
            await asyncio.sleep(0.05)
            job = await cx.claim("t", 0)
            if job:
                break
        assert job and job["size"] == "1072x1344" and job["inputs"] == 0 and not job["is_edit"]
        cx.complete(job["id"], [(PNG, "image/png")], "t", 31)
        return await asyncio.wait_for(task, 10)

    res, err = asyncio.run(scenario())
    assert err is None
    assert res["provider"] == "codex" and len(res["media_ids"]) == 1 and res["endpoint"] == "generations"
    assert "usage" not in res


def test_edit_inputs_and_mask_exposed_to_worker():
    rid = _req()
    job = cx.enqueue(_params(rid, mask_media_id="m-mask"), ["src", "r1", "r2"], svc._common(_params(rid)))
    assert job.is_edit and job.inputs == ["src", "r1", "r2"] and job.mask == "m-mask"
    assert cx.input_media(job.id, 0) == "src" and cx.input_media(job.id, -1) == "m-mask"
    # same request again (restart) → same job, no duplicate
    again = cx.enqueue(_params(rid), ["src"], svc._common(_params(rid)))
    assert again.id == job.id


def test_quota_requeues_with_backoff_and_retry_now():
    rid = _req()
    job = cx.enqueue(_params(rid), [], svc._common(_params(rid)))
    got = asyncio.run(cx.claim("t", 0))
    out = cx.fail(got["id"], "quota", "You've hit your usage limit", 1800, "t")
    assert out["status"] == "queued" and out["next_try_at"]
    assert asyncio.run(cx.claim("t", 0)) is None  # not due yet
    assert cx.retry_now() == 1
    again = asyncio.run(cx.claim("t", 0))
    assert again["id"] == job.id and again["attempt"] == 2
    st = cx.status()
    assert st["running"] == 1 and st["worker_online"]


def test_blocked_fails_right_away_and_errors_cap(monkeypatch):
    rid = _req()
    cx.enqueue(_params(rid), [], svc._common(_params(rid)))
    j = asyncio.run(cx.claim("t", 0))
    assert cx.fail(j["id"], "blocked", "safety system", None, "t")["status"] == "failed"
    with get_session() as s:
        assert s.get(CodexJob, j["id"]).last_error.startswith("CODEX_BLOCKED")

    monkeypatch.setattr(cx, "MAX_ERROR_ATTEMPTS", 2)
    rid2 = _req()
    cx.enqueue(_params(rid2), [], svc._common(_params(rid2)))
    a = asyncio.run(cx.claim("t", 0))
    assert cx.fail(a["id"], "error", "boom", 1, "t")["status"] == "queued"
    cx.retry_now()
    b = asyncio.run(cx.claim("t", 0))
    assert cx.fail(b["id"], "error", "boom", 1, "t")["status"] == "failed"


def test_cancel_request_cancels_job():
    rid = _req()

    async def scenario():
        task = asyncio.create_task(svc.run(_params(rid)))
        await asyncio.sleep(0.1)
        with get_session() as s:
            r = s.get(Request, rid)
            r.status = "canceled"
            s.add(r)
            s.commit()
        return await asyncio.wait_for(task, 10)

    _, err = asyncio.run(scenario())
    assert err == "canceled"
    with get_session() as s:
        assert s.exec(__import__("sqlmodel").select(CodexJob)).first().status == "canceled"


def test_routes_status_and_worker_flow(client):
    rid = _req()
    cx.enqueue(_params(rid), [], svc._common(_params(rid)))
    r = client.get("/api/codex-image")
    assert r.status_code == 200 and r.json()["queued"] == 1 and r.json()["backend"] == "codex"
    j = client.post("/api/codex-image/claim?wait=0&worker=pc").json()["job"]
    assert j and j["prompt"] == "a nail"
    r = client.post(f"/api/codex-image/jobs/{j['id']}/done", files=[("files", ("a.png", PNG, "image/png"))],
                    data={"seconds": "40", "worker": "pc"})
    assert r.status_code == 200 and len(r.json()["media_ids"]) == 1
    st = client.get("/api/openai-image").json()
    assert st["backend"] == "codex" and st["configured"] is True


# ── API fallback when the ChatGPT plan is out (Owner 11/12) ──────────────

def _fake_api(monkeypatch, calls, err=None):
    monkeypatch.setattr(svc, "api_keys", lambda: [(0, "sk-test")])

    async def fake(params, inputs, body_common, *, force=False):
        calls.append({"inputs": inputs, "body": body_common, "force": force, "mask": params.get("mask_media_id")})
        if err:
            return {}, err
        return {"provider": "openai", "endpoint": "edits" if inputs else "generations",
                "media_ids": ["m-api"], "media_entries": [{"media_id": "m-api", "mediaType": "image"}]}, None

    monkeypatch.setattr(svc, "run_api", fake)


def _quota_then(rid, params, inputs=None):
    """Start svc.run, let the worker claim it and report the usage limit."""
    async def scenario():
        task = asyncio.create_task(svc.run(params, edit_source=(inputs or [None])[0]))
        job = None
        for _ in range(50):
            await asyncio.sleep(0.05)
            job = await cx.claim("t", 0)
            if job:
                break
        out = cx.fail(job["id"], "quota", "You've hit your usage limit. Upgrade to Pro", 3 * 86400, "t")
        return task, job, out
    return scenario


def test_usage_limit_moves_job_to_api(monkeypatch):
    calls: list = []
    _fake_api(monkeypatch, calls)
    rid = _req()
    params = _params(rid, ref_media_ids=["r1"], mask_media_id="mk", quality="high")

    async def scenario():
        task, job, out = await _quota_then(rid, params, ["src"])()
        assert out["fallback"]["active"] and out["fallback"]["sub_exhausted"] and out["queued"] == 1
        assert await cx.claim("t", 0) is None  # the worker waits for the reset
        return await asyncio.wait_for(task, 10), job

    (res, err), job = asyncio.run(scenario())
    assert err is None and res["via"] == "api_fallback" and res["media_ids"] == ["m-api"]
    assert res["cost_usd_est"] == pytest.approx(0.064)
    c = calls[0]
    assert c["force"] and c["inputs"] == ["src", "r1"] and c["mask"] == "mk"
    assert c["body"]["size"] == "1072x1344" and c["body"]["prompt"] == "a nail" and c["body"]["quality"] == "high"
    with get_session() as s:
        j = s.get(CodexJob, job["id"])
        assert j.status == "done" and j.worker == cx.API_WORKER and j.media_ids == ["m-api"]
    assert cx.fallback_state()["api_images_window"] == 1


def test_new_job_during_limit_goes_straight_to_api(monkeypatch):
    calls: list = []
    _fake_api(monkeypatch, calls)
    cx.mark_quota(3600)
    rid = _req()
    res, err = asyncio.run(asyncio.wait_for(svc.run(_params(rid)), 10))
    assert err is None and res["via"] == "api_fallback" and calls[0]["inputs"] == []


def test_paused_or_disabled_waits_for_reset_then_sub(monkeypatch):
    calls: list = []
    _fake_api(monkeypatch, calls)
    cx.mark_quota(3600)
    assert cx.set_paused(True)["active"] is False
    rid = _req()
    job = cx.enqueue(_params(rid), [], svc._common(_params(rid)))

    async def scenario():
        task = asyncio.create_task(svc.run(_params(rid)))
        await asyncio.sleep(2.5)
        assert not calls and await cx.claim("t", 0) is None
        # reset time passed → back to the subscription
        cx.retry_now()
        got = await cx.claim("t", 0)
        assert got and got["id"] == job.id
        cx.complete(got["id"], [(PNG, "image/png")], "t", 30)
        return await asyncio.wait_for(task, 10)

    res, err = asyncio.run(scenario())
    assert err is None and res["provider"] == "codex" and not calls

    monkeypatch.setenv("FLOWBOARD_CODEX_API_FALLBACK", "0")
    cx.mark_quota(3600)
    assert cx.fallback_state()["active"] is False


def test_new_window_clears_pause_and_no_key_is_inactive(monkeypatch):
    cx.mark_quota(3600)
    cx.set_paused(True)
    d = cx._fb_load()
    d["quota_until"] = "2000-01-01T00:00:00+00:00"
    cx._fb_save(d)
    monkeypatch.setattr(svc, "api_keys", lambda: [])
    st = cx.mark_quota(3600)
    assert st["paused"] is False and st["has_key"] is False and st["active"] is False


def test_api_key_error_requeues_and_backs_off(monkeypatch):
    calls: list = []
    _fake_api(monkeypatch, calls, err="OPENAI_NO_CREDIT: hết credit")
    cx.mark_quota(3600)
    rid = _req()

    async def scenario():
        task = asyncio.create_task(svc.run(_params(rid)))
        await asyncio.sleep(2.5)
        st = cx.fallback_state()
        task.cancel()
        return st

    st = asyncio.run(scenario())
    assert len(calls) == 1 and st["active"] is False and st["api_error"].startswith("OPENAI_NO_CREDIT")
    with get_session() as s:
        assert s.exec(__import__("sqlmodel").select(CodexJob)).first().status == "queued"


def test_fallback_route(client):
    assert client.get("/api/codex-image/fallback").json()["sub_exhausted"] is False
    cx.mark_quota(3600)
    r = client.post("/api/codex-image/fallback", json={"paused": True})
    assert r.status_code == 200 and r.json()["paused"] is True
    assert client.get("/api/codex-image").json()["fallback"]["paused"] is True
