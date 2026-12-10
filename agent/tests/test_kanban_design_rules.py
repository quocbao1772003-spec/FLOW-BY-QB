"""Owner 10/12: ảnh chính quyết định bảng màu + bố cục; cảm hứng chỉ cho hoạ tiết; chấm bi đều; tự chấm + tạo lại 1 lần."""
import asyncio

from flowboard.services import kanban_design as d


def _form():
    return d.normalize_form({
        "palette": [{"hex": "#B5121B"}, {"hex": "#F3D9CF"}, {"hex": "#FFFFFF"}, {"hex": "#7A0A12"}, {"hex": "#F7B6C8"}],
        "motifs": [{"photo": 2, "motif": "small puffy heart", "color": "#C01020"}],
        "top": [{"technique": "dots", "colors": ["#F7B6C8", "#D4AF37"], "desc": "x"}],
    }, 2)


def test_palette_lock_from_main_photo():
    f = _form()
    hexes = [p["hex"] for p in f["palette"]]
    assert len(hexes) == 4 and "#F7B6C8" not in hexes
    for row in ("top", "bottom"):
        for n in f[row]:
            assert set(n["colors"]) <= set(hexes)
    assert f["motifs"] == [{"motif": "small puffy heart", "color": "#B5121B"}]


def test_prompt_uses_only_palette_and_motif_words():
    p = d.design_prompt(_form(), {"key": "SPR27"}, 2, fix="dots uneven")
    assert "only these colours" in p and "small puffy heart in #B5121B" in p
    assert "evenly spaced" in p and "FIX from the previous attempt: dots uneven" in p
    assert "inspiration only" not in p


def test_clawzy_spec_tidy_even_dots_and_palette():
    spec = {"top": [{"base": {"hex": "#F7B6C8"}, "dots": {"size": 4, "density": 10, "hex": "#D4AF37"}}], "bottom": []}
    t = d._tidy_spec(spec, _form())
    n = t["top"][0]
    assert n["base"]["hex"] in {"#B5121B", "#F3D9CF", "#FFFFFF", "#7A0A12"}
    assert n["dots"]["grid"] is True and n["dots"]["size"] <= 2.5 and n["dots"]["density"] <= 5


def test_failed_self_check_regenerates_once(monkeypatch, tmp_path):
    monkeypatch.setattr(d, "JOBS_DIR", tmp_path)
    job = {"id": "testjob01", "collection": {"key": "SPR27", "name": ""}, "inputs": ["m-main", "m-insp"],
           "form": _form(), "analysis": {"status": "done"}, "variants": {}}
    d._save(job)
    calls, scores = [], iter([{"pass": False, "score": 4, "issues": ["make dots even"]},
                              {"pass": True, "score": 8.5}])

    async def make(job_id, j, v, fix):
        calls.append(fix)
        return f"mid{len(calls)}", "NB3", "Tạo từ form", {}

    async def qa(j, mid):
        return next(scores)

    monkeypatch.setattr(d, "_make", make)
    monkeypatch.setattr(d, "qa_check", qa)
    asyncio.run(d._run_variant(job["id"], "nb3"))
    v = d.load(job["id"])["variants"]["nb3"]
    assert calls == ["", "make dots even"]
    assert v["media_id"] == "mid2" and v["qa"]["score"] == 8.5 and "tự chấm 8.5/10 đạt" in v["history"][-1]["note"]


def test_white_corner_mark_removed_nail_untouched():
    import cv2
    import numpy as np

    from flowboard.services import kanban_finish as fin

    im = np.full((1024, 1024, 3), 252, np.uint8)
    cv2.ellipse(im, (790, 700), (40, 90), 0, 0, 360, (30, 20, 170), -1)  # a red nail reaching into the corner
    star = np.array([[860, 820], [872, 856], [908, 868], [872, 880], [860, 916], [848, 880], [812, 868], [848, 856]])
    cv2.polylines(im, [star], True, (244, 244, 244), 2)  # faint Gemini mark
    raw = cv2.imencode(".png", im)[1].tobytes()
    out, note = fin.clean_white_corner(raw)
    res = cv2.imdecode(np.frombuffer(out, np.uint8), cv2.IMREAD_COLOR)
    assert note.startswith("xoá")
    on_star = np.zeros((1024, 1024), np.uint8)
    cv2.polylines(on_star, [star], True, 255, 2)
    assert np.abs(res[on_star > 0].astype(int) - 252).max() <= 1
    assert (res[640:780, 760:820] == im[640:780, 760:820]).all()  # nail pixels unchanged
