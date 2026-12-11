"""Ô chọn model cạnh mọi nút tạo / sửa ảnh (Owner 11/12).

"auto" = luồng dự phòng của worker (NB3 hết lượt -> NB2.1 cùng tài khoản -> xoay
tài khoản). Model cụ thể = chạy đúng model đó (cờ ``_user_model``): hết lượt thì
báo rõ kèm gợi ý model khác, không tự đổi model.
"""
from __future__ import annotations

import os
from typing import Any, Optional

AUTO = "auto"
GPT = "GPT"
LABELS = {
    AUTO: "Tự động",
    "NANO_BANANA_3": "Nano Banana 3",
    "NANO_BANANA_PRO": "Nano Banana PRO",
    "NANO_BANANA_2_1": "Nano Banana 2.1",
    GPT: "GPT Image",
}
FLOW_PICKS = ("NANO_BANANA_3", "NANO_BANANA_PRO", "NANO_BANANA_2_1")


def gpt_model() -> str:
    return os.getenv("FLOWBOARD_DESIGN_GPT_MODEL", "OPENAI:gpt-image-2.6-sunburst")


def norm(v: Any) -> str:
    s = str(v or "").strip()
    if s in LABELS:
        return s
    if s.upper().startswith("OPENAI:") or s.upper() == "GPT":
        return GPT
    return AUTO


def apply(params: dict, pick: Any) -> dict:
    """Request params for the picked model (``auto`` leaves them untouched)."""
    k = norm(pick)
    if k == AUTO:
        return params
    p = dict(params)
    p["_user_model"] = True
    if k == GPT:
        p["image_model"] = gpt_model()
        p.setdefault("quality", "high")
        for x in ("thinking_level", "strict_model", "image_resolution"):
            p.pop(x, None)
    else:
        p["image_model"] = k
        p["strict_model"] = True
        if k != "NANO_BANANA_3":
            p.pop("thinking_level", None)
    return p


def label(model: Optional[str]) -> str:
    k = norm(model) if model else AUTO
    return LABELS.get(k, str(model or ""))


def suggestion(model: Optional[str]) -> str:
    k = norm(model)
    alt = {"NANO_BANANA_3": ("NANO_BANANA_2_1", GPT), "NANO_BANANA_2_1": ("NANO_BANANA_3", GPT),
           "NANO_BANANA_PRO": ("NANO_BANANA_3", "NANO_BANANA_2_1"), GPT: ("NANO_BANANA_3", "NANO_BANANA_2_1")}
    opts = alt.get(k, ("NANO_BANANA_2_1", GPT))
    return " hoặc ".join(LABELS[o] for o in opts) + " (hoặc Tự động)"


def quota_error(model: Optional[str], err: Any) -> str:
    return (f"MODEL_QUOTA: Hết lượt {label(model)} trên các tài khoản Flow, chưa tự đổi model vì bạn đã chọn "
            f"model này. Chọn {suggestion(model)} rồi bấm lại — {str(err)[:160]}")[:500]
