# chạy trong container prod: chẩn đoán fallback Codex → API (không in secret)
import json

from sqlmodel import select

from flowboard.db import get_session
from flowboard.db.models import CodexJob, Request
from flowboard.services import codex_image as ci

print("backend", ci.backend())
print("state", json.dumps(ci.fallback_state()))
try:
    print("file", json.dumps({k: v for k, v in ci._fb_load().items()}))
except Exception as e:  # noqa: BLE001
    print("file err", e)
print("worker_online", ci.worker_online())
with get_session() as s:
    for j in s.exec(select(CodexJob).where(CodexJob.status.in_(list(ci.ACTIVE))).order_by(CodexJob.id.desc())).all()[:15]:
        print("job", j.id, j.status, j.request_id, j.error_kind, str(j.next_try_at), (j.last_error or "")[:160])
    for r in s.exec(select(Request).where(Request.status.in_(["queued", "running"])).order_by(Request.id.desc())).all()[:15]:
        p = r.params or {}
        print("req", r.id, r.type, r.status, p.get("image_model"), json.dumps((r.result or {}).get("codex") or {})[:200])
