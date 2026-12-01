"""Spreading concurrent Flowboard users over Google Flow accounts (Owner 01/12/2026)."""
import asyncio
from collections import Counter

import pytest

from flowboard.services.account_balance import Balancer
from flowboard.services.flow_client import account_pool, flow_client
from flowboard.services.users import current_user_id
from flowboard.worker import processor


# ── pure balancer ─────────────────────────────────────────────────────────
class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def _assign(b, users, accounts, lane="flow"):
    """Every user enqueues a job and takes the account the balancer gives."""
    out = {}
    for u in users:
        b.begin(lane, u)
        k = b.choose(lane, u, accounts)
        b.place(lane, u, k)
        out[u] = k
    return out


def test_one_user_three_accounts_takes_first():
    b = Balancer()
    assert _assign(b, ["u1"], ["a", "b", "c"]) == {"u1": "a"}


def test_three_users_three_accounts_each_own_account():
    b = Balancer()
    got = _assign(b, ["u1", "u2", "u3"], ["a", "b", "c"])
    assert sorted(got.values()) == ["a", "b", "c"]


def test_five_users_two_accounts_shared_evenly():
    b = Balancer()
    got = _assign(b, [f"u{i}" for i in range(5)], ["a", "b"])
    c = Counter(got.values())
    assert sorted(c.values()) == [2, 3]
    assert b.summary("flow", 2)["mode"] == "shared"


def test_sticky_across_jobs():
    b = Balancer()
    _assign(b, ["u1", "u2"], ["a", "b"])
    # u2's next job stays on b, u1's stays on a.
    assert b.choose("flow", "u2", ["a", "b"]) == "b"
    assert b.choose("flow", "u1", ["a", "b"]) == "a"


def test_dead_account_moves_user_and_new_account_takes_load():
    b = Balancer()
    got = _assign(b, ["u1", "u2", "u3"], ["a", "b", "c"])
    dead = got["u2"]
    alive = [k for k in ["a", "b", "c"] if k != dead]
    new = b.choose("flow", "u2", alive)
    assert new in alive
    b.place("flow", "u2", new)
    # Account comes back: u2 moves to it again (it has no other user).
    assert b.choose("flow", "u2", ["a", "b", "c"]) == dead


def test_shared_user_moves_when_free_account_appears():
    b = Balancer()
    _assign(b, ["u1", "u2"], ["a"])
    assert b.choose("flow", "u2", ["a", "b"]) == "b"


def test_idle_user_released_after_window():
    clk = Clock()
    b = Balancer(idle_release_s=60, clock=clk)
    _assign(b, ["u1"], ["a", "b"])
    b.release("flow", "u1", "a")
    b.end("flow", "u1")
    assert b.active_users("flow") == ["u1"]
    clk.t += 61
    assert b.active_users("flow") == []
    # u1 gone → u2 can take a (first in order) for itself.
    assert _assign(b, ["u2"], ["a", "b"]) == {"u2": "a"}


def test_least_jobs_tiebreak_when_shared():
    b = Balancer()
    _assign(b, ["u1", "u2"], ["a", "b"])
    b.place("flow", "u1", "a")  # u1 piles a second job on a
    b.begin("flow", "u3")
    assert b.choose("flow", "u3", ["a", "b"]) == "b"


def test_lanes_are_independent():
    b = Balancer()
    _assign(b, ["u1"], ["a", "b"], lane="flow")
    assert _assign(b, ["u2"], ["a", "b"], lane="music") == {"u2": "a"}


# ── pool + worker integration ─────────────────────────────────────────────
class _WS:
    async def send(self, raw):
        pass


def _connect(email, inst):
    client = account_pool.attach(_WS(), inst, "0.1.15")
    client._user_info = {"email": email}
    account_pool.note_identity(client)
    return client


@pytest.fixture(autouse=True)
def _pool(tmp_path):
    account_pool._state_path = tmp_path / "accounts.json"
    account_pool._reset_for_tests()
    yield
    account_pool._reset_for_tests()
    account_pool._state_path = None


async def _job(uid, handler, log):
    tok = current_user_id.set(uid)
    account_pool.balancer.begin("flow", f"u{uid}")
    try:
        res, err = await processor._run_on_accounts(handler, "gen_image", {"prompt": "p"})
        log.append((uid, res.get("flow_account"), err))
    finally:
        account_pool.balancer.end("flow", f"u{uid}")
        current_user_id.reset(tok)


def _run_parallel(uids, accounts, delay=0.05):
    for i, e in enumerate(accounts):
        _connect(e, f"inst-{i:016d}")
    running = Counter()
    peak = Counter()

    async def handler(params):
        who = flow_client.user_info["email"]
        running[who] += 1
        peak[who] = max(peak[who], running[who])
        await asyncio.sleep(delay)
        running[who] -= 1
        return {"media_ids": []}, None

    log = []

    async def main():
        await asyncio.gather(*[_job(u, handler, log) for u in uids])

    asyncio.run(main())
    return log, peak


def test_three_users_run_in_parallel_on_three_accounts():
    log, peak = _run_parallel([1, 2, 3], ["a@x.test", "b@x.test", "c@x.test"])
    assert sorted(a for _, a, _ in log) == ["a@x.test", "b@x.test", "c@x.test"]
    assert max(peak.values()) == 1


def test_five_users_two_accounts_never_parallel_on_one_account():
    log, peak = _run_parallel([1, 2, 3, 4, 5], ["a@x.test", "b@x.test"])
    c = Counter(a for _, a, _ in log)
    assert sorted(c.values()) == [2, 3]
    assert max(peak.values()) == 1  # sequential inside one account


def test_manual_choice_still_wins():
    a = _connect("a@x.test", "inst-AAAAAAAAAAAAAAAA")
    _connect("b@x.test", "inst-BBBBBBBBBBBBBBBB")
    tok = current_user_id.set(7)
    try:
        account_pool.balancer.begin("flow", "u9")
        account_pool.balancer.place("flow", "u9", "a@x.test")  # someone else on a
        account_pool.select("a@x.test")
        assert account_pool.pick_client("flow") is a
    finally:
        current_user_id.reset(tok)


def test_lost_extension_moves_job_to_another_account():
    a = _connect("a@x.test", "inst-AAAAAAAAAAAAAAAA")
    _connect("b@x.test", "inst-BBBBBBBBBBBBBBBB")
    seen = []

    async def handler(params):
        who = flow_client.user_info["email"]
        seen.append(who)
        if who == "a@x.test":
            return {}, "extension_disconnected"
        return {"media_ids": []}, None

    res, err = asyncio.run(processor._run_on_accounts(handler, "gen_image", {"prompt": "p"}))
    assert err is None and seen == ["a@x.test", "b@x.test"]
    assert res["account_switches"][0]["from"] == "a@x.test"
    assert a is not None


def test_accounts_api_shows_who_is_served(client):
    _connect("a@x.test", "inst-AAAAAAAAAAAAAAAA")
    _connect("b@x.test", "inst-BBBBBBBBBBBBBBBB")
    account_pool.balancer.begin("flow", "u5")
    account_pool.balancer.place("flow", "u5", "b@x.test")
    body = client.get("/api/accounts").json()
    rows = {r["key"]: r for r in body["accounts"]}
    assert rows["b@x.test"]["serving"]["jobs"] == 1
    assert rows["b@x.test"]["serving"]["users"][0]["user"] == "u5"
    assert rows["a@x.test"]["serving"]["users"] == []
    assert body["balance"]["active_users"] == 1
