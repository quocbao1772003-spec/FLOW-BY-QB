"""Owner 10/12: nhận mọi định dạng ảnh phổ biến, chuyển JPG/PNG, giữ độ phân giải, xoay EXIF."""
from __future__ import annotations

import io

import pytest
from PIL import Image

from flowboard.services.image_normalize import ImageFormatError, normalize_image

pillow_heif = pytest.importorskip("pillow_heif")
pillow_heif.register_heif_opener()


def _img(w=300, h=200, mode="RGB", color=(240, 190, 200)):
    return Image.new(mode, (w, h), color)


def _save(im, fmt, **kw):
    buf = io.BytesIO()
    im.save(buf, fmt, **kw)
    return buf.getvalue()


def _open(raw):
    return Image.open(io.BytesIO(raw))


@pytest.mark.parametrize("fmt,name,mime", [
    ("HEIF", "IMG_0001.HEIC", "image/jpeg"),
    ("AVIF", "a.avif", "image/jpeg"),
    ("BMP", "a.BMP", "image/png"),
    ("TIFF", "a.tif", "image/png"),
])
def test_converts_keeps_resolution(fmt, name, mime):
    n = normalize_image(_save(_img(), fmt), name)
    assert n.mime == mime and n.converted
    assert _open(n.raw).size == (300, 200)
    assert n.filename.rsplit(".", 1)[0] == name.rsplit(".", 1)[0]


def test_gif_first_frame():
    frames = [_img(color=(255, 0, 0)), _img(color=(0, 0, 255))]
    raw = _save(frames[0], "GIF", save_all=True, append_images=frames[1:], duration=100)
    n = normalize_image(raw, "x.gif")
    im = _open(n.raw).convert("RGB")
    assert n.mime == "image/png" and im.getpixel((5, 5))[0] > 200


def test_exif_rotation_applied():
    ex = Image.Exif()
    ex[0x0112] = 6
    n = normalize_image(_save(_img(), "JPEG", exif=ex.tobytes()), "r.JPG")
    assert n.mime == "image/jpeg" and _open(n.raw).size == (200, 300)


def test_passthrough_untouched():
    raw = _save(_img(), "PNG")
    n = normalize_image(raw, "a.png")
    assert n.raw == raw and not n.converted


def test_alpha_kept_as_png():
    n = normalize_image(_save(_img(mode="RGBA", color=(1, 2, 3, 0)), "WEBP", lossless=True) , "a.webp")
    assert n.mime == "image/webp"  # webp tĩnh giữ nguyên
    n = normalize_image(_save(_img(mode="RGBA", color=(1, 2, 3, 0)), "TIFF"), "a.tiff")
    assert n.mime == "image/png" and _open(n.raw).mode == "RGBA"


def test_svg_rasterized_and_no_local_files():
    svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50" fill="red"/><image href="file:///etc/passwd" width="9" height="9"/></svg>'
    n = normalize_image(svg, "logo.SVG")
    assert n.mime == "image/png" and max(_open(n.raw).size) >= 1024


def test_rejects_non_image():
    with pytest.raises(ImageFormatError):
        normalize_image(b"hello world, not an image at all", "a.txt")


def test_upload_local_accepts_heic_with_empty_content_type(client):
    raw = _save(_img(), "HEIF")
    r = client.post("/api/upload-local", files={"file": ("IMG_1.HEIC", raw, "application/octet-stream")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["mime"] == "image/jpeg" and body["width"] == 300 and body["height"] == 200
