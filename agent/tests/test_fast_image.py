"""Owner 11/12 tối: tạo ảnh nhanh.

* GPT Image qua API key: không giãn cách, ≤4 request cùng lúc, chỉ lùi khi 429;
  Codex chỉ là dự phòng khi API lỗi.
* Nano Banana (Flow): 1 người dùng tối đa 3 luồng song song, mỗi luồng 1 tài khoản
  khác nhau (bỏ john.smith / ngocanh, tài khoản tắt, tài khoản bị chặn); trong từng
  tài khoản vẫn 1 lệnh một lúc.
"""
from __future__ import annotations

import asyncio
import time
from collections import Counter

import httpx
import pytest

from flowboard.services import codex_image as cx
from flowboard.services import openai_image as svc
from flowboard.services.account_pool import lane_slot
from flowboard.services.flow_client import account_pool, flow_client
from flowboard.services.users import current_user_id
from flowboard.worker import processor


# ── Flow: 3 lanes per user ────────────────────────────────────────────────
class _WS:
    async def send(self, raw):
        pass


def _connect(email, inst):
    c = account_pool.attach(_WS(), inst, "0.2.15")
    c._user_info = {"email": email}
    account_pool.note_identity(c)
    return c


@pytest.fixture(autouse=True)
def _pool(tmp_path, monkeypatch):
    monkeypatch.delenv("FLOWBOARD_FLOW_LANE_EXCLUDE", raising=False)
    monkeypatch.delenv("FLOWBOARD_FLOW_LANES_PER_USER", raising=False)
    account_pool._state_path = tmp_path / "accounts.json"
    account_pool._reset_for_tests()
    yield
    account_pool._reset_for_tests()
    account_pool._state_path = None


def test_user_lanes_take_lowest_free_slot_and_cap():
    lanes = processor._UserLanes(3)
    got, peak, running = [], [0], [0]

    async def job(i):
        async with lanes.slot() as n:
            got.append(n)
            running[0] += 1
            peak[0] = max(peak[0], running[0])
            await asyncio.sleep(0.05)
            running[0] -= 1

    async def main():
        await asyncio.gather(*[job(i) for i in range(5)])
        async with lanes.slot() as n:  # alone again -> lane 0 (keeps its account)
            return n

    assert asyncio.run(main()) == 0
    assert peak[0] == 3 and sorted(got[:3]) == [0, 1, 2]


def _run_lanes(accounts, n_jobs=3, delay=0.05):
    for i, e in enumerate(accounts):
        _connect(e, f"inst-{i:016d}")
    running, peak, log = Counter(), Counter(), []

    async def handler(params):
        who = flow_client.user_info["email"]
        running[who] += 1
        peak[who] = max(peak[who], running[who])
        await asyncio.sleep(delay)
        running[who] -= 1
        return {"media_ids": []}, None

    lanes = processor._UserLanes(processor.flow_lanes_per_user())

    async def job():
        tok = current_user_id.set(5)
        account_pool.balancer.begin("flow", "u5")
        try:
            async with lanes.slot() as n:
                st = lane_slot.set(n)
                try:
                    res, err = await processor._run_on_accounts(handler, "gen_image", {"prompt": "p"})
                finally:
                    lane_slot.reset(st)
            log.append((n, res.get("flow_account"), err))
        finally:
            account_pool.balancer.end("flow", "u5")
            current_user_id.reset(tok)

    async def main():
        t0 = time.monotonic()
        await asyncio.gather(*[job() for _ in range(n_jobs)])
        return time.monotonic() - t0

    took = asyncio.run(main())
    return log, peak, took


def test_one_user_three_lanes_on_three_different_accounts():
    accts = ["quocbao@x.test", "john.smithpgc68@x.test", "lebao@x.test", "ngocanh.pgcom@x.test", "dao@x.test"]
    log, peak, took = _run_lanes(accts, n_jobs=3, delay=0.2)
    used = sorted(a for _, a, _ in log)
    assert used == ["dao@x.test", "lebao@x.test", "quocbao@x.test"]  # 3 khác nhau, bỏ john.smith + ngocanh
    assert max(peak.values()) == 1  # 1 lệnh một lúc trong từng tài khoản
    assert took < 0.45  # song song (tuần tự sẽ ≥ 0.6 s)


def test_disabled_and_blocked_accounts_are_skipped():
    a = _connect("madison.martinpgc68@x.test", "inst-AAAAAAAAAAAAAAAA")
    b = _connect("emily@x.test", "inst-BBBBBBBBBBBBBBBB")
    _connect("lebao@x.test", "inst-CCCCCCCCCCCCCCCC")
    account_pool.select("madison.martinpgc68@x.test")
    account_pool.set_disabled("madison.martinpgc68@x.test", True, "BOQ_APP_NOT_READY 7/7")
    assert account_pool.is_disabled("madison.martinpgc68@x.test")
    assert account_pool._prefs().get("selected") is None  # chọn cứng tài khoản tắt bị bỏ
    account_pool.mark_blocked(b, "UNUSUAL_ACTIVITY")
    tok = current_user_id.set(5)
    try:
        assert account_pool.key_of(account_pool.pick_client("flow")) == "lebao@x.test"
    finally:
        current_user_id.reset(tok)
    snap = {r["key"]: r for r in account_pool.snapshot(all_users=True)["accounts"]}
    assert snap["madison.martinpgc68@x.test"]["disabled"] is True
    account_pool.set_disabled("madison.martinpgc68@x.test", False)
    assert a in account_pool.connected_clients()


def test_only_excluded_accounts_left_lane0_still_runs_extra_lane_not():
    _connect("john.smithpgc68@x.test", "inst-AAAAAAAAAAAAAAAA")
    tok = current_user_id.set(5)
    try:
        assert account_pool.pick_client("flow") is not None
        st = lane_slot.set(1)
        try:
            assert account_pool.pick_client("flow") is None
        finally:
            lane_slot.reset(st)
    finally:
        current_user_id.reset(tok)


def test_disable_route_admin(client):
    _connect("madison.martinpgc68@x.test", "inst-AAAAAAAAAAAAAAAA")
    r = client.post("/api/accounts/disable", json={"key": "madison.martinpgc68@x.test", "reason": "t"})
    assert r.status_code == 200, r.text
    assert "madison.martinpgc68@x.test" in r.json()["disabled"]


# ── GPT via API: parallel, no gap, 429 back-off, Codex backup ─────────────
@pytest.fixture
def api(monkeypatch, tmp_path):
    monkeypatch.delenv("FLOWBOARD_OPENAI_IMAGE_BACKEND", raising=False)
    monkeypatch.setattr(svc, "api_keys", lambda: [(0, "sk-test")])
    monkeypatch.setattr(svc, "_api_sem", None)
    monkeypatch.setattr(svc, "_backoff_until", 0.0)
    monkeypatch.setattr(svc, "_api_peak", 0)
    monkeypatch.setattr(svc, "_save_images", lambda body: ["m1"])
    monkeypatch.setattr(svc, "RATE_BASE_S", 0.05)
    monkeypatch.setattr(cx, "FALLBACK_FILE", tmp_path / "codex_api_fallback.json")
    return monkeypatch


def _params():
    return {"prompt": "a nail", "image_model": "OPENAI:gpt-image-2.6-sunburst", "size": "1024x1024",
            "variant_count": 1}


def test_gpt_api_runs_four_at_once_without_gap(api):
    calls = []

    async def fake_post(key, path, **kw):
        calls.append(time.monotonic())
        await asyncio.sleep(0.2)
        return {"data": [{"b64_json": ""}]}

    api.setattr(svc, "_post", fake_post)

    async def main():
        t0 = time.monotonic()
        out = await asyncio.gather(*[svc.run(_params()) for _ in range(8)])
        return time.monotonic() - t0, out

    took, out = asyncio.run(main())
    assert all(err is None and res["via"] == "api" for res, err in out)
    assert svc._api_peak == 4
    assert took < 0.6  # 8 jobs, 4 at a time × 0.2 s (sequential = 1.6 s)
    assert calls[3] - calls[0] < 0.05  # first four leave together: no spacing


def test_gpt_api_backs_off_on_429_then_succeeds(api):
    n = {"c": 0}

    async def fake_post(key, path, **kw):
        n["c"] += 1
        if n["c"] <= 2:
            raise svc.OpenAIImageError("OPENAI_RATE_LIMIT: 429")
        return {"data": []}

    api.setattr(svc, "_post", fake_post)
    res, err = asyncio.run(svc.run(_params()))
    assert err is None and n["c"] == 3


def test_api_error_goes_to_codex_backup(api):
    async def fake_post(key, path, **kw):
        raise svc.OpenAIImageError("OPENAI_SERVER_ERROR: 503")

    async def fake_codex(params, inputs, body):
        return {"provider": "codex", "media_ids": ["c1"]}, None

    api.setattr(svc, "_post", fake_post)
    api.setattr(cx, "run", fake_codex)
    api.setattr(cx, "worker_online", lambda: True)
    res, err = asyncio.run(svc.run(_params()))
    assert err is None and res["via"] == "codex_backup" and res["media_ids"] == ["c1"]
    # content block: same on Codex -> no backup
    async def blocked(key, path, **kw):
        raise svc.OpenAIImageError("OPENAI_BLOCKED: x")
    api.setattr(svc, "_post", blocked)
    res, err = asyncio.run(svc.run(_params()))
    assert err.startswith("OPENAI_BLOCKED")
