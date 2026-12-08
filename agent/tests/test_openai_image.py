"""OpenAI Image API integration — per-user key storage, settings routes,
worker dispatch (gen + edit with refs), aspect→size, Vietnamese errors.

All HTTP to api.openai.com is mocked with httpx.MockTransport.
"""
from __future__ import annotations

import asyncio
import base64
import json

import httpx
import pytest
from sqlmodel import select

from flowboard.db import get_session
from flowboard.db.models import Asset, OpenAiKey, Request
from flowboard.services import media as media_service
from flowboard.services import openai_image as svc
from flowboard.services import openai_keys as pool
from flowboard.worker.processor import WorkerController

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
KEY = "sk-proj-TESTKEY0000000000000000abcd"

def run(coro):
    return asyncio.run(coro)

@pytest.fixture(autouse=True)
def _api_backend(monkeypatch):
    # Owner 08/12: Codex is the default backend; these tests cover the API path.
    monkeypatch.setenv("FLOWBOARD_OPENAI_IMAGE_BACKEND", "api")

class Mock:
    """Records requests; answers with a canned (status, json) per path."""

    def __init__(self, routes: dict[str, tuple[int, dict]]):
        self.routes = routes
        self.calls: list[httpx.Request] = []

    def __call__(self, timeout: float) -> httpx.AsyncClient:
        def handler(req: httpx.Request) -> httpx.Response:
            self.calls.append(req)
            for suffix, (status, body) in self.routes.items():
                if req.url.path.endswith(suffix):
                    return httpx.Response(status, json=body)
            return httpx.Response(404, json={"error": {"message": "no route"}})

        return httpx.AsyncClient(transport=httpx.MockTransport(handler), timeout=timeout)

def _img_ok(n: int = 1) -> dict:
    b64 = base64.b64encode(PNG).decode()
    return {"created": 1, "data": [{"b64_json": b64} for _ in range(n)],
            "usage": {"total_tokens": 10}}

@pytest.fixture
def mock(monkeypatch):
    holder: dict = {}

    def install(routes):
        m = Mock(routes)
        monkeypatch.setattr(svc, "_client", m)
        holder["m"] = m
        return m

    return install

def _cached_media(media_id: str = "abcd-1234") -> str:
    path = media_service.MEDIA_CACHE_DIR / f"{media_id}.png"
    path.write_bytes(PNG)
    with get_session() as s:
        s.add(Asset(uuid_media_id=media_id, kind="image", local_path=str(path), mime="image/png"))
        s.commit()
    return media_id

# ── pool storage ─────────────────────────────────────────────────────

KEY2 = "sk-staff-key-xxxxxxxxxxxxxxxx9999"

def _users():
    from flowboard.services import users

    a = users.create_user("anna", "secret123", role="admin")
    b = users.create_user("binh", "secret123", role="staff")
    c = users.create_user("chi", "secret123", role="staff")
    users._invalidate_cache()
    return a, b, c

def _login(name):
    from fastapi.testclient import TestClient

    from flowboard.main import app

    cl = TestClient(app)
    assert cl.post("/api/session/login", json={"username": name, "password": "secret123"}).status_code == 200
    return cl

def test_pool_encrypted_dedupe_and_admin_is_base():
    a, b, _ = _users()
    try:
        pool.add(b.id, KEY2)
        pool.add(a.id, KEY)
        pool.add(b.id, KEY2)  # same key again → no duplicate
        with get_session() as s:
            rows = s.exec(select(OpenAiKey)).all()
        assert len(rows) == 2
        assert all(KEY not in r.ciphertext and KEY2 not in r.ciphertext for r in rows)
        # Rotation order: admin key (base) first even though added later.
        assert [k for _, k in pool.usable()] == [KEY, KEY2]
        views = pool.views(b.id)
        assert views[0]["base"] is True and views[0]["addedBy"] == "anna"
        assert views[1]["masked"] == "••••9999" and views[1]["addedByMe"] is True
    finally:
        from flowboard.services import users
        users._invalidate_cache()

def test_routes_shared_pool_and_delete_rights(mock):
    a, b, c = _users()
    try:
        mock({"/models": (200, {"data": [{"id": "gpt-image-2.6-flare"}, {"id": "gpt-5"}]})})
        ca, cb, cc = _login("anna"), _login("binh"), _login("chi")
        r = ca.post("/api/openai-image/keys", json={"apiKey": "  " + KEY + " "})
        assert r.status_code == 200 and KEY not in r.text
        assert r.json()["test"]["ok"] is True
        # Everyone sees (and uses) the admin key.
        for cl in (cb, cc):
            st = cl.get("/api/openai-image").json()
            assert st["configured"] is True and KEY not in str(st)
            assert st["keys"][0]["masked"] == "••••abcd" and st["keys"][0]["base"] is True
            assert [m["key"] for m in st["models"]] == ["OPENAI:gpt-image-2.6-flare"]
            assert st["modelsSource"] == "account"
        # Staff merges a key into the pool.
        r = cb.post("/api/openai-image/keys", json={"apiKey": KEY2})
        kid_b = next(k["id"] for k in r.json()["keys"] if k["masked"] == "••••9999")
        kid_a = next(k["id"] for k in r.json()["keys"] if k["masked"] == "••••abcd")
        assert len(cc.get("/api/openai-image").json()["keys"]) == 2
        # chi can't delete anyone's key; binh can't delete the admin key.
        assert cc.delete(f"/api/openai-image/keys/{kid_b}").status_code == 403
        assert cb.delete(f"/api/openai-image/keys/{kid_a}").status_code == 403
        assert cb.delete(f"/api/openai-image/keys/{kid_b}").status_code == 200
        # Admin deletes any key.
        cb.post("/api/openai-image/keys", json={"apiKey": KEY2})
        kid_b = next(k["id"] for k in cb.get("/api/openai-image").json()["keys"] if k["masked"] == "••••9999")
        assert ca.delete(f"/api/openai-image/keys/{kid_b}").status_code == 200
        assert ca.post("/api/openai-image/keys", json={"apiKey": "hello"}).status_code == 400
        from fastapi.testclient import TestClient
        from flowboard.main import app
        assert TestClient(app).get("/api/openai-image").status_code == 401
    finally:
        from flowboard.services import users
        users._invalidate_cache()

def test_open_mode_status_and_fallback(client):
    body = client.get("/api/openai-image").json()
    assert body["configured"] is False and body["keys"] == [] and body["modelsSource"] == "fallback"
    assert {m["model"] for m in body["models"]} >= {"gpt-image-2.6-sunburst", "gpt-image-2.6-flare"}

def test_test_endpoints_and_models_from_api(client, mock):
    m = mock({"/models": (200, {"data": [{"id": "gpt-image-2.6-flare"}, {"id": "gpt-5"},
                                          {"id": "gpt-image-1.5"}, {"id": "dall-e-3"}]})})
    r = client.post("/api/openai-image/keys", json={"apiKey": KEY}).json()
    assert r["test"]["imageModels"] == ["gpt-image-2.6-flare", "gpt-image-1.5", "dall-e-3"]
    assert [x["key"] for x in r["models"]] == [
        "OPENAI:gpt-image-2.6-flare", "OPENAI:gpt-image-1.5", "OPENAI:dall-e-3"]
    assert m.calls[0].headers["authorization"] == f"Bearer {KEY}"
    kid = r["keys"][0]["id"]

    mock({"/models": (401, {"error": {"code": "invalid_api_key", "message": "Incorrect API key sk-...abcd"}})})
    r = client.post(f"/api/openai-image/keys/{kid}/test").json()
    assert r["test"]["ok"] is False and "sai" in r["test"]["error"]
    assert r["keys"][0]["status"] == "invalid" and r["configured"] is False

    mock({"/models": (200, {"data": [{"id": "gpt-5"}]})})
    r = client.post("/api/openai-image/test", json={"apiKey": "sk-typed-but-not-saved-xxxxxxxx"}).json()
    assert r["ok"] is False and "chưa được dùng model tạo ảnh" in r["error"]

def test_friendly_errors_vietnamese():
    assert "hết credit" in svc.friendly_error(429, {"error": {"code": "insufficient_quota"}})
    assert "chặn nội dung" in svc.friendly_error(400, {"error": {"code": "moderation_blocked"}})
    assert "sai" in svc.friendly_error(401, {})
    assert "giới hạn tốc độ" in svc.friendly_error(429, {"error": {"code": "rate_limit_exceeded"}})

def test_aspect_to_size_valid():
    for aspect, size in svc.ASPECT_TO_SIZE.items():
        w, h = (int(x) for x in size.split("x"))
        assert w % 16 == 0 and h % 16 == 0
        assert 655_360 <= w * h <= 8_294_400
        assert 1 / 3 <= w / h <= 3
    assert svc.size_for_aspect("IMAGE_ASPECT_RATIO_PORTRAIT") == "864x1536"
    assert svc.size_for_aspect(None) == "1024x1024"

# ── worker ────────────────────────────────────────────────────────────

def _run_request(rtype: str, params: dict) -> Request:
    with get_session() as s:
        req = Request(type=rtype, params=params, status="queued")
        s.add(req)
        s.commit()
        s.refresh(req)
        rid = req.id
    run(WorkerController()._process_one(rid))
    with get_session() as s:
        return s.get(Request, rid)

def test_gen_image_without_key_fails_clearly():
    req = _run_request("gen_image", {"prompt": "a cat", "image_model": "OPENAI_GPT_IMAGE_2_6_FLARE"})
    assert req.status == "failed"
    assert req.error.startswith("OPENAI_NO_KEY")

def test_gen_image_text_only_calls_generations(mock):
    pool.add(None, KEY)
    m = mock({"/images/generations": (200, _img_ok(2))})
    req = _run_request("gen_image", {
        "prompt": "a red nail set", "image_model": "OPENAI_GPT_IMAGE_2_6_SUNBURST",
        "aspect_ratio": "IMAGE_ASPECT_RATIO_LANDSCAPE", "variant_count": 2,
        "paygate_tier": None,
    })
    assert req.status == "done", req.error
    sent = json.loads(m.calls[0].content)
    assert sent == {"model": "gpt-image-2.6-sunburst", "prompt": "a red nail set",
                    "n": 2, "size": "1536x864"}
    ids = req.result["media_ids"]
    assert len(ids) == 2 and req.result["provider"] == "openai"
    for mid in ids:
        assert media_service.cached_path(mid).read_bytes() == PNG

def test_gen_image_with_refs_uses_edits_multipart(mock):
    pool.add(None, KEY)
    a, b = _cached_media("aaaa-0001"), _cached_media("bbbb-0002")
    m = mock({"/images/edits": (200, _img_ok())})
    req = _run_request("gen_image", {
        "prompt": "combine", "image_model": "OPENAI_GPT_IMAGE_2_5_FLARE",
        "ref_media_ids": [a, b], "aspect_ratio": "IMAGE_ASPECT_RATIO_SQUARE",
        "background": "transparent", "quality": "high",
    })
    assert req.status == "done", req.error
    body = m.calls[0].content
    assert body.count(b'name="image[]"') == 2
    assert b"gpt-image-2.5-flare" in body and b"transparent" in body and b"1024x1024" in body
    assert req.result["endpoint"] == "edits"

def test_edit_image_source_first_then_refs_and_mask(mock):
    pool.add(None, KEY)
    src, ref, mask = _cached_media("cccc-0003"), _cached_media("dddd-0004"), _cached_media("eeee-0005")
    m = mock({"/images/edits": (200, _img_ok())})
    req = _run_request("edit_image", {
        "prompt": "make it glossy", "image_model": "OPENAI_GPT_IMAGE_2_6_FLARE",
        "source_media_id": src, "ref_media_ids": [ref], "mask_media_id": mask,
    })
    assert req.status == "done", req.error
    body = m.calls[0].content
    assert body.count(b'name="image[]"') == 2 and b'name="mask"' in body
    assert body.index(b"image_1") < body.index(b"image_2")

def test_openai_error_surfaces_vietnamese(mock):
    pool.add(None, KEY)
    mock({"/images/generations": (400, {"error": {"code": "moderation_blocked", "message": "blocked"}})})
    req = _run_request("gen_image", {"prompt": "x", "image_model": "OPENAI_GPT_IMAGE_2_6_FLARE"})
    assert req.status == "failed" and req.error.startswith("OPENAI_BLOCKED")

def test_rotates_to_next_key_on_no_credit_401_429(mock):
    k1 = pool.add(None, "sk-first-key-xxxxxxxxxxxxxxx1111").id
    k2 = pool.add(None, "sk-second-key-xxxxxxxxxxxxxx2222").id
    k3 = pool.add(None, "sk-third-key-xxxxxxxxxxxxxxx3333").id

    def handler_factory():
        calls = []

        def client(timeout):
            def h(req):
                calls.append(req)
                auth = req.headers["authorization"]
                if auth.endswith("1111"):
                    return httpx.Response(429, json={"error": {"code": "insufficient_quota"}})
                if auth.endswith("2222"):
                    return httpx.Response(401, json={"error": {"code": "invalid_api_key"}})
                return httpx.Response(200, json=_img_ok())
            return httpx.AsyncClient(transport=httpx.MockTransport(h), timeout=timeout)
        return client, calls

    client, calls = handler_factory()
    import flowboard.services.openai_image as oi
    old = oi._client
    oi._client = client
    try:
        req = _run_request("gen_image", {"prompt": "x", "image_model": "OPENAI:gpt-image-2.6-flare"})
    finally:
        oi._client = old
    assert req.status == "done", req.error
    assert [c.headers["authorization"][-4:] for c in calls] == ["1111", "2222", "3333"]
    assert req.result["openai_key_id"] == k3 and len(req.result["key_switches"]) == 2
    st = {k["id"]: k["status"] for k in pool.views(None)}
    assert st == {k1: "no_credit", k2: "invalid", k3: "ok"}
    # Dead keys leave the rotation.
    assert [kid for kid, _ in pool.usable()] == [k3]

def test_rate_limited_key_cools_down_then_returns(mock):
    k1 = pool.add(None, "sk-first-key-xxxxxxxxxxxxxxx1111").id
    pool.mark(k1, "rate_limited", "429")
    assert pool.usable() == []
    req = _run_request("gen_image", {"prompt": "x", "image_model": "OPENAI:gpt-image-2.6-flare"})
    assert req.status == "failed" and req.error.startswith("OPENAI_ALL_KEYS_DOWN")
    from datetime import datetime, timedelta, timezone
    with get_session() as s:
        row = s.get(OpenAiKey, k1)
        row.disabled_until = datetime.now(timezone.utc) - timedelta(seconds=1)
        s.add(row)
        s.commit()
    assert [kid for kid, _ in pool.usable()] == [k1]

def test_content_block_does_not_burn_other_keys(mock):
    pool.add(None, "sk-first-key-xxxxxxxxxxxxxxx1111")
    pool.add(None, "sk-second-key-xxxxxxxxxxxxxx2222")
    m = mock({"/images/generations": (400, {"error": {"code": "moderation_blocked"}})})
    req = _run_request("gen_image", {"prompt": "x", "image_model": "OPENAI:gpt-image-2.6-flare"})
    assert req.status == "failed" and req.error.startswith("OPENAI_BLOCKED")
    assert len(m.calls) == 1
    assert all(k["status"] == "untested" for k in pool.views(None))

def test_nano_banana_path_untouched(monkeypatch):
    """A Flow model never reaches the OpenAI service."""
    called = {}

    async def boom(*a, **k):
        called["x"] = True
        return {}, None

    monkeypatch.setattr(svc, "run", boom)
    req = _run_request("gen_image", {"prompt": "x", "image_model": "NANO_BANANA_2"})
    assert "x" not in called
    assert req.status in ("failed", "done")


def test_dynamic_model_key_and_legacy_sizes(mock):
    pool.add(None, KEY)
    m = mock({"/images/generations": (200, _img_ok())})
    req = _run_request("gen_image", {"prompt": "x", "image_model": "OPENAI:gpt-image-1.5",
                                     "aspect_ratio": "IMAGE_ASPECT_RATIO_PORTRAIT", "quality": "max"})
    assert req.status == "done", req.error
    sent = json.loads(m.calls[0].content)
    assert sent["model"] == "gpt-image-1.5" and sent["size"] == "1024x1536" and "quality" not in sent

    req = _run_request("gen_image", {"prompt": "x", "image_model": "OPENAI:dall-e-3",
                                     "aspect_ratio": "IMAGE_ASPECT_RATIO_LANDSCAPE", "variant_count": 3})
    sent = json.loads(m.calls[1].content)
    assert sent == {"model": "dall-e-3", "prompt": "x", "n": 1, "size": "1792x1024",
                    "response_format": "b64_json"}

def test_is_openai_model():
    assert svc.is_openai_model("OPENAI:gpt-image-2.6-flare")
    assert svc.is_openai_model("OPENAI_GPT_IMAGE_2_6_FLARE")
    assert not svc.is_openai_model("OPENAI:")
    assert not svc.is_openai_model("NANO_BANANA_PRO")
