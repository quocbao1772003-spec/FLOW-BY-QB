"""16/12/2026: the AI-pill step must not skip the ✦ test (box shot lost its star that way)."""
import cv2
import numpy as np

from flowboard.services import kanban_finish as fin


def _frame_with_star(alpha=0.30, pill=False):
    rng = np.random.default_rng(1)
    im = (np.full((2048, 2048, 3), 150, np.uint8) + rng.integers(0, 4, (2048, 2048, 3), dtype=np.uint8)).astype(np.uint8)
    m8 = cv2.imread(str(fin.STAR_MASK), cv2.IMREAD_GRAYSCALE)
    s = m8.shape[0]
    a = (m8.astype(np.float32) / 255 * alpha)[..., None]
    crop = im[fin.STAR_XY:fin.STAR_XY + s, fin.STAR_XY:fin.STAR_XY + s].astype(np.float32)
    im[fin.STAR_XY:fin.STAR_XY + s, fin.STAR_XY:fin.STAR_XY + s] = (crop * (1 - a) + 255 * a).astype(np.uint8)
    if pill:  # dark edge like the lipstick: trips the grey-pill detector
        cv2.rectangle(im, (1850, 1850), (1945, 1887), (60, 60, 60), -1)
    ok, buf = cv2.imencode(".png", im)
    return buf.tobytes()


def _decode(png):
    return cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)


def test_star_removed():
    out, note = fin.clean(_frame_with_star())
    assert "xoá dấu ✦" in note and fin.STAR_LEFT_NOTE not in note
    assert fin.residual_star(_decode(out)) < 10


def test_star_removed_even_when_pill_detected():
    out, note = fin.clean(_frame_with_star(pill=True))
    assert "xoá dấu ✦" in note, note
    assert fin.residual_star(_decode(out)) < 10


def test_clean_frame_untouched():
    out, note = fin.clean(_frame_with_star(alpha=0.0))
    assert "không thấy" in note


def test_low_res_raw_flagged_not_upscaled():
    import io

    from PIL import Image

    b = io.BytesIO()
    Image.new("RGB", (512, 512), "white").save(b, "PNG")
    raw = b.getvalue()
    out, note = fin.clean(raw)
    assert fin.LOWRES_NOTE in note and out == raw


def test_low_res_never_auto_retried():
    """Owner rule 17/12: one generation per image; LOW_RES must not be an auto-retry marker."""
    from flowboard.services import kanban as kb
    from flowboard.services import kanban_photoset as ps

    err = kb.LOW_ERR.upper()
    assert not any(m in err for m in ps.RETRY_MARKERS)
