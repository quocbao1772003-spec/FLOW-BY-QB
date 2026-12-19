"""Many Google Flow accounts at once, with automatic switching.

Each Chrome profile that runs the Flowboard Bridge extension is one Google
Flow account. Before this module the agent accepted exactly one profile and
refused the rest; now every profile connects and is kept as its own
``FlowClient`` (one bridge = one account), and the pool decides which one a
call goes through:

1. a pin set for the current job (``pool.pin(client)``) — a generation job
   stays on one account from project creation to the last poll;
2. the account the user selected, if it is connected and not out of quota;
3. otherwise the first connected account that still has quota (in the
   user's saved order), then any connected account.

When a job fails with the daily-quota error (the extension only reports it
after it has already tried every image model on that account) the worker
calls ``mark_exhausted`` and re-runs the job on ``next_account``.

The module-level ``flow_client`` (see flow_client.py) is a proxy that forwards
everything to ``pool.current()``, so existing code keeps working unchanged.

Persistent bits (selected account, auto-rotate switch, saved order, quota
state) live in ``storage/accounts.json``. No tokens or passwords are stored:
each account stays signed in inside its own Chrome profile.
"""
from __future__ import annotations

import contextlib
import contextvars
import json
import logging
import threading
import time
from datetime import datetime, timedelta
from typing import Any, Iterable, Iterator, Optional

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None  # type: ignore[assignment]

logger = logging.getLogger(__name__)

# A spent account is re-tried after this long even before the daily reset —
# a refusal costs nothing, and Google's reset time isn't documented.
RECHECK_AFTER_S = 30 * 60
# Google Flow's daily quota appears to roll over at midnight Pacific time.
_RESET_TZ = "America/Los_Angeles"

# Owner 11/12 tối: một người dùng chạy tối đa N luồng Flow song song, mỗi luồng
# giữ 1 tài khoản riêng. Worker đặt ``lane_slot`` (0..N-1) cho job; với balancer
# mỗi luồng là một "người dùng" riêng ("u5", "u5#1", "u5#2") nên 3 luồng tự rải
# ra 3 tài khoản khác nhau. Giãn 30–60 s vẫn tính theo từng tài khoản (processor).
lane_slot: contextvars.ContextVar[int] = contextvars.ContextVar("flowboard_lane_slot", default=0)
# Tài khoản không dùng cho luồng Flow (khớp một phần email). Luồng 0 vẫn dùng
# được khi không còn tài khoản nào khác (giữ hành vi cũ: job không tự fail).
DEFAULT_LANE_EXCLUDE = "john.smith,ngocanh"


def lane_exclude_patterns() -> list[str]:
    import os

    raw = os.environ.get("FLOWBOARD_FLOW_LANE_EXCLUDE", DEFAULT_LANE_EXCLUDE)
    return [p.strip().lower() for p in raw.split(",") if p.strip()]


def _next_reset(now: Optional[float] = None) -> float:
    now = time.time() if now is None else now
    try:
        tz = ZoneInfo(_RESET_TZ) if ZoneInfo else None
    except Exception:  # noqa: BLE001
        tz = None
    if tz is None:
        return now + 24 * 3600
    local = datetime.fromtimestamp(now, tz)
    midnight = (local + timedelta(days=1)).replace(hour=0, minute=5, second=0, microsecond=0)
    return midnight.timestamp()


def is_quota_error(err: Any) -> bool:
    s = str(err or "").upper()
    return "QUOTA" in s or "RESOURCE_EXHAUSTED" in s


# Owner 10/12: Google "BOQ_PUBLIC_ERROR_UNUSUAL_ACTIVITY" (tạo dồn dập) chỉ chặn tạm
# -> cho tài khoản nghỉ 30 phút rồi tự chạy lại yêu cầu bằng tài khoản khác.
UNUSUAL_HOLD_S = 30 * 60


def is_unusual_activity_error(err: Any) -> bool:
    return "UNUSUAL_ACTIVITY" in str(err or "").upper()


class AccountPool:
    def __init__(self, state_path=None) -> None:
        from flowboard.services.flow_client import FlowClient

        self._FlowClient = FlowClient
        self._lock = threading.RLock()
        # instance_id -> FlowClient (kept after disconnect so a reconnect of
        # the same profile resumes, and so its label stays in the list)
        self._clients: dict[str, Any] = {}
        self._connected_order: list[str] = []
        # Used when nothing is connected; keeps the old single-client
        # behaviour (tests poke attributes on it through the proxy).
        self._idle = FlowClient()
        self._pinned: contextvars.ContextVar[Optional[Any]] = contextvars.ContextVar(
            "flowboard_pinned_account", default=None
        )
        self._state_path = state_path
        self._music: dict[str, dict] = {}  # email -> last seen Flow Music credits/session
        # Spreads concurrent Flowboard users over the accounts (account_balance.py)
        from flowboard.services.account_balance import Balancer

        self.balancer = Balancer()
        self._acct_locks: dict[tuple[str, str], Any] = {}
        self._state: dict[str, Any] = {
            "auto_rotate": True,
            "selected": None,        # account key the user picked
            "order": [],             # account keys in preferred order
            "exhausted": {},         # key -> {"at": ts, "until": ts, "reason": str}
            "labels": {},            # instance_id -> last known email
            "primary": None,         # first account ever seen (owns legacy projects)
            "events": [],            # recent automatic switches, newest last
            "users": {},             # Flowboard user id -> {"selected", "auto_rotate"}
            "model_out": {},         # "key|MODEL" -> {"at", "until", "reason"} (NB3-only quota)
            "nb3_split": False,      # old whole-account NB3 quota marks moved to model_out
            "disabled": {},          # key -> {"at", "reason"}: admin turned the account off
        }
        self._load()
        self._split_nb3_marks()

    # ── persistence ───────────────────────────────────────────────────────
    def _path(self):
        if self._state_path is not None:
            return self._state_path
        from flowboard.config import STORAGE_DIR

        return STORAGE_DIR / "accounts.json"

    def _load(self) -> None:
        try:
            p = self._path()
            if p.is_file():
                data = json.loads(p.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    for k in self._state:
                        if k in data:
                            self._state[k] = data[k]
        except Exception as exc:  # noqa: BLE001
            logger.warning("accounts.json unreadable, starting fresh: %s", exc)

    def _split_nb3_marks(self) -> None:
        """Owner 11/12, once: daily-quota marks written before the NB3 / NB2.1 split
        become NB3-only marks, so those accounts keep serving jobs on NB2.1."""
        if self._state.get("nb3_split"):
            return
        ex = self._state.get("exhausted") or {}
        mo = self._state.setdefault("model_out", {})
        for key in [k for k, v in ex.items()
                    if isinstance(v, dict) and v.get("kind") != "blocked"
                    and is_quota_error(v.get("reason")) and not str(k).startswith("music:")]:
            mo[f"{key}|NANO_BANANA_3"] = ex.pop(key)
        self._state["nb3_split"] = True
        self._save()

    def _save(self) -> None:
        try:
            p = self._path()
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.with_suffix(".tmp")
            tmp.write_text(json.dumps(self._state, indent=2, ensure_ascii=False), encoding="utf-8")
            tmp.replace(p)
        except Exception as exc:  # noqa: BLE001
            logger.warning("could not save accounts.json: %s", exc)

    # ── Flowboard users (server mode) ─────────────────────────────────────
    # Each Chrome profile is paired with one Flowboard user. Default
    # ("shared" pool, Owner 01/12/2026): every connected account is used by
    # everyone — admins' accounts are the base (tried first), staff accounts
    # are merged in. FLOWBOARD_ACCOUNT_POOL=per_user restores the old rule
    # (a user's jobs only run on that user's own accounts).
    @staticmethod
    def _uid() -> Optional[int]:
        from flowboard.services.users import current_user_id

        return current_user_id.get()

    def _prefs(self) -> dict:
        uid = self._uid()
        if uid is None:
            return self._state
        return self._state.setdefault("users", {}).setdefault(
            str(uid), {"selected": None, "auto_rotate": True}
        )

    @staticmethod
    def owner_of(client: Any) -> Optional[int]:
        return getattr(client, "_owner_user_id", None)

    @staticmethod
    def shared() -> bool:
        import os

        return os.environ.get("FLOWBOARD_ACCOUNT_POOL", "shared").strip().lower() != "per_user"

    def _visible(self, client: Any) -> bool:
        if self.shared():
            return True
        uid = self._uid()
        return uid is None or self.owner_of(client) == uid

    def _admin_owned(self, client: Any) -> bool:
        """Base of the shared pool = accounts paired by an admin (or by
        nobody, i.e. local / open mode)."""
        owner = self.owner_of(client)
        if owner is None:
            return True
        try:
            from flowboard.services.users import get_user

            u = get_user(owner)
        except Exception:  # noqa: BLE001
            return False
        return bool(u and u.role == "admin")

    # ── identity ──────────────────────────────────────────────────────────
    def key_of(self, client: Any) -> str:
        """Account key = Google email, or the last email this Chrome profile
        reported (the extension replays it a moment after reconnecting)."""
        info = getattr(client, "user_info", None) or {}
        email = info.get("email") if isinstance(info, dict) else None
        if email:
            return str(email).lower()
        inst = getattr(client, "_extension_instance", None)
        if inst and self._state["labels"].get(inst):
            return self._state["labels"][inst]
        return f"profile:{inst}" if inst else "profile:unknown"

    def note_identity(self, client: Any) -> None:
        """Called after a bridge reports its Google account."""
        key = self.key_of(client)
        if key.startswith("profile:"):
            return
        with self._lock:
            inst = getattr(client, "_extension_instance", None)
            changed = False
            if inst and self._state["labels"].get(inst) != key:
                self._state["labels"][inst] = key
                changed = True
            if key not in self._state["order"]:
                self._state["order"].append(key)
                changed = True
            if not self._state.get("primary"):
                self._state["primary"] = key
                changed = True
            if changed:
                self._save()

    @property
    def primary(self) -> Optional[str]:
        return self._state.get("primary")

    # ── bridge lifecycle (called by ws_server) ────────────────────────────
    def attach(self, ws: Any, instance_id: str, version: Optional[str],
               owner_user_id: Optional[int] = None) -> Any:
        with self._lock:
            client = self._clients.get(instance_id)
            if client is None:
                client = self._FlowClient()
                self._clients[instance_id] = client
            elif client.connected and not client.owns_extension(ws):
                # Same profile reconnecting (service worker restart): the new
                # socket replaces the old one; in-flight calls on the old
                # socket fail and are retried by their callers.
                client.clear_extension()
            client._extension_instance = instance_id
            client._owner_user_id = owner_user_id
            if not client.set_extension(ws, instance_id=instance_id, version=version):
                return None
            if instance_id in self._connected_order:
                self._connected_order.remove(instance_id)
            self._connected_order.append(instance_id)
            return client

    def client_for_ws(self, ws: Any) -> Optional[Any]:
        with self._lock:
            for c in self._clients.values():
                if c.owns_extension(ws):
                    return c
        return None

    def detach(self, ws: Any) -> None:
        with self._lock:
            for inst, c in self._clients.items():
                if c.owns_extension(ws):
                    c.clear_extension(ws)
                    if inst in self._connected_order:
                        self._connected_order.remove(inst)
                    return

    def resolve_callback(self, payload: dict, secret: Optional[str]) -> Optional[bool]:
        """Route an extension HTTP callback to the bridge that issued the
        request. None = secret matched no bridge (401)."""
        import hmac

        if not secret:
            return None
        with self._lock:
            clients = [c for c in self._clients.values() if c.connected] or [self._idle]
        owner = None
        for c in clients:
            if hmac.compare_digest(secret, c.callback_secret):
                owner = c
                break
        if owner is None:
            return None
        return owner.resolve_callback(payload)

    # ── selection ─────────────────────────────────────────────────────────
    def connected_clients(self, include_disabled: bool = False) -> list[Any]:
        with self._lock:
            out = [self._clients[i] for i in self._connected_order
                   if i in self._clients and self._clients[i].connected
                   and self._visible(self._clients[i])]
        if not include_disabled:
            out = [c for c in out if not self.is_disabled(self.key_of(c))]
        order = self._state.get("order") or []

        shared = self.shared()

        def rank(c):
            k = self.key_of(c)
            # Profiles that haven't told us their Google account yet go last;
            # in the shared pool the admin's accounts come first (the base).
            base = 0 if (not shared or self._admin_owned(c)) else 1
            return (not self.identified(c), base, order.index(k) if k in order else len(order))

        return sorted(out, key=rank)

    def identified(self, client: Any) -> bool:
        return not self.key_of(client).startswith("profile:")

    def _exhausted(self, key: str, now: Optional[float] = None) -> Optional[dict]:
        now = time.time() if now is None else now
        info = (self._state.get("exhausted") or {}).get(key)
        if not info:
            return None
        if now >= float(info.get("until") or 0):
            return None
        return info

    def is_available(self, client: Any, now: Optional[float] = None) -> bool:
        # ``healthy`` (19/12/2026): a bridge that just timed out / lost its
        # socket repeatedly is skipped for a few minutes instead of being
        # re-picked on every call. Clients without the attribute count healthy.
        return (client.connected and getattr(client, "healthy", True)
                and self._exhausted(self.key_of(client), now) is None)

    def _select(self, exclude: tuple = ()) -> Optional[Any]:
        now = time.time()
        conn = [c for c in self.connected_clients() if self.key_of(c) not in exclude]
        if not conn:
            return None
        # A profile whose Google account is unknown (no Flow project tab open
        # yet) is only used when nothing else is connected.
        known = [c for c in conn if self.identified(c)]
        if known:
            conn = known
        prefs = self._prefs()
        sel = prefs.get("selected")
        chosen = next((c for c in conn if self.key_of(c) == sel), None)
        if chosen is not None and (not prefs.get("auto_rotate", True) or self.is_available(chosen, now)):
            return chosen
        if not prefs.get("auto_rotate", True):
            return chosen or conn[0]
        fresh = [c for c in conn if self.is_available(c, now)]
        if fresh:
            return fresh[0]
        # Everyone is spent: retry the one that was marked longest ago, once
        # the recheck window has passed (a refusal costs nothing).
        def at(c):
            return float((self._state["exhausted"].get(self.key_of(c)) or {}).get("at") or 0)

        oldest = min(conn, key=at)
        if now - at(oldest) >= RECHECK_AFTER_S:
            return oldest
        return None if exclude else (chosen or oldest)

    def current(self) -> Any:
        pinned = self._pinned.get()
        if pinned is not None:
            return pinned
        return self._select() or self._idle

    def next_account(self, exclude: set[str]) -> Optional[Any]:
        """A connected account not in ``exclude`` that still has quota."""
        if not self._prefs().get("auto_rotate", True):
            return None
        now = time.time()
        for c in self.connected_clients():
            k = self.key_of(c)
            if k in exclude or not self.identified(c):
                continue
            if self.is_available(c, now):
                return c
            info = self._state["exhausted"].get(k) or {}
            if now - float(info.get("at") or 0) >= RECHECK_AFTER_S:
                return c
        return None

    def client_for_key(self, key: Optional[str]) -> Optional[Any]:
        if not key:
            return None
        for c in self.connected_clients(include_disabled=True):
            if self.key_of(c) == key.lower():
                return c
        return None

    async def ask_identities(self) -> int:
        """Ask every connected profile that hasn't reported its Google
        account to read it again from its Flow tab."""
        n = 0
        for c in self.connected_clients():
            if not self.identified(c):
                if await c.notify({"type": "please_resend_userinfo"}):
                    n += 1
        return n

    @contextlib.contextmanager
    def pin(self, client: Any) -> Iterator[Any]:
        token = self._pinned.set(client)
        try:
            yield client
        finally:
            self._pinned.reset(token)

    # ── spreading users over accounts (Owner 01/12/2026) ──────────────────
    @classmethod
    def lane_user(cls) -> str:
        uid = cls._uid()
        base = f"u{uid}" if uid is not None else "local"
        slot = lane_slot.get()
        return f"{base}#{slot}" if slot else base

    def account_lock(self, lane: str, key: str):
        """One job at a time per account and lane (parallel calls on one
        Google account get flagged UNUSUAL_ACTIVITY)."""
        import asyncio

        with self._lock:
            lk = self._acct_locks.get((lane, key))
            if lk is None:
                lk = self._acct_locks[(lane, key)] = asyncio.Lock()
            return lk

    def pick_client(self, lane: str, clients: Optional[list] = None, *,
                    exclude: Iterable[str] = (), rotating: bool = False) -> Optional[Any]:
        """Account for the current user's next job in ``lane``.

        ``clients`` given (music / video tab lanes): spread among those.
        Otherwise (Flow image/video API): a manual choice ("Ưu tiên dùng") is
        honoured as before; with automatic mode the user gets the available
        account the fewest other active users are on (see account_balance).
        ``rotating``: re-pick after a failure (quota / lost extension) —
        respects the auto-switch setting and the recheck window."""
        ex = {k.lower() for k in exclude}
        if clients is None:
            conn = [c for c in self.connected_clients() if self.key_of(c) not in ex]
            if lane == "flow":
                pats = lane_exclude_patterns()
                kept = [c for c in conn if not any(p in self.key_of(c) for p in pats)]
                # Extra lanes never use the excluded accounts; lane 0 falls back to
                # them only when nothing else is connected.
                if kept or lane_slot.get():
                    conn = kept
            known = [c for c in conn if self.identified(c)]
            if rotating:
                conn = known
            elif known:
                conn = known
            if not conn:
                return None
            prefs = self._prefs()
            auto = prefs.get("auto_rotate", True)
            now = time.time()
            if rotating and not auto:
                return None
            if not rotating:
                sel = prefs.get("selected")
                chosen = next((c for c in conn if self.key_of(c) == sel), None)
                if chosen is not None and (not auto or self.is_available(chosen, now)):
                    return chosen
                if not auto:
                    return chosen or conn[0]
            fresh = [c for c in conn if self.is_available(c, now)]
            if not fresh:
                if rotating:
                    fresh = [c for c in conn if now - float(
                        (self._state["exhausted"].get(self.key_of(c)) or {}).get("at") or 0) >= RECHECK_AFTER_S]
                else:
                    return self._select(exclude=tuple(ex))
            clients = fresh
        else:
            clients = [c for c in clients if self.key_of(c) not in ex]
        if not clients:
            return None
        keys = [self.key_of(c) for c in clients]
        k = self.balancer.choose(lane, self.lane_user(), keys)
        return clients[keys.index(k)] if k in keys else clients[0]

    @contextlib.contextmanager
    def hold(self, lane: str, client: Any) -> Iterator[Any]:
        """Book the current user's job on ``client`` (shown on the accounts
        page, counted when spreading the next users)."""
        user, key = self.lane_user(), self.key_of(client)
        self.balancer.place(lane, user, key)
        try:
            yield client
        finally:
            self.balancer.release(lane, user, key)

    def mark_running(self, lane: str, client: Any) -> None:
        self.balancer.start(lane, self.lane_user(), self.key_of(client))

    # ── state changes ─────────────────────────────────────────────────────
    def mark_exhausted(self, client: Any, reason: str = "") -> None:
        key = self.key_of(client)
        now = time.time()
        with self._lock:
            self._state.setdefault("exhausted", {})[key] = {
                "at": now, "until": _next_reset(now), "reason": str(reason)[:200],
            }
            self._save()
        logger.info("account %s marked out of quota until reset", key)

    # Owner 11/12: NB3 has its own daily quota. An account out of NB3 only is
    # NOT exhausted: jobs run there on Nano Banana 2.1 until the daily reset.
    def mark_model_out(self, client: Any, model: str, reason: str = "") -> None:
        key = self.key_of(client)
        now = time.time()
        with self._lock:
            self._state.setdefault("model_out", {})[f"{key}|{model}"] = {
                "at": now, "until": _next_reset(now), "reason": str(reason)[:200],
            }
            self._save()
        logger.info("account %s out of %s quota until reset", key, model)

    def _nb3_out_info(self, key: str, now: float) -> Optional[dict]:
        for k, info in (self._state.get("model_out") or {}).items():
            if k.split("|", 1)[0] == key and "BANANA_3" in k.upper() and now < float((info or {}).get("until") or 0):
                return info
        return None

    def model_out(self, client: Any, model: str) -> bool:
        info = (self._state.get("model_out") or {}).get(f"{self.key_of(client)}|{model}")
        return bool(info) and time.time() < float(info.get("until") or 0)

    def mark_blocked(self, client: Any, reason: str = "", hold_s: float = UNUSUAL_HOLD_S) -> None:
        """Tạm nghỉ ``hold_s`` giây (Google chặn UNUSUAL_ACTIVITY), không phải hết lượt ngày."""
        key = self.key_of(client)
        now = time.time()
        with self._lock:
            self._state.setdefault("exhausted", {})[key] = {
                "at": now, "until": now + hold_s, "reason": str(reason)[:200], "kind": "blocked",
            }
            self._save()
        logger.info("account %s blocked by Google (unusual activity) for %ds", key, int(hold_s))

    def soonest_reopen(self) -> Optional[float]:
        """Giờ sớm nhất một tài khoản đang kết nối có lượt / hết bị chặn (None = có tài khoản rảnh)."""
        now = time.time()
        untils = []
        for c in self.connected_clients():
            if not self.identified(c):
                continue
            ex = self._exhausted(self.key_of(c), now)
            if ex is None:
                return None
            untils.append(float(ex.get("until") or 0))
        return min(untils) if untils else None

    def mark_exhausted_key(self, key: str, reason: str = "", hold_s: float = 6 * 3600) -> None:
        """Like mark_exhausted but for a service key (``music:<email>``) with a
        fixed hold, so running out of music credits never blocks image jobs."""
        now = time.time()
        with self._lock:
            self._state.setdefault("exhausted", {})[key] = {
                "at": now, "until": now + hold_s, "reason": str(reason)[:200],
            }
            self._save()

    def note_music(self, key: str, *, credits: Any = None, session_ok: Optional[bool] = None) -> None:
        """Remember the last Flow Music credits / login state seen for an account."""
        row = self._music.setdefault(key, {})
        if credits is not None:
            row["credits_remaining"] = credits
        if session_ok is not None:
            row["session_ok"] = session_ok
        row["at"] = time.time()

    def music_snapshot(self, busy_fn=None) -> list[dict]:
        now = time.time()
        out = []
        for key in {self.key_of(c) for c in self.connected_clients() if self._visible(c)}:
            if key.startswith("profile:"):
                continue
            mk = "music:" + key
            ex = self._exhausted(mk, now)
            row = self._music.get(key, {})
            out.append({
                "email": key,
                "credits_remaining": row.get("credits_remaining"),
                "session_ok": row.get("session_ok"),
                "busy": bool(busy_fn(mk)) if busy_fn else False,
                "exhausted_until": (ex or {}).get("until"),
                "checked_at": row.get("at"),
            })
        return sorted(out, key=lambda r: r["email"])

    def record_switch(self, from_key: str, to_key: str, reason: str = "") -> None:
        with self._lock:
            ev = self._state.setdefault("events", [])
            ev.append({"at": time.time(), "from": from_key, "to": to_key, "reason": str(reason)[:160]})
            del ev[:-50]
            self._save()

    def clear_exhausted(self, key: Optional[str] = None) -> None:
        with self._lock:
            if key is None:
                self._state["exhausted"] = {}
            else:
                self._state.setdefault("exhausted", {}).pop(key.lower(), None)
            self._save()

    def select(self, key: Optional[str]) -> None:
        with self._lock:
            self._prefs()["selected"] = key.lower() if key else None
            self._save()

    # ── admin on/off switch per account (11/12) ───────────────────────────
    def is_disabled(self, key: Optional[str]) -> bool:
        return bool(key) and key.lower() in (self._state.get("disabled") or {})

    def set_disabled(self, key: str, disabled: bool, reason: str = "") -> None:
        key = (key or "").strip().lower()
        if not key:
            return
        with self._lock:
            d = self._state.setdefault("disabled", {})
            if disabled:
                d[key] = {"at": time.time(), "reason": str(reason)[:200]}
                for p in [self._state, *(self._state.get("users") or {}).values()]:
                    if isinstance(p, dict) and p.get("selected") == key:
                        p["selected"] = None  # a forced choice must not pin a disabled account
            else:
                d.pop(key, None)
            self._save()
        logger.info("account %s %s (%s)", key, "disabled" if disabled else "enabled", reason[:80])

    def disabled_keys(self) -> dict:
        return dict(self._state.get("disabled") or {})

    def set_auto_rotate(self, on: bool) -> None:
        with self._lock:
            self._prefs()["auto_rotate"] = bool(on)
            self._save()

    def set_order(self, keys: list[str]) -> None:
        with self._lock:
            keys = [k.lower() for k in keys if isinstance(k, str) and k]
            rest = [k for k in self._state.get("order", []) if k not in keys]
            self._state["order"] = keys + rest
            self._save()

    @property
    def auto_rotate(self) -> bool:
        return bool(self._prefs().get("auto_rotate", True))

    # ── reporting ─────────────────────────────────────────────────────────
    def snapshot(self, all_users: bool = False) -> dict:
        """Accounts the current Flowboard user can use (``all_users``: every
        paired profile, for the admin overview)."""
        now = time.time()
        prefs = self._prefs()
        current = self.current()
        cur_key = self.key_of(current) if current is not self._idle else None
        rows: dict[str, dict] = {}
        with self._lock:
            clients = dict(self._clients)
        for inst, c in clients.items():
            if not all_users and not self._visible(c):
                continue
            key = self.key_of(c)
            ex = self._exhausted(key, now)
            row = rows.get(key)
            if row is not None and row["connected"] and not c.connected:
                continue
            stats = c.ws_stats
            rows[key] = {
                "key": key,
                "email": (c.user_info or {}).get("email") or (None if key.startswith("profile:") else key),
                "name": (c.user_info or {}).get("name"),
                "picture": (c.user_info or {}).get("picture"),
                "connected": c.connected,
                "identified": not key.startswith("profile:"),
                "instance": inst[:8],
                "active": key == cur_key,
                "selected": key == prefs.get("selected"),
                "owner_user_id": self.owner_of(c),
                "primary": key == self._state.get("primary"),
                "exhausted": bool(ex),
                "exhausted_reason": (ex or {}).get("reason"),
                "exhausted_until": (ex or {}).get("until"),
                "requests": stats.get("request_count", 0),
                "failed": stats.get("failed_count", 0),
                "last_error": stats.get("last_error"),
                "healthy": c.healthy,
                "unhealthy_until": c.unhealthy_until,
                "health_reason": c.health_reason,
                "extension_version": stats.get("extension_version"),
                "disabled": self.is_disabled(key),
                "disabled_reason": ((self._state.get("disabled") or {}).get(key) or {}).get("reason"),
                # Owner 12/12: "còn lượt" phải tính riêng NB3 (photoset chỉ NB3).
                "nb3_out": bool(self._nb3_out_info(key, now)),
                "nb3_until": (self._nb3_out_info(key, now) or {}).get("until"),
            }
        order = self._state.get("order") or []
        listed = sorted(rows.values(), key=lambda r: (not r["connected"],
                                                     order.index(r["key"]) if r["key"] in order else 999))
        mine = set(rows)
        events = [e for e in reversed(self._state.get("events") or [])
                  if all_users or e.get("from") in mine or e.get("to") in mine]
        try:
            from flowboard.services.users import get_user

            for r in listed:
                u = get_user(r["owner_user_id"]) if r.get("owner_user_id") is not None else None
                r["owner_name"] = (u.display_name or u.username) if u else None
                r["base"] = (u is None) or u.role == "admin"
        except Exception:  # noqa: BLE001
            pass
        names: dict[str, str] = {}

        def who(u: str) -> str:
            if u not in names:
                base, _, slot = u.partition("#")
                label = "Local" if base == "local" else base
                if base.startswith("u") and base[1:].isdigit():
                    try:
                        from flowboard.services.users import get_user

                        usr = get_user(int(base[1:]))
                        if usr:
                            label = usr.display_name or usr.username
                    except Exception:  # noqa: BLE001
                        pass
                names[u] = f"{label} (luồng {int(slot) + 1})" if slot.isdigit() else label
            return names[u]

        for r in listed:
            view = self.balancer.account_view(r["key"])
            for x in view["users"]:
                x["name"] = who(x["user"])
                x["me"] = x["user"].partition("#")[0] == self.lane_user().partition("#")[0]
            r["serving"] = view
        n_ok = len([c for c in self.connected_clients() if self.identified(c) and self.is_available(c, now)])
        return {
            "balance": self.balancer.summary("flow", n_ok),
            "shared_pool": self.shared(),
            "auto_rotate": self.auto_rotate,
            "selected": prefs.get("selected"),
            "active": cur_key,
            "primary": self._state.get("primary"),
            "accounts": listed,
            "events": events[:20],
        }

    # test helper
    def _reset_for_tests(self) -> None:
        with self._lock:
            self._clients.clear()
            self._connected_order.clear()
            self._state.update({"auto_rotate": True, "selected": None, "order": [],
                                "exhausted": {}, "labels": {}, "primary": None, "events": [],
                                "users": {}, "model_out": {}})
            self._acct_locks.clear()
        self.balancer.reset()


class FlowClientProxy:
    """Stand-in for the old ``flow_client`` singleton: every attribute read
    or write goes to the account the pool currently routes to."""

    __slots__ = ("_pool",)

    def __init__(self, pool: AccountPool) -> None:
        object.__setattr__(self, "_pool", pool)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._pool.current(), name)

    def __setattr__(self, name: str, value: Any) -> None:
        setattr(self._pool.current(), name, value)

    def __repr__(self) -> str:  # pragma: no cover
        return f"<FlowClientProxy current={self._pool.key_of(self._pool.current())}>"
