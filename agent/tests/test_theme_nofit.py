import io

from PIL import Image

from flowboard.routes.kanban_design import ThemeGenIn
from flowboard.services import kanban_theme as kt


def test_fit_flag_default_off():
    assert ThemeGenIn.model_fields["fit"].default is False


def test_place_raw_keeps_pixels():
    im = Image.new("RGB", (1080, 1080), (250, 244, 246))
    im.putpixel((500, 500), (10, 20, 30))
    b = io.BytesIO(); im.save(b, "PNG")
    out, info = kt.finalize_job(b.getvalue(), {"template": "x"})
    assert info["fit"] == "none"
    assert Image.open(io.BytesIO(out)).getpixel((500, 500)) == (10, 20, 30)


def test_photoset_parallel_default(monkeypatch):
    from flowboard.services import kanban_photoset as ps
    monkeypatch.delenv("FLOWBOARD_PHOTOSET_PARALLEL", raising=False)
    assert ps.parallel_cards() == 3
    monkeypatch.setenv("FLOWBOARD_PHOTOSET_PARALLEL", "1")
    assert ps.parallel_cards() == 1
