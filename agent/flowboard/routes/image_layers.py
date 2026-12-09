"""Nano Banana 3 image layers / layered SVG (Flow Tools) — admin probe.

Flow's mini-app SDK exposes ``Flow.generate.imageLayers`` (rpc b7qELb) and
``Flow.generate.svgLayers`` (rpc NY6MHc). Neither has a REST twin, so the
extension fires them as raw batchexecute calls inside the Flow tab
(``/v1/flow/boqRaw``). This route is the admin-only door to that: it sends an
inner payload with placeholders (``"__CTX__"``, ``"__TOKEN__"``,
``"__SEED__"``) and returns the raw reply for parsing.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from flowboard.services import access
from flowboard.services.flow_client import flow_client
from flowboard.services.flow_sdk import FLOW_API_BASE

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/image-layers", tags=["image-layers"],
                   dependencies=[Depends(access.require_admin)])

RAW_URL = f"{FLOW_API_BASE}/v1/flow/boqRaw"


class RawBody(BaseModel):
    rpc_id: str = Field(default="", pattern=r"^([A-Za-z0-9]{4,12})?$")
    inner: Any = None
    fetch_url: Optional[str] = None
    project_id: Optional[str] = None
    board_id: Optional[int] = None
    actions: Optional[list[str]] = None
    asset_id: Optional[str] = None
    need_token: bool = True
    ctx_project_id: bool = True
    timeout: float = 240.0


def _project_for(body: RawBody) -> str:
    if body.project_id:
        return body.project_id
    if body.board_id is not None:
        from flowboard.services.pipeline_executor import _project_id_for_board

        pid = _project_id_for_board(body.board_id)
        if pid:
            return pid
    raise HTTPException(400, "project_id or a board with a Flow project is required")


def parse_frames(text: str) -> list[Any]:
    """Split a batchexecute ``rt=c`` reply into its JSON frames, decoding the
    inner payload strings of ``wrb.fr`` entries."""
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


@router.post("/raw")
async def raw_call(body: RawBody):
    project_id = _project_for(body)
    params = {
        "projectId": project_id,
        "rpcId": body.rpc_id,
        "inner": body.inner,
        "actions": body.actions,
        "assetId": body.asset_id,
        "needToken": body.need_token,
        "ctxProjectId": body.ctx_project_id,
        "fetchUrl": body.fetch_url,
    }
    resp = await flow_client.api_request(url=RAW_URL, method="POST", body=params,
                                         timeout=body.timeout)
    if not isinstance(resp, dict) or resp.get("error"):
        raise HTTPException(502, detail=resp)
    data = resp.get("data") or {}
    if body.fetch_url:
        return {"status": data.get("status"), "mime": data.get("mime"), "base64": data.get("base64")}
    text = data.get("text") or ""
    return {"status": data.get("status"), "action": data.get("action"),
            "project_id": project_id, "frames": parse_frames(text),
            "text_len": len(text)}


@router.post("/reload-extension")
async def reload_extension():
    """Ask the connected extension to chrome.runtime.reload() itself (picks up
    a freshly copied unpacked build). Needs extension >= 0.2.7."""
    resp = await flow_client._send("reload_extension", {}, timeout=15)
    return resp


# ── jobs for the ad editor (any signed-in user; a job belongs to its maker) ──
from fastapi.responses import FileResponse, Response  # noqa: E402

from flowboard.services import image_layers as layers_service  # noqa: E402
from flowboard.services import users  # noqa: E402

jobs_router = APIRouter(prefix="/api/layer-jobs", tags=["image-layers"])


class JobBody(BaseModel):
    kind: str = Field(default="svg", pattern=r"^(svg|layers)$")
    aspect: str = Field(default="4:5", pattern=r"^(1:1|4:5|3:4|9:16)$")
    board_id: Optional[int] = None
    media_id: Optional[str] = None
    image_b64: Optional[str] = Field(default=None, max_length=30_000_000)
    prompt: Optional[str] = Field(default=None, max_length=2000)
    title: str = Field(default="", max_length=200)


class ExportBody(BaseModel):
    png_b64: str = Field(max_length=40_000_000)
    name: str = Field(default="export", pattern=r"^[A-Za-z0-9_-]{1,60}$")
    design_svg: Optional[str] = Field(default=None, max_length=20_000_000)


def _me_id() -> Optional[int]:
    return users.current_user_id.get() if users.auth_enabled() else None


def _own(job_id: str) -> dict:
    try:
        job = layers_service.load_job(job_id)
    except layers_service.LayerError:
        job = None
    if not job:
        raise HTTPException(404, "không có job")
    me = access.me()
    if me is not None and me.role != "admin" and job.get("user_id") not in (None, me.id):
        raise HTTPException(403, "job của người khác")
    return job


@jobs_router.post("")
async def create_job(body: JobBody):
    if body.board_id is not None:
        access.require_board(body.board_id)
    if not body.media_id and not body.image_b64:
        raise HTTPException(400, "cần media_id hoặc image_b64")
    try:
        job = layers_service.start_job(body.kind, board_id=body.board_id, media_id=body.media_id,
                                       upload_b64=body.image_b64, aspect=body.aspect, prompt=body.prompt,
                                       user_id=_me_id(), title=body.title)
    except layers_service.LayerError as exc:
        raise HTTPException(400, str(exc)) from exc
    return layers_service.public_job(job)


@jobs_router.get("")
async def list_jobs(limit: int = 30):
    me = access.me()
    out = []
    root = layers_service.JOBS_DIR
    if root.exists():
        for d in sorted(root.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
            if not d.is_dir():
                continue
            job = layers_service.load_job(d.name) if layers_service._JOB_ID_RE.match(d.name) else None
            if not job or (me is not None and me.role != "admin" and job.get("user_id") != me.id):
                continue
            out.append(layers_service.public_job(job))
            if len(out) >= max(1, min(limit, 100)):
                break
    return {"items": out}


@jobs_router.get("/{job_id}")
async def get_job(job_id: str):
    return layers_service.public_job(_own(job_id))


@jobs_router.get("/{job_id}/files/{name}")
async def job_file(job_id: str, name: str):
    _own(job_id)
    try:
        p = layers_service.file_path(job_id, name)
    except layers_service.LayerError as exc:
        raise HTTPException(400, str(exc)) from exc
    if not p.exists() or not p.is_file():
        raise HTTPException(404, "không có file")
    if p.suffix == ".svg":
        return Response(p.read_bytes(), media_type="image/svg+xml", headers={"Cache-Control": "private, max-age=60"})
    return FileResponse(str(p), headers={"Cache-Control": "private, max-age=86400"})


@jobs_router.post("/{job_id}/export")
async def save_export(job_id: str, body: ExportBody):
    import base64 as _b64
    import time as _t

    job = _own(job_id)
    raw = _b64.b64decode(body.png_b64.split(",", 1)[-1])
    if raw[:4] != b"\x89PNG":
        raise HTTPException(400, "cần PNG")
    d = layers_service.job_dir(job_id)
    name = f"{body.name}-{int(_t.time())}.png"
    (d / name).write_bytes(raw)
    if body.design_svg:
        (d / "edited.svg").write_text(body.design_svg, encoding="utf-8")
    exports = list(job.get("exports") or [])
    exports.append(name)
    job["exports"] = exports[-30:]
    layers_service._save(job)
    return {"name": name, "url": f"/api/layer-jobs/{job_id}/files/{name}"}
