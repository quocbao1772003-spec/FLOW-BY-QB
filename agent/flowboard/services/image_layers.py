"""Nano Banana 3 layered SVG / image layers (Flow Tools) for the ad editor.

Flow's mini-app SDK calls, reached as raw batchexecute RPCs through the
extension (``/v1/flow/boqRaw``, extension >= 0.2.10):

* ``NY6MHc`` generate SVG layers — needs the SVG Editor applet context, ~80-95 s.
  Reply: [svgCode, [[name, mime, signedUrl, mediaId, ts]...], previewUrl, ...].
* ``b7qELb`` decompose image layers — ~10 s, PNG plates (bg, subjects, text).
  Layer bytes: ``as29s`` (get media) gives an lh3 …/asb/ URL that only the
  signed-in profile can read, so the extension service worker fetches it.
* ``nzlxg`` credits — field 1 = remaining credits; read before/after each call.

Jobs run as asyncio tasks; state + files live in STORAGE_DIR/image_layers/<id>/.
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
import time
import uuid
from contextlib import nullcontext
from pathlib import Path
from typing import Any, Optional

import httpx

from flowboard.config import STORAGE_DIR
from flowboard.services.flow_client import account_pool, flow_client
from flowboard.services.flow_sdk import FLOW_API_BASE

logger = logging.getLogger(__name__)

RAW_URL = f"{FLOW_API_BASE}/v1/flow/boqRaw"
JOBS_DIR = STORAGE_DIR / "image_layers"
SVG_APPLET_ID = "572d4afb-422a-4367-9a09-04d79d4c0d35"   # Flow "SVG Editor" tool
SVG_APPLET_VERSION = "78dbf11a-ff43-4060-8dfa-e07d2a9f5a7f"
# Flow aspect enum (_.kPb): SQUARE 1, PORTRAIT 2, PORTRAIT_3_4 4, PORTRAIT_4_5 8.
ASPECTS = {"1:1": 1, "4:5": 8, "3:4": 4, "9:16": 2}
DEFAULT_SVG_PROMPT = (
    "Recreate this image as a layered SVG. Keep every text as editable text with its font style, "
    "keep the layout, colors and every visual element. Keep people, products and photos as separate image layers."
)
_JOB_ID_RE = re.compile(r"^[a-f0-9]{12}$")
_NAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,120}$")
_tasks: dict[str, asyncio.Task] = {}
_BG_NAME = re.compile(r"(^|[-_.])(bg|background|backdrop|paper|base|scene|plate|texture)", re.I)


class LayerError(RuntimeError):
    pass


# ── raw RPC plumbing ─────────────────────────────────────────────────────────
def parse_frames(text: str) -> list[Any]:
    out: list[Any] = []
    b = re.sub(r"^\)\]\}'\s*", "", text or "")
    i, n = 0, len(b)
    while i < n:
        while i < n and b[i] != "[":
            i += 1
        if i >= n:
            break
        depth, in_str, esc, j = 0, False, False, i
        while j < n:
            c = b[j]
            if in_str:
                if esc:
                    esc = False
                elif c == "\\":
                    esc = True
                elif c == '"':
                    in_str = False
            elif c == '"':
                in_str = True
            elif c == "[":
                depth += 1
            elif c == "]":
                depth -= 1
                if depth == 0:
                    j += 1
                    break
            j += 1
        try:
            frame = json.loads(b[i:j])
            for entry in frame if isinstance(frame, list) else []:
                if isinstance(entry, list) and len(entry) > 2 and entry[0] == "wrb.fr" and isinstance(entry[2], str):
                    try:
                        entry[2] = json.loads(entry[2])
                    except ValueError:
                        pass
            out.append(frame)
        except ValueError:
            pass
        i = j if j > i else i + 1
    return out


async def raw_call(project_id: str, rpc_id: str, inner: Any, *, need_token: bool = True,
                   timeout: float = 240.0, actions: Optional[list[str]] = None) -> Any:
    """Fire one RPC in the Flow tab; return the decoded payload or raise LayerError."""
    resp = await flow_client.api_request(url=RAW_URL, method="POST", timeout=timeout, body={
        "projectId": project_id, "rpcId": rpc_id, "inner": inner,
        "needToken": need_token, "actions": actions,
    })
    if not isinstance(resp, dict) or resp.get("error"):
        raise LayerError(f"{rpc_id}: {(resp or {}).get('error') if isinstance(resp, dict) else resp}")
    text = ((resp.get("data") or {}).get("text")) or ""
    for frame in parse_frames(text):
        for entry in frame if isinstance(frame, list) else []:
            if isinstance(entry, list) and len(entry) > 2 and entry[0] == "wrb.fr" and entry[1] == rpc_id:
                if entry[2] is None:
                    status = entry[5] if len(entry) > 5 else None
                    detail = json.dumps(status)[:300]
                    if "FLOW_SDK_REQUIRED" in detail:
                        raise LayerError("Flow chặn: cần ngữ cảnh SVG Editor (FLOW_SDK_REQUIRED)")
                    raise LayerError(f"{rpc_id} lỗi Flow {detail}")
                return entry[2]
    raise LayerError(f"{rpc_id}: không có phản hồi ({len(text)} ký tự)")


async def credits(project_id: str) -> Optional[int]:
    try:
        p = await raw_call(project_id, "nzlxg", [], need_token=False, timeout=60)
        return int(p[0]) if isinstance(p, list) and isinstance(p[0], (int, float)) else None
    except Exception as exc:  # noqa: BLE001
        logger.info("credits read failed: %s", exc)
        return None


async def fetch_via_extension(url: str) -> bytes:
    resp = await flow_client.api_request(url=RAW_URL, method="POST", timeout=120,
                                         body={"projectId": "-", "fetchUrl": url})
    data = (resp or {}).get("data") if isinstance(resp, dict) else None
    if not data or not data.get("base64"):
        raise LayerError(f"tải ảnh lớp lỗi: {(resp or {}).get('error') if isinstance(resp, dict) else resp}")
    return base64.b64decode(data["base64"])


async def fetch_public(url: str) -> bytes:
    async with httpx.AsyncClient(timeout=90, follow_redirects=True) as c:
        r = await c.get(url)
    if r.status_code != 200 or not r.headers.get("content-type", "").startswith("image/"):
        raise LayerError(f"tải {url[:60]} lỗi HTTP {r.status_code}")
    return r.content


# ── ✦ watermark removal (any size) ───────────────────────────────────────────
def unstar_any(raw: bytes) -> tuple[bytes, str]:
    """Find the semi-transparent Nano Banana ✦ anywhere in the lower-right part
    of an image of any size (template match on the star mask over scales) and
    un-blend it. Images without a clear star are returned untouched."""
    import cv2  # noqa: PLC0415
    import numpy as np  # noqa: PLC0415

    from flowboard.services.kanban_finish import STAR_MASK  # noqa: PLC0415

    arr = np.frombuffer(raw, np.uint8)
    im = cv2.imdecode(arr, cv2.IMREAD_UNCHANGED)
    if im is None:
        return raw, "không đọc được ảnh"
    alpha = None
    if im.ndim == 3 and im.shape[2] == 4:
        alpha = im[..., 3].copy()
        im = im[..., :3].copy()
    elif im.ndim == 2:
        im = cv2.cvtColor(im, cv2.COLOR_GRAY2BGR)
    h, w = im.shape[:2]
    m8 = cv2.imread(str(STAR_MASK), cv2.IMREAD_GRAYSCALE)
    if m8 is None:
        return raw, "thiếu mask ✦"
    ys, xs = np.where(m8 > 128)
    m8 = m8[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    # Nano Banana stamps ✦ near the bottom-right corner (~0.82w, ~0.87h).
    y0, y1, x0, x1 = int(h * 0.78), int(h * 0.96), int(w * 0.72), int(w * 0.96)
    region = im[y0:y1, x0:x1].astype(np.float32).mean(2)
    if alpha is not None:
        region[alpha[y0:y1, x0:x1] < 250] = np.nan
        region = np.nan_to_num(region, nan=float(np.nanmedian(region)) if np.isfinite(region).any() else 0)
    k = min(255, (min(h, w) // 6) | 1)
    excess = np.clip(region - cv2.medianBlur(region.astype(np.uint8), k).astype(np.float32), 0, 120)
    best = None
    size = max(16, int(min(h, w) * 0.03))
    while size <= min(region.shape[0], region.shape[1], int(min(h, w) * 0.16)):
        t = cv2.resize(m8, (size, size), interpolation=cv2.INTER_AREA).astype(np.float32)
        r = cv2.matchTemplate(excess, t, cv2.TM_CCORR_NORMED)
        _mn, mx, _l, loc = cv2.minMaxLoc(r)
        if best is None or mx > best[0] + 0.01:
            best = (mx, loc, size)
        size = int(size * 1.06) + 1
    if best is None:
        return raw, "không thấy ✦"
    score, (lx, ly), size = best
    pad = max(4, size // 4)
    sx, sy = x0 + lx - pad, y0 + ly - pad
    if sx < 0 or sy < 0 or sx + size + 2 * pad > w or sy + size + 2 * pad > h:
        return raw, "✦ sát mép, bỏ qua"
    S = size + 2 * pad
    t8 = np.zeros((S, S), np.uint8)
    t8[pad:pad + size, pad:pad + size] = cv2.resize(m8, (size, size), interpolation=cv2.INTER_AREA)
    crop = im[sy:sy + S, sx:sx + S].astype(np.float32)
    g = crop.mean(2)
    core = t8 > 200
    ring = (cv2.dilate(t8, np.ones((9, 9), np.uint8)) > 0) & ~(cv2.dilate(t8, np.ones((3, 3), np.uint8)) > 0)
    rm = float(g[ring].mean()) if ring.any() else 255.0
    a_est = (float(g[core].mean()) - rm) / max(1.0, 255.0 - rm) if core.any() else 0.0
    if score < 0.85 or a_est < 0.15:
        return raw, f"không thấy ✦ (khớp {score:.2f}, độ phủ {a_est:.2f})"
    m = t8.astype(np.float32) / 255

    def energy(rec, rr):
        gg = rec.mean(2).astype(np.float32)
        return float((np.hypot(cv2.Sobel(gg, cv2.CV_32F, 1, 0), cv2.Sobel(gg, cv2.CV_32F, 0, 1)) * rr).sum() / max(rr.sum(), 1))

    pick = None
    for blur in (0.5, 0.9, 1.3):
        tb = cv2.GaussianBlur(m, (0, 0), blur)
        rr = ((tb > .05) & (tb < .95)).astype(np.float32)
        for a_ in np.arange(max(0.05, a_est - 0.1), min(0.8, a_est + 0.1), 0.01):
            a = (a_ * tb)[..., None]
            e = energy((crop - a * 255) / (1 - a), rr)
            if pick is None or e < pick[0]:
                pick = (e, float(a_), blur)
    _e, a_, blur = pick
    a = (a_ * cv2.GaussianBlur(m, (0, 0), blur))[..., None]
    out = im.copy()
    out[sy:sy + S, sx:sx + S] = np.clip((crop - a * 255) / (1 - a), 0, 255).astype(np.uint8)
    rim = cv2.dilate(t8, np.ones((5, 5), np.uint8)) - cv2.erode(t8, np.ones((3, 3), np.uint8))
    rim = (rim > 40).astype(np.uint8) * 255
    full = np.zeros(out.shape[:2], np.uint8)
    full[sy:sy + S, sx:sx + S] = rim
    out = cv2.inpaint(out, full, 3, cv2.INPAINT_TELEA)
    if alpha is not None:
        out = np.dstack([out, alpha])
    ok, buf = cv2.imencode(".png", out)
    return (buf.tobytes() if ok else raw), f"xoá ✦ tại ({sx + pad},{sy + pad}) cỡ {size}px, A={a_:.2f}, khớp {score:.2f}"


# ── jobs ─────────────────────────────────────────────────────────────────────
def job_dir(job_id: str) -> Path:
    if not _JOB_ID_RE.match(job_id or ""):
        raise LayerError("job id sai")
    return JOBS_DIR / job_id


def load_job(job_id: str) -> Optional[dict]:
    p = job_dir(job_id) / "job.json"
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except ValueError:
        return None


def _save(job: dict) -> None:
    d = job_dir(job["id"])
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / "job.json.tmp"
    tmp.write_text(json.dumps(job, ensure_ascii=False), encoding="utf-8")
    tmp.replace(d / "job.json")


def file_path(job_id: str, name: str) -> Path:
    if not _NAME_RE.match(name or "") or name.startswith("."):
        raise LayerError("tên file sai")
    return job_dir(job_id) / name


def _project_for(board_id: Optional[int]) -> Optional[str]:
    from flowboard.services import account_projects  # noqa: PLC0415

    acct = account_projects.current_account()
    if board_id is not None:
        from flowboard.services.pipeline_executor import _project_id_for_board  # noqa: PLC0415

        pid = _project_id_for_board(board_id)
        if pid and account_projects.project_usable(pid, acct):
            return pid
    return account_projects.any_project_of(acct)


async def _image_bytes(media_id: Optional[str], upload_b64: Optional[str]) -> tuple[bytes, str]:
    if upload_b64:
        raw = base64.b64decode(upload_b64.split(",", 1)[-1])
        return raw, ("image/png" if raw[:4] == b"\x89PNG" else "image/jpeg")
    from flowboard.services import media as media_service  # noqa: PLC0415

    mid = media_service.normalize_media_id(media_id or "")
    if not media_service.is_valid_media_id(mid):
        raise LayerError("media_id sai")
    p = media_service.cached_path(mid)
    if p is not None:
        return p.read_bytes(), media_service._mime_from_ext(p.suffix)
    got = await media_service.fetch_and_cache(mid)
    if got is None:
        raise LayerError("không lấy được ảnh nguồn")
    return got[0], got[1]


def start_job(kind: str, *, board_id: Optional[int], media_id: Optional[str], upload_b64: Optional[str],
              aspect: str, prompt: Optional[str], user_id: Optional[int], title: str = "") -> dict:
    if kind not in ("svg", "layers"):
        raise LayerError("kind sai")
    if aspect not in ASPECTS:
        raise LayerError("tỉ lệ sai")
    job = {"id": uuid.uuid4().hex[:12], "kind": kind, "status": "queued", "step": "Đang xếp hàng",
           "board_id": board_id, "media_id": media_id, "aspect": aspect, "title": title[:120],
           "prompt": prompt or None, "user_id": user_id, "created_at": time.time()}
    _save(job)
    d = job_dir(job["id"])
    if upload_b64:
        (d / "source.b64").write_text(upload_b64, encoding="utf-8")
    _tasks[job["id"]] = asyncio.create_task(_run(job["id"]))
    return job


_lock = asyncio.Lock()   # one Flow layer call at a time (lesson 30/11: no parallel bursts)


async def _run(job_id: str) -> None:
    job = load_job(job_id) or {}
    d = job_dir(job_id)

    def step(msg: str, **kw):
        job.update(kw)
        job["step"] = msg
        _save(job)

    try:
        async with _lock:
            step("Đang chuẩn bị ảnh", status="running")
            src_b64 = (d / "source.b64").read_text(encoding="utf-8") if (d / "source.b64").exists() else None
            raw, mime = await _image_bytes(job.get("media_id"), src_b64)
            (d / ("source.png" if mime == "image/png" else "source.jpg")).write_bytes(raw)
            project_id = _project_for(job.get("board_id"))
            if not project_id:
                raise LayerError("Chưa có project Flow cho tài khoản đang dùng")
            from flowboard.services.flow_sdk import get_flow_sdk  # noqa: PLC0415

            step("Đang tải ảnh lên Flow")
            up = await get_flow_sdk().upload_image(base64.b64encode(raw).decode(), mime, project_id,
                                                   file_name=f"layers-{job_id}.png")
            flow_mid = up.get("media_id")
            if not flow_mid:
                raise LayerError(f"upload Flow lỗi: {up.get('error')}")
            before = await credits(project_id)
            if job["kind"] == "svg":
                step("Nano Banana 3 đang dựng SVG nhiều lớp (~1-2 phút)")
                await _do_svg(job, d, project_id, flow_mid)
            else:
                step("Nano Banana 3 đang tách lớp (~15 giây)")
                await _do_layers(job, d, project_id, flow_mid)
            after = await credits(project_id)
            cost = (before - after) if before is not None and after is not None else None
            _log_credits(job, before, after, cost)
            step("Xong", status="done", credits_before=before, credits_after=after, credits_used=cost,
                 finished_at=time.time())
    except Exception as exc:  # noqa: BLE001
        logger.exception("image layer job %s failed", job_id)
        step(f"Lỗi: {exc}", status="failed", error=str(exc)[:500])
    finally:
        _tasks.pop(job_id, None)


def _log_credits(job: dict, before, after, cost) -> None:
    try:
        JOBS_DIR.mkdir(parents=True, exist_ok=True)
        with open(JOBS_DIR / "credits.log", "a", encoding="utf-8") as f:
            f.write(json.dumps({"t": time.strftime("%Y-%m-%d %H:%M:%S"), "job": job["id"], "kind": job["kind"],
                                "aspect": job.get("aspect"), "before": before, "after": after,
                                "used": cost}) + "\n")
    except OSError:
        pass


async def _do_svg(job: dict, d: Path, project_id: str, flow_mid: str) -> None:
    inner = [job.get("prompt") or DEFAULT_SVG_PROMPT, ASPECTS[job["aspect"]], None, None, None, "__CTX__",
             [None, None, [SVG_APPLET_ID, None, SVG_APPLET_VERSION]], None, None, None,
             [[flow_mid, None, None, None, 2]]]
    p = await raw_call(project_id, "NY6MHc", inner, timeout=420)
    if not isinstance(p, list) or not p or not isinstance(p[0], str) or "<svg" not in p[0]:
        raise LayerError("Flow không trả SVG")
    svg = p[0]
    assets = []
    for ent in (p[1] if len(p) > 1 and isinstance(p[1], list) else []):
        name, mime, url = ent[0], ent[1], ent[2]
        if not _NAME_RE.match(str(name)):
            continue
        data = await fetch_public(url)
        note = ""
        if _BG_NAME.search(str(name)):   # ✦ only ever sits on the full-frame background plate
            data, note = unstar_any(data)
        (d / name).write_bytes(data)
        assets.append({"name": name, "mime": mime, "note": note})
    if len(p) > 2 and isinstance(p[2], str) and p[2].startswith("http"):
        try:
            (d / "preview.png").write_bytes(await fetch_public(p[2]))
        except LayerError:
            pass
    (d / "design.svg").write_text(svg, encoding="utf-8")
    job["assets"] = assets
    job["texts"] = re.findall(r"<text[^>]*>([^<]*)", svg)[:60]


async def _do_layers(job: dict, d: Path, project_id: str, flow_mid: str) -> None:
    p = await raw_call(project_id, "b7qELb", [flow_mid, job.get("prompt") or "", "__CTX__"], timeout=240)
    ids = [e[0] for e in (p[0] if isinstance(p, list) and p and isinstance(p[0], list) else [])
           if isinstance(e, list) and e and isinstance(e[0], str)]
    if not ids:
        raise LayerError("Flow không trả lớp nào")
    layers = []
    for i, lid in enumerate(ids):
        g = await raw_call(project_id, "as29s", [lid, None, [1]], need_token=False, timeout=90)
        urls = re.findall(r"https://lh3\.googleusercontent\.com/[A-Za-z0-9_\-/=.]+", json.dumps(g))
        if not urls:
            continue
        u = urls[0]
        last = u.rsplit("/", 1)[-1]
        u = (u.rsplit("=", 1)[0] if "=" in last else u) + "=s0"
        data = await fetch_via_extension(u)
        data, note = unstar_any(data) if i == 0 else (data, "")
        name = f"layer{i}.png"
        (d / name).write_bytes(data)
        layers.append({"name": name, "media_id": lid, "note": note})
    job["layers"] = layers


def public_job(job: dict) -> dict:
    keep = ("id", "kind", "status", "step", "aspect", "title", "error", "assets", "texts", "layers",
            "credits_before", "credits_after", "credits_used", "created_at", "finished_at", "board_id", "exports")
    return {k: job.get(k) for k in keep if k in job}
