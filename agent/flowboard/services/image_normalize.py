"""Nhận mọi định dạng ảnh thường gặp rồi chuẩn hoá về PNG/JPG (hoặc giữ WEBP/PNG/JPG gốc).

Owner 10/12: thả HEIC/HEIF (iPhone), AVIF, GIF (frame đầu), BMP, TIFF, JFIF, SVG,
đuôi viết hoa, ảnh dán clipboard... đều phải nhận. Model (Nano Banana / GPT /
Clawzy / Canva) chỉ ăn JPG/PNG/WEBP nên server chuyển trước khi lưu/gửi:
- giữ nguyên độ phân giải (không resize),
- xoay đúng EXIF (exif_transpose),
- ảnh có alpha / đồ hoạ (GIF, BMP, SVG, TIFF, PNG) -> PNG; ảnh chụp (HEIC, AVIF, JPEG) -> JPG q95,
- JPG/PNG/WEBP không cần xoay -> giữ nguyên byte (không nén lại).
"""
from __future__ import annotations

import io
import logging
import re
import tempfile
from dataclasses import dataclass
from typing import Optional

from PIL import Image, ImageOps, UnidentifiedImageError

logger = logging.getLogger(__name__)

try:  # HEIC/HEIF (AVIF đã có sẵn trong Pillow >= 11.3)
    import pillow_heif

    pillow_heif.register_heif_opener()
except Exception:  # noqa: BLE001
    pillow_heif = None  # type: ignore[assignment]
    logger.warning("pillow-heif not installed: HEIC/HEIF uploads will fail")

Image.MAX_IMAGE_PIXELS = 120_000_000  # ~11k x 11k, chặn decompression bomb

# Kích thước file đầu ra tối đa trước khi chuyển PNG -> JPG (Flow giới hạn 10 MB).
MAX_OUTPUT_BYTES = 10 * 1024 * 1024
SVG_MIN_LONG_SIDE = 1024

_PASSTHROUGH = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}
_EXT = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
_SVG_RE = re.compile(rb"<svg[\s>]", re.I)


class ImageFormatError(ValueError):
    """Bytes không phải ảnh đọc được."""


@dataclass
class NormalizedImage:
    raw: bytes
    mime: str
    filename: str
    source_format: str  # JPEG / PNG / HEIF / AVIF / GIF / BMP / TIFF / SVG ...
    converted: bool


def _looks_like_svg(raw: bytes) -> bool:
    head = raw[:4096].lstrip(b"\xef\xbb\xbf \t\r\n")
    if head[:2] == b"\x1f\x8b":  # svgz
        return False
    return bool(_SVG_RE.search(head)) and (head.startswith(b"<") or head.startswith(b"<?xml"))


def _render_svg(raw: bytes) -> Image.Image:
    try:
        import resvg_py
    except Exception as exc:  # noqa: BLE001
        raise ImageFormatError("SVG chưa được hỗ trợ trên server (thiếu resvg_py)") from exc
    text = raw.decode("utf-8", errors="replace")
    # Thư mục rỗng làm resources_dir: SVG không được đọc file nào trên server.
    with tempfile.TemporaryDirectory() as empty:
        png = bytes(resvg_py.svg_to_bytes(svg_string=text, resources_dir=empty))
        im = Image.open(io.BytesIO(png))
        im.load()
        long_side = max(im.size)
        if 0 < long_side < SVG_MIN_LONG_SIDE:
            # SVG là vector: render lại ở cỡ đủ dùng làm ảnh tham chiếu.
            zoom = SVG_MIN_LONG_SIDE / long_side
            png = bytes(resvg_py.svg_to_bytes(svg_string=text, resources_dir=empty, zoom=zoom))
            im = Image.open(io.BytesIO(png))
            im.load()
    return im


def _has_alpha(im: Image.Image) -> bool:
    if im.mode in ("RGBA", "LA", "PA"):
        return im.getchannel("A").getextrema()[0] < 255
    if im.mode == "P" and "transparency" in im.info:
        return True
    return False


def _encode(im: Image.Image, prefer_png: bool) -> tuple[bytes, str]:
    alpha = _has_alpha(im)
    if alpha or prefer_png:
        out = im.convert("RGBA" if alpha else "RGB")
        buf = io.BytesIO()
        out.save(buf, "PNG", optimize=False, compress_level=6)
        if buf.tell() <= MAX_OUTPUT_BYTES or alpha:
            return buf.getvalue(), "image/png"
    buf = io.BytesIO()
    im.convert("RGB").save(buf, "JPEG", quality=95, subsampling=0, optimize=True)
    return buf.getvalue(), "image/jpeg"


def _stem(filename: Optional[str]) -> str:
    name = (filename or "image").replace("\\", "/").rsplit("/", 1)[-1]
    stem = name.rsplit(".", 1)[0] if "." in name else name
    return stem or "image"


def normalize_image(raw: bytes, filename: Optional[str] = None) -> NormalizedImage:
    """Đọc ảnh bất kỳ định dạng phổ biến -> bytes JPG/PNG/WEBP model ăn được."""
    if not raw:
        raise ImageFormatError("file rỗng")
    stem = _stem(filename)

    if _looks_like_svg(raw):
        im = _render_svg(raw)
        data, mime = _encode(im, prefer_png=True)
        return NormalizedImage(data, mime, stem + _EXT[mime], "SVG", True)

    try:
        im = Image.open(io.BytesIO(raw))
        fmt = (im.format or "").upper()
    except (UnidentifiedImageError, OSError) as exc:
        raise ImageFormatError("không đọc được ảnh (định dạng không hỗ trợ hoặc file hỏng)") from exc

    orientation = 1
    try:
        orientation = int(im.getexif().get(0x0112, 1) or 1)
    except Exception:  # noqa: BLE001
        orientation = 1

    if fmt in _PASSTHROUGH and orientation == 1 and not getattr(im, "is_animated", False):
        mime = _PASSTHROUGH[fmt]
        return NormalizedImage(raw, mime, stem + _EXT[mime], fmt, False)

    try:
        im.seek(0)  # GIF/WEBP/TIFF/HEIF nhiều frame: lấy frame đầu
    except Exception:  # noqa: BLE001
        pass
    try:
        im.load()
        im = ImageOps.exif_transpose(im) or im
    except Exception as exc:  # noqa: BLE001
        raise ImageFormatError(f"không giải mã được ảnh {fmt or '?'}") from exc

    if im.mode in ("I;16", "I;16B", "I;16L", "I", "F"):
        im = im.convert("I").point(lambda v: v * (1 / 256)).convert("L")
    if im.mode == "CMYK":
        im = im.convert("RGB")

    photo = fmt in ("JPEG", "MPO", "HEIF", "HEIC", "AVIF")
    data, mime = _encode(im, prefer_png=not photo)
    logger.info("image_normalize: %s %s -> %s %dx%d %dB", fmt, im.mode, mime, im.width, im.height, len(data))
    return NormalizedImage(data, mime, stem + _EXT[mime], fmt or "?", True)
