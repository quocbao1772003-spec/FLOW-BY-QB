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
