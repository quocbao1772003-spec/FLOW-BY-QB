# prod: thẻ Tạo ảnh mẫu có bản gpt đang chạy / mới nhất
import json
import time
from pathlib import Path

from flowboard.config import STORAGE_DIR
from flowboard.db import get_session
from flowboard.db.models import CodexJob, Request
from sqlmodel import select

d = STORAGE_DIR / "kanban_design"
fs = sorted(d.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)[:12]
for f in fs:
    try:
        j = json.loads(f.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        continue
    g = (j.get("variants") or {}).get("gpt") or {}
    if not g:
        continue
    rid = g.get("rid")
    line = [f.stem, j.get("mode"), j.get("user_id"), time.strftime("%H:%M", time.gmtime(f.stat().st_mtime)),
            g.get("status"), (g.get("step") or "")[:70], "rid", rid, "model", g.get("model"), "media", bool(g.get("media_id"))]
    if rid:
        with get_session() as s:
            r = s.get(Request, int(rid))
            if r:
                line += ["req", r.status, (r.error or "")[:80] if hasattr(r, "error") else "",
                         json.dumps((r.result or {}).get("via")), json.dumps((r.result or {}).get("provider"))]
            cj = s.exec(select(CodexJob).where(CodexJob.request_id == int(rid))).all()
            line += ["cj", [(c.id, c.status, c.error_kind) for c in cj]]
    print(*line)
