"""Encrypt small secrets (per-user API keys) at rest.

Fernet (AES-128-CBC + HMAC). The master key comes from
``FLOWBOARD_SECRET_KEY`` (urlsafe base64, 32 bytes) when set, otherwise it
is generated once into ``<storage>/.secret_box.key`` (mode 0600). The DB
only ever holds ciphertext; a stolen DB without the key file is useless.
"""
from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken

from flowboard.config import STORAGE_DIR

_lock = threading.Lock()
_fernet: Optional[Fernet] = None

def _key_path() -> Path:
    return Path(os.environ.get("FLOWBOARD_SECRET_KEY_FILE") or (STORAGE_DIR / ".secret_box.key"))

def _load() -> Fernet:
    global _fernet
    with _lock:
        if _fernet is not None:
            return _fernet
        env = (os.environ.get("FLOWBOARD_SECRET_KEY") or "").strip()
        if env:
            key = env.encode()
        else:
            p = _key_path()
            if p.is_file():
                key = p.read_bytes().strip()
            else:
                key = Fernet.generate_key()
                p.parent.mkdir(parents=True, exist_ok=True)
                tmp = p.with_suffix(".tmp")
                tmp.write_bytes(key)
                try:
                    os.chmod(tmp, 0o600)
                except OSError:
                    pass
                tmp.replace(p)
        _fernet = Fernet(key)
        return _fernet

def reset_cache() -> None:
    global _fernet
    with _lock:
        _fernet = None

def encrypt(plain: str) -> str:
    return _load().encrypt(plain.encode("utf-8")).decode("ascii")

def decrypt(token: str) -> Optional[str]:
    try:
        return _load().decrypt(token.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return None
