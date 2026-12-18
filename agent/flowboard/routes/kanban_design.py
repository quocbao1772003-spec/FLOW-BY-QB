"""Kanban "Thẻ mới" mode 2 — "Tạo ảnh mẫu" API (Owner 10/12/2026). See services/kanban_design.py."""
from __future__ import annotations

from typing import Any, List

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from flowboard.services import kanban_design as kd

router = APIRouter(prefix="/api/kanban/design", tags=["kanban-design"])


def _job(job_id: str) -> dict:
    try:
        return kd.load(job_id)
    except KeyError:
        raise HTTPException(404, "Không tìm thấy phiên tạo ảnh mẫu")


class JobIn(BaseModel):
    media_ids: List[str] = Field(min_length=1, max_length=kd.MAX_INPUTS)
    collection_key: str = Field(min_length=2, max_length=10)
    collection_name: str = Field(default="", max_length=40)


@router.post("/jobs")
async def create_job(body: JobIn):
    from flowboard.services import media as media_service

    for m in body.media_ids:
        if media_service.cached_path(m) is None:
            raise HTTPException(422, "Có ảnh chưa tải lên xong (tải lại)")
    return kd.view(kd.create(body.media_ids, body.collection_key, body.collection_name))


@router.get("/jobs/{job_id}")
def get_job(job_id: str):
    return kd.view(_job(job_id))


@router.post("/jobs/{job_id}/analyze")
async def reanalyze(job_id: str):
    _job(job_id)
    return kd.view(kd.reanalyze(job_id))


class FormIn(BaseModel):
    form: dict[str, Any]


@router.put("/jobs/{job_id}/form")
async def save_form(job_id: str, body: FormIn):
    _job(job_id)
    return kd.view(await kd.save_form(job_id, body.form))


class GenIn(BaseModel):
    variants: List[str] = ["nb3", "gpt", "clawzy"]
    form: dict[str, Any] | None = None
    model: str | None = Field(default=None, max_length=40)


@router.post("/jobs/{job_id}/generate")
async def generate(job_id: str, body: GenIn):
    _job(job_id)
    if body.form:
        await kd.save_form(job_id, body.form)
    try:
        return kd.view(kd.generate(job_id, body.variants, body.model))
    except ValueError as exc:
        raise HTTPException(422, str(exc))


class EditIn(BaseModel):
    box: dict[str, float]
    request: str = Field(min_length=2, max_length=500)
    model: str | None = Field(default=None, max_length=40)


@router.post("/jobs/{job_id}/variants/{variant}/edit")
async def region_edit(job_id: str, variant: str, body: EditIn):
    _job(job_id)
    if not all(k in body.box for k in ("x", "y", "w", "h")):
        raise HTTPException(422, "Vùng chọn thiếu x/y/w/h")
    try:
        return kd.view(kd.edit(job_id, variant, body.box, body.request, body.model))
    except ValueError as exc:
        raise HTTPException(422, str(exc))


class PickIn(BaseModel):
    index: int


@router.post("/jobs/{job_id}/variants/{variant}/pick")
async def pick(job_id: str, variant: str, body: PickIn):
    _job(job_id)
    try:
        return kd.view(await kd.pick_history(job_id, variant, body.index))
    except ValueError as exc:
        raise HTTPException(422, str(exc))


# ── chế độ B "Redesign theo chủ đề" (Owner 11/12/2026) — services/kanban_theme.py ──

@router.get("/templates")
async def list_templates():
    from flowboard.services import kanban_theme as kt

    return {"templates": kt.templates()}


class ThemeJobIn(BaseModel):
    media_id: str = Field(min_length=4, max_length=80)
    theme: str = Field(min_length=2, max_length=600)
    template: str = Field(min_length=3, max_length=40)
    collection_key: str = Field(min_length=2, max_length=10)
    collection_name: str = Field(default="", max_length=40)


@router.post("/theme/jobs")
async def create_theme_job(body: ThemeJobIn):
    from flowboard.services import kanban_theme as kt
    from flowboard.services import media as media_service

    if media_service.cached_path(body.media_id) is None:
        raise HTTPException(422, "Ảnh chưa tải lên xong (tải lại)")
    try:
        return kd.view(kt.create(body.media_id, body.theme, body.template, body.collection_key, body.collection_name))
    except ValueError as exc:
        raise HTTPException(422, str(exc))


class ThemeAnalyzeIn(BaseModel):
    theme: str | None = Field(default=None, max_length=600)
    template: str | None = Field(default=None, max_length=40)


@router.post("/theme/jobs/{job_id}/analyze")
async def theme_reanalyze(job_id: str, body: ThemeAnalyzeIn):
    from flowboard.services import kanban_theme as kt

    _job(job_id)
    try:
        return kd.view(kt.reanalyze(job_id, body.theme, body.template))
    except ValueError as exc:
        raise HTTPException(422, str(exc))


class ThemeGenIn(BaseModel):
    variants: List[str] = ["gpt", "nb3"]
    form: dict[str, Any] | None = None
    template: str | None = Field(default=None, max_length=40)
    model: str | None = Field(default=None, max_length=40)
    # Owner 12/12: False (default) = keep the nail shape the model drew; True = old "Đặt lên khuôn chuẩn" fit
    fit: bool = False


@router.post("/theme/jobs/{job_id}/generate")
async def theme_generate(job_id: str, body: ThemeGenIn):
    from flowboard.services import kanban_theme as kt

    job = _job(job_id)
    if job.get("mode") != "theme":
        raise HTTPException(422, "Phiên này không phải Redesign theo chủ đề")
    try:
        if body.template and body.template != job.get("template"):
            key = kt.template(body.template)["key"]

            def f(j):
                j["template"] = key
            await kd._update(job_id, f)
        if body.form:
            await kt.save_form(job_id, body.form)
        return kd.view(kt.generate(job_id, body.variants, body.model, body.fit))
    except ValueError as exc:
        raise HTTPException(422, str(exc))


# ── chế độ C "Móng chân matching" (Owner 18/12/2026) — services/kanban_toe.py ──

class ToeJobIn(BaseModel):
    media_id: str = Field(min_length=4, max_length=80)
    collection_key: str = Field(min_length=2, max_length=10)
    collection_name: str = Field(default="", max_length=40)
    note: str = Field(default="", max_length=400)


@router.post("/toe/jobs")
async def create_toe_job(body: ToeJobIn):
    from flowboard.services import kanban_toe as kto
    from flowboard.services import media as media_service

    if media_service.cached_path(body.media_id) is None:
        raise HTTPException(422, "Ảnh tay chưa tải lên xong (tải lại)")
    return kd.view(kto.create(body.media_id, body.collection_key, body.collection_name, body.note))


class ToeGenIn(BaseModel):
    variants: List[str] = ["gpt"]  # Owner 18/12 v2: ChatGPT only
    model: str | None = Field(default=None, max_length=40)


@router.post("/toe/jobs/{job_id}/generate")
async def toe_generate(job_id: str, body: ToeGenIn):
    from flowboard.services import kanban_toe as kto

    job = _job(job_id)
    if job.get("mode") != "toe":
        raise HTTPException(422, "Phiên này không phải Móng chân matching")
    try:
        return kd.view(kto.generate(job_id, body.variants, body.model))
    except ValueError as exc:
        raise HTTPException(422, str(exc))


@router.get("/toe/base")
async def toe_base():
    from flowboard.services import kanban_toe as kto

    return {"media_id": kto.base_media()}
