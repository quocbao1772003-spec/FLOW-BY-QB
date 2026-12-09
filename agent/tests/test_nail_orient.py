"""Owner 09/12/2026 'ngược design móng': fingers-up shots get a code-turned reference."""
import io

import pytest

from flowboard.services import kanban_photoset as ps


def test_orient_text_removes_image_words_and_swaps_sides_when_turned():
    t = "peach top half near the cuticle, white lower half with polka dots, ladybug on the right"
    assert "top" not in ps.orient_text(t) and "lower" not in ps.orient_text(t)
    assert "cuticle half" in ps.orient_text(t) and "free-edge half" in ps.orient_text(t)
    assert ps.orient_text(t).endswith("on the right")
    assert ps.orient_text(t, turned=True).endswith("on the left")


def test_hand_prompt_ready_never_asks_the_model_to_rotate():
    d = {"top": ["a on the left"] * 5, "bottom": ["b"] * 5}
    old = ps.hand_prompt("X", "almond", d, "02", "top")
    new = ps.hand_prompt("X", "almond", d, "02", "top", ready=True, extra="IMPORTANT: redo")
    assert "rotate each design 180" in old
    assert "rotate each design 180" not in new and "Do not rotate" in new
    assert "a on the right" in new and "IMPORTANT: redo" in new
    # curled shots keep the cuticle-up reference and text
    assert "a on the left" in ps.hand_prompt("X", "almond", d, "06", "top", ready=True)
    assert ps.turned_shot("02") and ps.turned_shot("03") and not ps.turned_shot("06") and not ps.turned_shot("01")


def test_ref_for_shot():
    refs = {"down": "D", "up": "U"}
    assert ps.ref_for_shot(refs, "02") == ("U", True)
    assert ps.ref_for_shot(refs, "06") == ("D", False)
    assert ps.ref_for_shot(refs, None) == ("D", False)
    assert ps.ref_for_shot({"down": "D", "up": None}, "03") == ("D", False)


def test_fix_crop_and_paste_only_touch_the_selection():
    from PIL import Image

    from flowboard.services import kanban_fixnail as fx

    sel, ctx = fx.crop_box(1000, 800, {"x": 0.4, "y": 0.4, "w": 0.1, "h": 0.2})
    assert sel == (400, 320, 500, 480)
    assert ctx[2] - ctx[0] == ctx[3] - ctx[1] and ctx[0] <= 400 and ctx[2] >= 500
    base = Image.new("RGB", (1000, 800), (10, 20, 30))
    red = Image.new("RGB", (512, 512), (250, 0, 0))
    b1, b2 = io.BytesIO(), io.BytesIO()
    base.save(b1, "PNG")
    red.save(b2, "PNG")
    out = Image.open(io.BytesIO(fx.paste_back(b1.getvalue(), b2.getvalue(), sel, ctx))).convert("RGB")
    assert out.getpixel((450, 400))[0] > 200  # inside: edited
    assert out.getpixel((399, 400)) == (10, 20, 30)  # outside: untouched
    assert out.getpixel((450, 481)) == (10, 20, 30)
    with pytest.raises(ValueError):
        fx.crop_box(100, 100, {"x": 0.1, "y": 0.1, "w": 0.01, "h": 0.5})


def test_turn_cells_rotates_each_nail_in_place():
    cv2 = pytest.importorskip("cv2")
    import numpy as np

    from flowboard.services import nail_orient

    img = np.full((600, 1000, 3), 235, np.uint8)
    for r in range(2):
        for c in range(5):
            x0, y0 = 80 + c * 175, 60 + r * 270
            cv2.ellipse(img, (x0 + 60, y0 + 100), (55, 95), 0, 0, 360, (150, 120, 200), -1)
            cv2.circle(img, (x0 + 60, y0 + 30), 14, (20, 20, 200), -1)  # marker near the cuticle (top)
    raw = cv2.imencode(".png", img)[1].tobytes()
    assert len(nail_orient.grid(img)) == 10
    out = cv2.imdecode(np.frombuffer(nail_orient.turn_cells(raw)[0], np.uint8), cv2.IMREAD_COLOR)
    for r in range(2):
        for c in range(5):
            x0, y0 = 80 + c * 175, 60 + r * 270
            top = out[y0 + 15:y0 + 45, x0 + 45:x0 + 75].reshape(-1, 3).mean(0)
            bot = out[y0 + 155:y0 + 185, x0 + 45:x0 + 75].reshape(-1, 3).mean(0)
            assert bot[2] > 180 and bot[0] < 80, (r, c)  # marker moved to the tip end
            assert top[0] > 120, (r, c)  # cuticle end is plain nail now
