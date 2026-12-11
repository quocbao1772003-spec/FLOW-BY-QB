# chạy trong container: tạo phiên QA tạm 3h cho admin, in token (nhãn qa-redesign-v3, xoá sau khi xong)
import hashlib
import secrets
import sys
from datetime import datetime, timedelta, timezone

from sqlmodel import select

from flowboard.db import get_session
from flowboard.db.models import User, UserSession

with get_session() as s:
    if len(sys.argv) > 1 and sys.argv[1] == "rm":
        for r in s.exec(select(UserSession).where(UserSession.user_agent == "qa-redesign-v3")).all():
            s.delete(r)
        s.commit()
        print("removed")
        raise SystemExit
    u = s.exec(select(User).where(User.role == "admin")).first()
    tok = secrets.token_urlsafe(32)
    s.add(UserSession(token_hash=hashlib.sha256(tok.encode()).hexdigest(), user_id=u.id,
                      expires_at=datetime.now(timezone.utc) + timedelta(hours=3), user_agent="qa-redesign-v3"))
    s.commit()
    print(tok)
