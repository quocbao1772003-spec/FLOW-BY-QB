# prod: thẻ Tạo ảnh mẫu đã ra ảnh qua API fallback trước bản 17bd4ae -> ghi lại nhãn "API OpenAI (dự phòng)"
import json

from flowboard.config import STORAGE_DIR
from flowboard.db import get_session
from flowboard.db.models import Request
from flowboard.services import kanban_design as kd

for f in (STORAGE_DIR / "kanban_design").glob("*.json"):
    try:
        j = json.loads(f.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        continue
    g = (j.get("variants") or {}).get("gpt") or {}
    if not g.get("rid") or g.get("status") != "done":
        continue
    with get_session() as s:
        r = s.get(Request, int(g["rid"]))
        via = (r.result or {}).get("via") if r else None
    if via != "api_fallback" or g.get("model") == kd.API_LABEL:
        continue
    g["model"] = kd.API_LABEL
    for h in g.get("history") or []:
        if h.get("media_id") == g.get("media_id"):
            h["model"] = kd.API_LABEL
    kd._save(j)
    print("fixed", j["id"])
