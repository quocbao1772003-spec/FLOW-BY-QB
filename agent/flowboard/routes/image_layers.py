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
