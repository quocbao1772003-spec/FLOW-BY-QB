"""Shared pool of official OpenAI API keys (Owner 01/12/2026).

* Keys added by an admin are the BASE and are tried first; keys added by
  staff are merged into the same pool. Every Flowboard user generates with
  the pool (board permissions are unchanged — only the keys are shared).
* A job that hits "no credit" / 401 / 403 / 429 on one key moves on to the
  next key. 401 + no-credit take the key out of rotation until it is
  re-tested or re-added; 429 cools the key down for a minute.
* Only ciphertext is stored (``secret_box``); the UI sees ``••••1234``,
  who added it and the status. Admin deletes any key, staff only their own.
"""
from __future__ import annotations

import hashlib
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlmodel import select

from flowboard.db import get_session
from flowboard.db.models import OpenAiKey
from flowboard.services import secret_box

RATE_LIMIT_COOLDOWN_S = 60
# Statuses that keep a key out of rotation until re-tested / re-added.
DEAD = {"invalid", "no_credit"}

def _now() -> datetime:
    return datetime.now(timezone.utc)

def _aware(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is not None and dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt

def _iso(dt: Optional[datetime]) -> Optional[str]:
    dt = _aware(dt)
    return dt.isoformat() if dt else None

def fingerprint(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()

def _user(uid: Optional[int]):
    if uid is None:
        return None
    from flowboard.services.users import get_user

    return get_user(uid)

def is_admin(uid: Optional[int]) -> bool:
    """Admins — and everyone in local / open mode (no Flowboard users)."""
    from flowboard.services import users

    if not users.auth_enabled():
        return True
    u = _user(uid)
    return bool(u and u.role == "admin")

def can_delete(row: OpenAiKey, uid: Optional[int]) -> bool:
    return is_admin(uid) or (uid is not None and row.added_by == uid)

def _label(uid: Optional[int]) -> Optional[str]:
    u = _user(uid)
    if u is None:
        return None if uid is None else f"#{uid}"
    return u.display_name or u.username

def view(row: OpenAiKey, viewer: Optional[int]) -> dict:
    until = _aware(row.disabled_until)
    return {
        "id": row.id,
        "masked": "••••" + row.hint if row.hint else "••••",
        "addedBy": _label(row.added_by),
        "addedByMe": viewer is not None and row.added_by == viewer,
        "base": row.is_base,
        "status": row.status,
        "statusDetail": row.status_detail,
        "coolingUntil": until.isoformat() if until and until > _now() else None,
        "models": list(row.models or []),
        "lastUsedAt": _iso(row.last_used_at),
        "lastTestAt": _iso(row.last_test_at),
        "createdAt": _iso(row.created_at),
        "canDelete": can_delete(row, viewer),
    }

def ordered(s) -> list[OpenAiKey]:
    """Rotation order: base (admin) keys first, then oldest first."""
    rows = s.exec(select(OpenAiKey)).all()
    return sorted(rows, key=lambda r: (not r.is_base, r.id or 0))

def add(uid: Optional[int], key: str) -> OpenAiKey:
    """Add a key (dedupe by fingerprint). Re-adding an existing key revives
    it (e.g. after topping up credit)."""
    key = key.strip()
    fp = fingerprint(key)
    with get_session() as s:
        row = s.exec(select(OpenAiKey).where(OpenAiKey.fingerprint == fp)).first()
        if row is None:
            row = OpenAiKey(ciphertext=secret_box.encrypt(key), hint=key[-4:], fingerprint=fp,
                            added_by=uid, is_base=is_admin(uid))
        else:
            row.status, row.status_detail, row.disabled_until = "untested", "", None
            if is_admin(uid):
                row.is_base = True
        s.add(row)
        s.commit()
        s.refresh(row)
        return row

def delete(key_id: int, uid: Optional[int]) -> bool:
    with get_session() as s:
        row = s.get(OpenAiKey, key_id)
        if row is None:
            return False
        if not can_delete(row, uid):
            raise PermissionError("Chỉ xoá được key do chính bạn thêm")
        s.delete(row)
        s.commit()
        return True

def get_plain(key_id: int) -> Optional[str]:
    with get_session() as s:
        row = s.get(OpenAiKey, key_id)
        token = row.ciphertext if row else None
    return secret_box.decrypt(token) if token else None

def usable() -> list[tuple[int, str]]:
    """(id, plaintext) in rotation order, skipping dead / cooling keys."""
    now = _now()
    out: list[tuple[int, str]] = []
    with get_session() as s:
        for r in ordered(s):
            if r.status in DEAD:
                continue
            until = _aware(r.disabled_until)
            if until and until > now:
                continue
            plain = secret_box.decrypt(r.ciphertext)
            if plain:
                out.append((r.id, plain))
    return out

def any_key() -> bool:
    with get_session() as s:
        return s.exec(select(OpenAiKey.id).limit(1)).first() is not None

def mark(key_id: int, status: str, detail: str = "", *, models: Optional[list[str]] = None,
         used: bool = False, tested: bool = False) -> None:
    with get_session() as s:
        row = s.get(OpenAiKey, key_id)
        if row is None:
            return
        row.status = status
        row.status_detail = (detail or "")[:200]
        row.disabled_until = (_now() + timedelta(seconds=RATE_LIMIT_COOLDOWN_S)
                              if status == "rate_limited" else None)
        if models is not None:
            row.models = list(models)
        if used:
            row.last_used_at = _now()
        if tested:
            row.last_test_at = _now()
        s.add(row)
        s.commit()

def pool_model_ids(is_image) -> list[str]:
    """Union of image model ids over keys still in rotation."""
    seen: list[str] = []
    with get_session() as s:
        for r in ordered(s):
            if r.status in DEAD:
                continue
            for m in r.models or []:
                if is_image(m) and m not in seen:
                    seen.append(m)
    return seen

def views(viewer: Optional[int]) -> list[dict]:
    with get_session() as s:
        return [view(r, viewer) for r in ordered(s)]

def status_for_error(err: str) -> Optional[str]:
    """Key-specific failures → rotate to the next key (and mark this one).
    None = the error would be the same on any key (content block, bad
    request, unknown model…) → stop."""
    if err.startswith("OPENAI_KEY_INVALID"):
        return "invalid"
    if err.startswith("OPENAI_NO_CREDIT"):
        return "no_credit"
    if err.startswith("OPENAI_RATE_LIMIT"):
        return "rate_limited"
    if err.startswith("OPENAI_FORBIDDEN"):
        return "error"
    return None
