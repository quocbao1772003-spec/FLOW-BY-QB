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
def _codex_backend(monkeypatch):
    monkeypatch.delenv("FLOWBOARD_OPENAI_IMAGE_BACKEND", raising=False)
    monkeypatch.setattr(cx, "_worker_seen", {})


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


def test_default_backend_is_codex_and_api_post_is_locked():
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
