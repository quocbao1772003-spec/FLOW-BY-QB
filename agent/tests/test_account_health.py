"""Account health (19/12/2026): an unresponsive bridge is skipped for a while,
stale sockets are dropped, and /project falls back to a healthy account."""
import asyncio
import functools
import json
import time
from unittest.mock import AsyncMock, patch

import pytest

from flowboard.services import ws_server
from flowboard.services.flow_client import FlowClient, account_pool


class _WS:
    def __init__(self, fail_send=False):
        self.fail_send = fail_send
        self.sent = []
        self.closed = None

    async def send(self, raw):
        if self.fail_send:
            raise ConnectionError("dead socket")
        self.sent.append(json.loads(raw))

    async def close(self, code=1000, reason=""):
        self.closed = (code, reason)


def _aio(fn):
    """Run an async test without needing pytest-asyncio."""
    @functools.wraps(fn)
    def wrapper(*a, **k):
        return asyncio.run(fn(*a, **k))
    return wrapper


def _connect(email, inst):
    ws = _WS()
    client = account_pool.attach(ws, inst, "0.2.20")
    client._user_info = {"email": email}
    account_pool.note_identity(client)
    return client, ws


@pytest.fixture(autouse=True)
def _pool(tmp_path):
    account_pool._state_path = tmp_path / "accounts.json"
    account_pool._reset_for_tests()
    yield
    account_pool._reset_for_tests()
    account_pool._state_path = None


@_aio
async def test_two_timeouts_park_account_and_pool_skips_it():
    a, _ = _connect("a@x.test", "inst-AAAAAAAAAAAAAAAA")
    b, _ = _connect("b@x.test", "inst-BBBBBBBBBBBBBBBB")
    assert account_pool.current() is a
    r1 = await a._send("m", {}, timeout=0.01)
    assert r1 == {"error": "timeout"} and a.healthy       # one miss is tolerated
    assert account_pool.current() is a
    await a._send("m", {}, timeout=0.01)
    assert not a.healthy
    assert account_pool.current() is b                      # moved off the dead one
    row = next(r for r in account_pool.snapshot()["accounts"] if r["key"] == "a@x.test")
    assert row["healthy"] is False and row["health_reason"] == "timeout"
    # cooldown over -> eligible again
    a._unhealthy_until = time.time() - 1
    assert account_pool.current() is a


@_aio
async def test_success_clears_failure_streak():
    a, _ = _connect("a@x.test", "inst-AAAAAAAAAAAAAAAA")
    await a._send("m", {}, timeout=0.01)
    assert a._consec_fail == 1

    async def reply():
        await asyncio.sleep(0.01)
        req_id = a._ws.sent[-1]["id"]
        a.resolve_callback({"id": req_id, "status": 200})

    asyncio.create_task(reply())
    res = await a._send("m", {}, timeout=1)
    assert res.get("status") == 200
    assert a._consec_fail == 0 and a.healthy


@_aio
async def test_all_unhealthy_still_returns_an_account():
    a, _ = _connect("a@x.test", "inst-AAAAAAAAAAAAAAAA")
    a.note_transport_failure("extension_disconnected")
    assert not a.healthy
    assert account_pool.current() is a   # last resort, never the idle stub


@_aio
async def test_reconnect_resets_health():
    a, _ = _connect("a@x.test", "inst-AAAAAAAAAAAAAAAA")
    a.note_transport_failure("extension_disconnected")
    a2 = account_pool.attach(_WS(), "inst-AAAAAAAAAAAAAAAA", "0.2.20")
    assert a2 is a and a.healthy


@_aio
async def test_send_failure_drops_dead_socket():
    c = FlowClient()
    ws = _WS(fail_send=True)
    c.set_extension(ws, instance_id="inst-CCCCCCCCCCCCCCCC")
    assert c.connected
    res = await c._send("m", {})
    assert "error" in res
    assert not c.connected               # no longer reported connected
    assert not c.healthy


@_aio
async def test_notify_failure_drops_dead_socket():
    c = FlowClient()
    c.set_extension(_WS(fail_send=True), instance_id="inst-CCCCCCCCCCCCCCCC")
    assert await c.notify({"type": "x"}) is False
    assert not c.connected


@_aio
async def test_ping_is_answered_and_refreshes_idle():
    c = FlowClient()
    ws = _WS()
    c.set_extension(ws, instance_id="inst-CCCCCCCCCCCCCCCC")
    c._last_rx = time.time() - 100
    await c.handle_message({"type": "ping"})
    assert ws.sent == [{"type": "pong"}]
    assert c.idle_s < 5


@_aio
async def test_stale_watchdog_detaches_silent_socket(monkeypatch):
    monkeypatch.setattr(ws_server, "STALE_CHECK_S", 0.01)
    monkeypatch.setattr(ws_server, "STALE_AFTER_S", 60.0)
    a, ws = _connect("a@x.test", "inst-AAAAAAAAAAAAAAAA")
    a._last_rx = time.time() - 120
    await asyncio.wait_for(ws_server._stale_watchdog(a, ws), timeout=2)
    assert not a.connected
    assert ws.closed and ws.closed[0] == 4005


@_aio
async def test_stale_watchdog_keeps_live_socket(monkeypatch):
    monkeypatch.setattr(ws_server, "STALE_CHECK_S", 0.01)
    a, ws = _connect("a@x.test", "inst-AAAAAAAAAAAAAAAA")
    t = asyncio.create_task(ws_server._stale_watchdog(a, ws))
    await asyncio.sleep(0.08)
    t.cancel()
    assert a.connected and ws.closed is None


def test_project_falls_back_to_healthy_account(client):
    """First account times out (and gets parked); the retry uses the next one."""
    a, _ = _connect("a@x.test", "inst-AAAAAAAAAAAAAAAA")
    b, _ = _connect("b@x.test", "inst-BBBBBBBBBBBBBBBB")
    board = client.post("/api/boards", json={"name": "T"}).json()
    calls = []

    async def fake_create(title, tool="PINHOLE"):
        who = account_pool.key_of(account_pool.current())
        calls.append(who)
        if who == "a@x.test":
            a.note_transport_failure("extension_disconnected")
            return {"raw": {"error": "timeout"}, "error": "timeout"}
        return {"raw": {}, "project_id": "pid-b"}

    with patch("flowboard.routes.projects.get_flow_sdk") as m:
        m.return_value.create_project = AsyncMock(side_effect=fake_create)
        r = client.post(f"/api/boards/{board['id']}/project")
    assert r.status_code == 200, r.text
    assert r.json() == {"flow_project_id": "pid-b", "created": True}
    assert calls == ["a@x.test", "b@x.test"]


def test_project_503_names_account_when_all_fail(client):
    a, _ = _connect("a@x.test", "inst-AAAAAAAAAAAAAAAA")
    board = client.post("/api/boards", json={"name": "T"}).json()

    async def always_timeout(title, tool="PINHOLE"):
        return {"raw": {"error": "timeout"}, "error": "timeout"}

    with patch("flowboard.routes.projects.get_flow_sdk") as m:
        m.return_value.create_project = AsyncMock(side_effect=always_timeout)
        r = client.post(f"/api/boards/{board['id']}/project")
    assert r.status_code == 503
    d = r.json()["detail"]
    assert d["code"] == "flow_account_unavailable"
    assert d["account"] == "a@x.test" and d["message"] == "timeout"
