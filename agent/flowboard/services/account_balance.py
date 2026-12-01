"""Spread the people who are generating right now over the Google Flow accounts.

Owner 01/12/2026: "hệ thống nhận diện xem có bao nhiêu người dùng đang chạy
rồi chia đều về từng tài khoản, chứ không tạo ảnh chung trên cùng 1 tài
khoản. Nếu số người nhiều hơn số tài khoản thì mới dùng chung."

Before this module every job asked the pool for "the first account that still
has quota" — the admin's account — so every staff member's jobs piled onto
that one Google account while the others sat idle.

Rules (pure logic, no I/O, so it is easy to unit-test):

* An *active user* is a Flowboard user with a job queued or running in a lane,
  or whose last job ended less than ``idle_release_s`` ago (so a person who
  clicks "generate" every few seconds keeps their account).
* Each active user is bound to one account per lane ("flow" = image/Veo jobs
  through the Flow API, "music" = Flow Music tab, "video_ui" = Flow video tab).
  The binding is sticky: the same person keeps the same account (refs, Flow
  project) as long as that is fair.
* A new/unbound user goes to the available account with the fewest *other*
  active users, then the fewest jobs waiting on it, then the saved order
  (admin accounts first). With users <= accounts everyone gets their own
  account; only when there are more users than accounts do accounts get
  shared, and then evenly (least-loaded).
* A bound user is moved when their account is gone (offline, out of quota,
  excluded after an error) or when another account has strictly fewer other
  users on it (e.g. a second account just came online).

The worker additionally runs at most one job at a time per account and lane
(Google flagged UNUSUAL_ACTIVITY when several edit_image calls hit one account
at once); parallelism only happens across different accounts.
"""
from __future__ import annotations

import threading
import time
from typing import Callable, Iterable, Optional

IDLE_RELEASE_S = 180.0

class Balancer:
    def __init__(self, idle_release_s: float = IDLE_RELEASE_S,
                 clock: Callable[[], float] = time.time) -> None:
        self.idle_release_s = idle_release_s
        self._clock = clock
        self._lock = threading.RLock()
        # (lane, user) -> {"account": key|None, "jobs": int, "last": ts}
        self._users: dict[tuple[str, str], dict] = {}
        # (lane, account) -> jobs placed on it (waiting for the account or running)
        self._acct_jobs: dict[tuple[str, str], int] = {}
        # (lane, account) -> users with a job running on it right now
        self._running: dict[tuple[str, str], list[str]] = {}

    # ── activity ──────────────────────────────────────────────────────────
    def begin(self, lane: str, user: str) -> None:
        """A job of ``user`` entered the queue."""
        with self._lock:
            row = self._users.setdefault((lane, user), {"account": None, "jobs": 0, "last": 0.0})
            row["jobs"] += 1
            row["last"] = self._clock()

    def end(self, lane: str, user: str) -> None:
        """A job of ``user`` left the queue (done, failed or canceled)."""
        with self._lock:
            row = self._users.get((lane, user))
            if row is None:
                return
            row["jobs"] = max(0, row["jobs"] - 1)
            row["last"] = self._clock()

    def _is_active(self, row: dict, now: float) -> bool:
        return row["jobs"] > 0 or (now - row["last"]) < self.idle_release_s

    def active_users(self, lane: str) -> list[str]:
        now = self._clock()
        with self._lock:
            return [u for (ln, u), r in self._users.items() if ln == lane and self._is_active(r, now)]

    def binding(self, lane: str, user: str) -> Optional[str]:
        row = self._users.get((lane, user))
        return row["account"] if row else None

    def users_on(self, lane: str, account: str, *, besides: Optional[str] = None) -> list[str]:
        now = self._clock()
        with self._lock:
            return [u for (ln, u), r in self._users.items()
                    if ln == lane and u != besides and r["account"] == account
                    and self._is_active(r, now)]

    def jobs_on(self, lane: str, account: str) -> int:
        return self._acct_jobs.get((lane, account), 0)

    # ── choice ────────────────────────────────────────────────────────────
    def choose(self, lane: str, user: str, available: Iterable[str],
               exclude: Iterable[str] = ()) -> Optional[str]:
        """Account for ``user``'s next job among ``available`` (already in the
        preferred order; ties keep that order). Does not change any state."""
        ex = set(exclude)
        avail = [k for k in available if k not in ex]
        if not avail:
            return None
        with self._lock:
            others = {k: len(self.users_on(lane, k, besides=user)) for k in avail}
            cur = self.binding(lane, user)
            if cur in others and others[cur] <= min(others.values()):
                return cur
            return min(avail, key=lambda k: (others[k], self.jobs_on(lane, k), avail.index(k)))

    # ── placement (job holds the account) ─────────────────────────────────
    def place(self, lane: str, user: str, account: str) -> None:
        with self._lock:
            row = self._users.setdefault((lane, user), {"account": None, "jobs": 0, "last": self._clock()})
            row["account"] = account
            row["last"] = self._clock()
            self._acct_jobs[(lane, account)] = self._acct_jobs.get((lane, account), 0) + 1

    def start(self, lane: str, user: str, account: str) -> None:
        with self._lock:
            self._running.setdefault((lane, account), []).append(user)

    def release(self, lane: str, user: str, account: str) -> None:
        with self._lock:
            n = self._acct_jobs.get((lane, account), 0) - 1
            if n > 0:
                self._acct_jobs[(lane, account)] = n
            else:
                self._acct_jobs.pop((lane, account), None)
            run = self._running.get((lane, account))
            if run and user in run:
                run.remove(user)
            row = self._users.get((lane, user))
            if row is not None:
                row["last"] = self._clock()

    # ── reporting ─────────────────────────────────────────────────────────
    def account_view(self, account: str) -> dict:
        """Who this account serves right now, per lane."""
        now = self._clock()
        out: dict = {"jobs": 0, "running": 0, "users": []}
        with self._lock:
            for (ln, acct), n in self._acct_jobs.items():
                if acct == account:
                    out["jobs"] += n
            for (ln, acct), us in self._running.items():
                if acct == account:
                    out["running"] += len(us)
            for (ln, u), r in self._users.items():
                if r["account"] == account and self._is_active(r, now):
                    out["users"].append({"user": u, "lane": ln, "jobs": r["jobs"],
                                         "running": u in self._running.get((ln, account), [])})
        out["users"].sort(key=lambda x: (x["lane"], x["user"]))
        return out

    def summary(self, lane: str, accounts: int) -> dict:
        users = len(self.active_users(lane))
        return {"active_users": users, "accounts": accounts,
                "mode": "shared" if users > accounts else "dedicated"}

    def reset(self) -> None:
        with self._lock:
            self._users.clear()
            self._acct_jobs.clear()
            self._running.clear()
