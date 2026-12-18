"""Official OpenAI Image API (gpt-image-*) — called straight from the server.

No extension / Flow tab involved. Keys come from the SHARED POOL in
services/openai_keys.py (admin keys = base, staff keys merged in); a job that
hits no-credit / 401 / 429 on one key moves on to the next.

Endpoints (https://developers.openai.com/api/reference/resources/images):
  POST /v1/images/generations   JSON  {model, prompt, n, size, quality, background, output_format}
  POST /v1/images/edits         multipart image[] (≤16) + optional mask, same params
Both return ``data[].b64_json``.

Model list: the real list comes from GET /v1/models when the user presses
"Kiểm tra" (filtered to image models, saved per key; pickers show the
union over the keys still in rotation). FALLBACK below is only
shown before a key is tested — checked 01/12/2026 against
https://developers.openai.com/api/docs/models and the edits enum at
https://developers.openai.com/api/reference/resources/images/methods/edit.

Model keys sent by the UI: ``OPENAI:<openai model id>`` (any id), plus the
legacy fixed aliases in MODELS.
"""
from __future__ import annotations

import asyncio
import base64
import os
import logging
import random
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

import httpx
from sqlmodel import select

from flowboard.db import get_session
from flowboard.db.models import Asset
from flowboard.services import openai_keys

logger = logging.getLogger(__name__)

PROVIDER = "openai"
# FLOWBOARD_OPENAI_BASE: only for local QA against a mock server.
API_BASE = os.environ.get("FLOWBOARD_OPENAI_BASE", "https://api.openai.com/v1").rstrip("/")

KEY_PREFIX = "OPENAI:"
# Image-model id prefixes we keep from GET /v1/models.
IMAGE_MODEL_PREFIXES = ("gpt-image-", "dall-e-", "chatgpt-image-")

# Fallback list (before the key is tested). Key → OpenAI model id.
MODELS: dict[str, dict[str, Any]] = {
    "OPENAI_GPT_IMAGE_2_6_SUNBURST": {
        "model": "gpt-image-2.6-sunburst", "label": "GPT Image 2.6 Sunburst",
        "hint": "OpenAI — chất lượng cao nhất, chi tiết (11/2026)",
    },
    "OPENAI_GPT_IMAGE_2_6_FLARE": {
        "model": "gpt-image-2.6-flare", "label": "GPT Image 2.6 Flare",
        "hint": "OpenAI — nhanh, rẻ hơn, hợp thử nhiều bản",
    },
    "OPENAI_GPT_IMAGE_2_5_SUNBURST": {
        "model": "gpt-image-2.5-sunburst", "label": "GPT Image 2.5 Sunburst",
        "hint": "OpenAI — bản trước, chất lượng cao",
    },
    "OPENAI_GPT_IMAGE_2_5_FLARE": {
        "model": "gpt-image-2.5-flare", "label": "GPT Image 2.5 Flare",
        "hint": "OpenAI — bản trước, nhanh",
    },
}

QUALITIES = ("auto", "low", "medium", "high", "xhigh", "max")
BACKGROUNDS = ("auto", "opaque", "transparent")
MAX_N = 4          # Flowboard UI caps variants at 4 (API allows up to 10)
MAX_EDIT_IMAGES = 16

# Flowboard aspect enum → OpenAI size. 16:9 / 9:16 / 4:3 / 3:4 use custom
# sizes (multiples of 16, ratio within 1:3..3:1, ≥655,360 px — checked).
ASPECT_TO_SIZE: dict[str, str] = {
    "IMAGE_ASPECT_RATIO_SQUARE": "1024x1024",
    "IMAGE_ASPECT_RATIO_LANDSCAPE": "1536x864",
    "IMAGE_ASPECT_RATIO_PORTRAIT": "864x1536",
    "IMAGE_ASPECT_RATIO_LANDSCAPE_FOUR_THREE": "1152x864",
    "IMAGE_ASPECT_RATIO_PORTRAIT_THREE_FOUR": "864x1152",
}

def is_openai_model(key: Any) -> bool:
    return isinstance(key, str) and (key in MODELS or (key.startswith(KEY_PREFIX) and len(key) > len(KEY_PREFIX)))

def model_id(key: str) -> str:
    if key in MODELS:
        return MODELS[key]["model"]
    return key[len(KEY_PREFIX):].strip()

def is_image_model_id(mid: Any) -> bool:
    return isinstance(mid, str) and mid.startswith(IMAGE_MODEL_PREFIXES)

def _label(mid: str) -> str:
    known = {v["model"]: v for v in MODELS.values()}
    if mid in known:
        return known[mid]["label"]
    out = mid.replace("gpt-image-", "GPT Image ").replace("chatgpt-image-", "ChatGPT Image ")
    out = out.replace("dall-e-", "DALL·E ").replace("-", " ")
    return " ".join(w[:1].upper() + w[1:] for w in out.split(" ") if w)

def _hint(mid: str) -> str:
    known = {v["model"]: v for v in MODELS.values()}
    if mid in known:
        return known[mid]["hint"]
    if mid.startswith("dall-e-"):
        return "OpenAI — đời cũ, chỉ tạo ảnh cơ bản"
    return "OpenAI — kho key dùng chung dùng được"

def _rank(mid: str) -> tuple:
    """Newest families first; dated snapshots after their alias."""
    import re

    fam = 0 if mid.startswith("gpt-image-") else 1 if mid.startswith("chatgpt-image-") else 2
    base = re.sub(r"-20\d\d-\d\d-\d\d$", "", mid)
    nums = [int(x) for x in re.findall(r"\d+", base)][:3]
    dated = 1 if re.search(r"-20\d\d-\d\d-\d\d$", mid) else 0
    return (fam, [-n for n in nums] + [0] * (3 - len(nums)), dated, "flare" in mid, mid)

def models_for(ids: list[str]) -> list[dict]:
    """UI rows for a list of real OpenAI model ids."""
    return [{"key": KEY_PREFIX + m, "model": m, "label": _label(m), "hint": _hint(m)}
            for m in sorted({i for i in ids if is_image_model_id(i)}, key=_rank)]

def size_for_aspect(aspect: Optional[str]) -> str:
    return ASPECT_TO_SIZE.get(aspect or "", "1024x1024")

# Older GPT Image models only take the 3 standard sizes; DALL·E 3 its own.
_STANDARD_SIZE = {"SQUARE": "1024x1024", "LANDSCAPE": "1536x1024", "PORTRAIT": "1024x1536"}
_DALLE3_SIZE = {"SQUARE": "1024x1024", "LANDSCAPE": "1792x1024", "PORTRAIT": "1024x1792"}

def supports_custom_size(mid: str) -> bool:
    """Custom WIDTHxHEIGHT is documented for the Sunburst / Flare models."""
    return mid.startswith("gpt-image-") and ("-sunburst" in mid or "-flare" in mid)

def size_for_model(mid: str, aspect: Optional[str]) -> str:
    if supports_custom_size(mid):
        return size_for_aspect(aspect)
    a = aspect or ""
    shape = "PORTRAIT" if "PORTRAIT" in a else "LANDSCAPE" if "LANDSCAPE" in a else "SQUARE"
    if mid == "dall-e-3":
        return _DALLE3_SIZE[shape]
    if mid.startswith("dall-e-"):
        return "1024x1024"
    return _STANDARD_SIZE[shape]

def fallback_models() -> list[dict]:
    return models_for([v["model"] for v in MODELS.values()])

# ── pool view (Settings + pickers) ────────────────────────────────────

def status(viewer: Optional[int]) -> dict:
    """Never returns a key — only ••••1234, who added it, status."""
    from flowboard.services import codex_image

    keys = openai_keys.views(viewer)
    live = openai_keys.pool_model_ids(is_image_model_id)
    codex = codex_image.backend() == "codex"
    return {
        # Codex backend (Owner 08/12): no API key needed, the main PC's
        # ChatGPT subscription makes the images.
        "backend": codex_image.backend(),
        "codex": codex_image.status() if codex else None,
        "configured": codex or any(k["status"] not in openai_keys.DEAD for k in keys),
        "keys": keys,
        "models": models_for(live) if live else fallback_models(),
        "modelsSource": "account" if live else "fallback",
        "isAdmin": openai_keys.is_admin(viewer),
    }

# ── errors → Vietnamese ───────────────────────────────────────────────

class OpenAIImageError(Exception):
    def __init__(self, msg: str, retry_after: Optional[float] = None) -> None:
        super().__init__(msg)
        self.retry_after = retry_after


# ── Owner 11/12 tối: GPT Image bằng API key OpenAI chạy liên tục, song song ──
# Không giãn cách, không hàng đợi tuần tự Codex: tối đa API_CONCURRENCY request
# cùng lúc (env FLOWBOARD_OPENAI_API_CONCURRENCY, mặc định 4); chỉ lùi khi API
# trả 429 (lùi chung cho mọi request: Retry-After hoặc 5→10→20→40 s). Hết thử
# 429 / key hỏng / mạng → Codex (gói ChatGPT) làm dự phòng.
API_CONCURRENCY = max(1, int(os.environ.get("FLOWBOARD_OPENAI_API_CONCURRENCY", "4") or 4))
RATE_RETRIES = max(0, int(os.environ.get("FLOWBOARD_OPENAI_RATE_RETRIES", "4") or 4))
RATE_BASE_S = float(os.environ.get("FLOWBOARD_OPENAI_RATE_BASE_S", "5") or 5)
_api_sem: Optional["asyncio.Semaphore"] = None
_backoff_until = 0.0  # time.monotonic(): no request leaves before this (after a 429)
_api_inflight = 0
_api_peak = 0


def _sem() -> "asyncio.Semaphore":
    global _api_sem
    if _api_sem is None:
        _api_sem = asyncio.Semaphore(API_CONCURRENCY)
    return _api_sem


def api_stats() -> dict:
    return {"concurrency": API_CONCURRENCY, "inflight": _api_inflight, "peak": _api_peak,
            "backoff_s": max(0.0, round(_backoff_until - time.monotonic(), 1))}


async def _post_paced(key: str, path: str, **kw) -> dict:
    """``_post`` with the shared 429 back-off (no spacing otherwise)."""
    global _backoff_until
    for attempt in range(RATE_RETRIES + 1):
        wait = _backoff_until - time.monotonic()
        if wait > 0:
            await asyncio.sleep(wait)
        try:
            return await _post(key, path, **kw)
        except OpenAIImageError as exc:
            if not str(exc).startswith("OPENAI_RATE_LIMIT") or attempt >= RATE_RETRIES:
                raise
            delay = exc.retry_after or RATE_BASE_S * (2 ** attempt)
            delay = min(120.0, delay) + random.uniform(0, 1.5)
            _backoff_until = max(_backoff_until, time.monotonic() + delay)
            logger.info("openai-image: 429 → lùi %.1fs (lần %d/%d)", delay, attempt + 1, RATE_RETRIES)
    raise OpenAIImageError("OPENAI_RATE_LIMIT: hết lượt thử lại 429")  # pragma: no cover

def friendly_error(status_code: Optional[int], body: Any) -> str:
    """Map an OpenAI error response to a short Vietnamese message. Never
    includes the key (OpenAI masks it in messages anyway; we drop the raw
    message for 401 to be safe)."""
    err = body.get("error") if isinstance(body, dict) else None
    err = err if isinstance(err, dict) else {}
    code = str(err.get("code") or "")
    etype = str(err.get("type") or "")
    msg = str(err.get("message") or "")[:200]
    if status_code == 401 or code == "invalid_api_key":
        return "OPENAI_KEY_INVALID: API key OpenAI sai hoặc đã bị thu hồi — kiểm tra lại trong Cài đặt › OpenAI API."
    if code == "insufficient_quota" or etype == "insufficient_quota" or "billing" in code:
        return "OPENAI_NO_CREDIT: Tài khoản OpenAI hết credit / chưa nạp tiền — nạp thêm tại platform.openai.com/settings/organization/billing."
    if code == "moderation_blocked" or "safety" in code or "content_policy" in code:
        return "OPENAI_BLOCKED: OpenAI chặn nội dung (vi phạm chính sách an toàn) — sửa prompt hoặc ảnh tham chiếu rồi thử lại."
    if status_code == 403:
        return ("OPENAI_FORBIDDEN: Key không có quyền dùng model này (tổ chức cần xác minh "
                f"hoặc model chưa mở) — {msg}")
    if status_code == 404 or code == "model_not_found":
        return f"OPENAI_MODEL_NOT_FOUND: Model không tồn tại hoặc key chưa được mở — {msg}"
    if status_code == 429:
        return "OPENAI_RATE_LIMIT: OpenAI đang giới hạn tốc độ (429) — đợi 1 phút rồi thử lại."
    if status_code == 400:
        return f"OPENAI_BAD_REQUEST: Yêu cầu không hợp lệ — {msg}"
    if status_code and status_code >= 500:
        return f"OPENAI_SERVER_ERROR: OpenAI đang lỗi ({status_code}) — thử lại sau."
    return f"OPENAI_ERROR: {msg or status_code}"

def _json(resp: httpx.Response) -> Any:
    try:
        return resp.json()
    except ValueError:
        return {}

# ── HTTP client (patched in tests) ────────────────────────────────────

def _client(timeout: float) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=timeout)

async def test_key(key: str) -> dict:
    """Cheap connection check: GET /v1/models (free). Reports whether any
    gpt-image model is visible to this key."""
    try:
        async with _client(20.0) as c:
            r = await c.get(f"{API_BASE}/models", headers={"Authorization": f"Bearer {key}"})
    except httpx.HTTPError as exc:
        return {"ok": False, "error": f"Không kết nối được api.openai.com ({type(exc).__name__})."}
    body = _json(r)
    if r.status_code != 200:
        return {"ok": False, "error": friendly_error(r.status_code, body)}
    ids = [m.get("id") for m in (body.get("data") or []) if isinstance(m, dict)]
    rows = models_for([i for i in ids if isinstance(i, str)])
    if not rows:
        return {"ok": False, "imageModels": [],
                "error": "Key hợp lệ nhưng tài khoản chưa được dùng model tạo ảnh nào (gpt-image-*) — "
                         "kiểm tra xác minh tổ chức tại platform.openai.com/settings/organization/general."}
    return {"ok": True, "imageModels": [r["model"] for r in rows]}

def _common(params: dict) -> dict:
    model_key = params.get("image_model")
    n = params.get("variant_count")
    n = max(1, min(int(n), MAX_N)) if isinstance(n, int) and n > 0 else 1
    quality = params.get("quality")
    background = params.get("background")
    mid = model_id(model_key)
    aspect = params.get("aspect_ratio")
    size = params.get("size") if isinstance(params.get("size"), str) and params.get("size") else None
    out: dict[str, Any] = {
        "model": mid,
        "prompt": str(params.get("prompt") or "").strip(),
        "n": n,
        "size": size or size_for_model(mid, aspect),
    }
    if mid.startswith("dall-e-"):
        # Legacy DALL·E: b64 must be requested, dall-e-3 only makes 1 image,
        # no background/new quality levels.
        out["response_format"] = "b64_json"
        if mid == "dall-e-3":
            out["n"] = 1
        return out
    if quality in QUALITIES and (supports_custom_size(mid) or quality not in ("xhigh", "max")):
        out["quality"] = quality
    if background in BACKGROUNDS:
        out["background"] = background
        if background == "transparent":
            out["output_format"] = "png"
    return out

def _save_images(body: dict) -> list[str]:
    """Write every data[].b64_json to the media cache as an Asset; return
    the new media ids (uuid4 — fits the cache's hex-dash pattern)."""
    from flowboard.services import media as media_service

    ids: list[str] = []
    for item in body.get("data") or []:
        if not isinstance(item, dict) or not item.get("b64_json"):
            continue
        raw = base64.b64decode(item["b64_json"])
        mime = "image/png"
        if raw[:3] == b"\xff\xd8\xff":
            mime = "image/jpeg"
        elif raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
            mime = "image/webp"
        ext = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}[mime]
        media_id = str(uuid.uuid4())
        path = media_service.MEDIA_CACHE_DIR / f"{media_id}{ext}"
        path.write_bytes(raw)
        with get_session() as s:
            s.add(Asset(uuid_media_id=media_id, kind="image", local_path=str(path), mime=mime))
            s.commit()
        ids.append(media_id)
    return ids

async def _load_media(media_id: str) -> tuple[bytes, str]:
    from flowboard.services.media_project_sync import _load_bytes

    data, mime = await _load_bytes(media_id)
    if data is None:
        raise OpenAIImageError(f"REF_MISSING: không đọc được ảnh tham chiếu {media_id[:8]}…")
    return data, mime

async def _post(key: str, path: str, *, json: Optional[dict] = None,
                data: Optional[dict] = None, files: Optional[list] = None, force: bool = False) -> dict:
    from flowboard.services import codex_image

    # Owner 08/12: paid image API locked. Owner 11/12: open again only for the
    # Codex fallback (subscription out of credits) → force=True.
    if codex_image.backend() != "api" and not force:
        raise OpenAIImageError("OPENAI_API_DISABLED: API tạo ảnh OpenAI đang khoá (dùng Codex). "
                               "Bật lại: FLOWBOARD_OPENAI_IMAGE_BACKEND=api.")
    try:
        async with _client(300.0) as c:
            r = await c.post(f"{API_BASE}{path}", headers={"Authorization": f"Bearer {key}"},
                             json=json, data=data, files=files)
    except httpx.TimeoutException:
        raise OpenAIImageError("OPENAI_TIMEOUT: OpenAI không trả kết quả sau 5 phút — thử lại hoặc giảm chất lượng.")
    except httpx.HTTPError as exc:
        raise OpenAIImageError(f"OPENAI_NETWORK: Không kết nối được api.openai.com ({type(exc).__name__}).")
    body = _json(r)
    if r.status_code != 200:
        ra = None
        try:
            ra = float(r.headers.get("retry-after") or 0) or None
        except (TypeError, ValueError):
            ra = None
        raise OpenAIImageError(friendly_error(r.status_code, body), retry_after=ra)
    return body if isinstance(body, dict) else {}

async def run(params: dict, *, edit_source: Optional[str] = None) -> tuple[dict, Optional[str]]:
    """Run one gen/edit job. ``params`` is the worker's request params.
    Image inputs: ``edit_source`` (first) + ``ref_media_ids`` → /edits;
    none → /generations. Optional ``mask_media_id`` applies to the first
    image. Returns the worker's ``(result, error)`` shape.

    Owner 08/12/2026: by default the job goes to the Codex queue
    (services/codex_image.py, ChatGPT subscription); the paid API below only
    runs when FLOWBOARD_OPENAI_IMAGE_BACKEND=api."""
    from flowboard.services import codex_image

    body_common = _common(params)
    if not body_common["prompt"]:
        return {}, "missing_prompt"
    refs = [m for m in (params.get("ref_media_ids") or []) if isinstance(m, str) and m]
    inputs = ([edit_source] if edit_source else []) + [m for m in refs if m != edit_source]
    inputs = inputs[:MAX_EDIT_IMAGES]
    # per-request override (Owner 18/12: móng chân chạy gói ChatGPT) - params["openai_backend"] = "codex"
    if codex_image.backend() == "codex" or params.get("openai_backend") == "codex":
        res, err = await codex_image.run(params, inputs, body_common)
        return ({"via": "codex", **res} if res and not err else res), err
    # Owner 11/12 tối: API key first, straight away; Codex only as a backup.
    res, err = await run_api(params, inputs, body_common)
    if err and codex_backup_ok(err):
        logger.info("openai-image: API lỗi (%s) → chuyển Codex dự phòng", err[:120])
        res2, err2 = await codex_image.run(params, inputs, body_common)
        return {**(res2 or {}), "via": "codex_backup", "api_error": err[:200]}, err2
    if not err:
        res = {**res, "via": "api"}
    return res, err


_BACKUP_ERRORS = ("OPENAI_NO_KEY", "OPENAI_ALL_KEYS_DOWN", "OPENAI_KEY_INVALID", "OPENAI_NO_CREDIT",
                  "OPENAI_FORBIDDEN", "OPENAI_RATE_LIMIT", "OPENAI_TIMEOUT", "OPENAI_NETWORK",
                  "OPENAI_SERVER_ERROR", "OPENAI_EMPTY")


def codex_backup_ok(err: str) -> bool:
    """API failed for a reason Codex doesn't share (keys / rate / network), the
    backup is on (FLOWBOARD_OPENAI_CODEX_BACKUP, default 1) and the ChatGPT
    plan is not out of its own limit."""
    from flowboard.services import codex_image

    if (os.environ.get("FLOWBOARD_OPENAI_CODEX_BACKUP") or "1").strip().lower() in ("0", "false", "off", "no"):
        return False
    if not str(err).startswith(_BACKUP_ERRORS):
        return False
    try:
        return codex_image.quota_until() is None and codex_image.worker_online()
    except Exception:  # noqa: BLE001
        return False


def api_keys() -> list[tuple[int, str]]:
    """Key pool (Settings › OpenAI API) + env OPENAI_API_KEY of the server
    (id 0, never stored / shown)."""
    keys = openai_keys.usable()
    env = (os.environ.get("OPENAI_API_KEY") or "").strip()
    if env and all(k != env for _, k in keys):
        keys.append((0, env))
    return keys


async def run_api(params: dict, inputs: list[str], body_common: dict, *,
                  force: bool = False) -> tuple[dict, Optional[str]]:
    """Paid API call: /images/edits when there are input images (first =
    edit source, then refs, optional mask), else /images/generations."""
    keys = api_keys()
    if not keys:
        if openai_keys.any_key():
            return {}, ("OPENAI_ALL_KEYS_DOWN: Mọi API key OpenAI trong kho đều hết credit / sai / "
                        "đang bị giới hạn — xem Cài đặt › OpenAI API.")
        return {}, "OPENAI_NO_KEY: Chưa có API key OpenAI — thêm trong Cài đặt › OpenAI API."
    files: list = []
    try:
        for i, mid in enumerate(inputs):
            raw, mime = await _load_media(mid)
            files.append(("image[]", (f"image_{i + 1}{_ext(mime)}", raw, mime)))
        mask_id = params.get("mask_media_id")
        if inputs and isinstance(mask_id, str) and mask_id:
            raw, mime = await _load_media(mask_id)
            files.append(("mask", (f"mask{_ext(mime)}", raw, mime)))
    except OpenAIImageError as exc:
        return {"provider": "openai", "model": body_common["model"]}, str(exc)

    endpoint = "edits" if inputs else "generations"
    switches: list[dict] = []
    last_err = ""
    body: Optional[dict] = None
    used_id: Optional[int] = None
    global _api_inflight, _api_peak
    for key_id, key in keys:
        try:
            async with _sem():
                _api_inflight += 1
                _api_peak = max(_api_peak, _api_inflight)
                try:
                    if inputs:
                        form = {k: str(v) for k, v in body_common.items()}
                        body = await _post_paced(key, "/images/edits", data=form, files=files, force=force)
                    else:
                        body = await _post_paced(key, "/images/generations", json=body_common, force=force)
                finally:
                    _api_inflight -= 1
        except OpenAIImageError as exc:
            last_err = str(exc)
            st = openai_keys.status_for_error(last_err)
            if st is None:
                # Content block / bad request / unknown model: same on every key.
                return {"provider": "openai", "model": body_common["model"],
                        "key_switches": switches}, last_err
            if key_id:
                openai_keys.mark(key_id, st, last_err)
            switches.append({"key_id": key_id, "reason": last_err[:120]})
            logger.info("openai-image: key #%s → %s, trying the next key", key_id, st)
            continue
        used_id = key_id
        if key_id:
            openai_keys.mark(key_id, "ok", used=True)
        break
    if body is None:
        msg = last_err
        if len(keys) > 1:
            msg = f"OPENAI_ALL_KEYS_DOWN: đã thử {len(keys)} key trong kho, đều lỗi — {last_err}"
        return {"provider": "openai", "model": body_common["model"], "key_switches": switches}, msg

    media_ids = _save_images(body)
    if not media_ids:
        return {"provider": "openai", "model": body_common["model"]}, "OPENAI_EMPTY: OpenAI không trả ảnh nào."
    usage = body.get("usage") if isinstance(body.get("usage"), dict) else None
    result: dict[str, Any] = {
        "provider": "openai",
        "model": body_common["model"],
        "endpoint": endpoint,
        "size": body_common["size"],
        "media_ids": media_ids,
        "media_entries": [{"media_id": m, "mediaType": "image"} for m in media_ids],
    }
    if usage:
        result["usage"] = usage
    if inputs:
        result["input_media_ids"] = inputs
    result["openai_key_id"] = used_id
    if switches:
        result["key_switches"] = switches
    return result, None

def _ext(mime: str) -> str:
    return {"image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}.get(mime, ".png")
