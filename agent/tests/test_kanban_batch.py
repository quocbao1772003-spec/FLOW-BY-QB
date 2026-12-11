"""Redesign hàng loạt: hàng đợi phân tích + 2 làn ảnh, dừng / chạy lại từng SKU."""
import asyncio

from flowboard.services import kanban_batch as kbt
from flowboard.services import kanban_design as kd
from flowboard.services import kanban_palette as kp
from flowboard.services import kanban_theme as kt


def _setup(monkeypatch, tmp_path):
    monkeypatch.setattr(kd, "JOBS_DIR", tmp_path / "jobs")
    monkeypatch.setattr(kbt, "DIR", tmp_path / "batch")
    monkeypatch.setattr(kbt, "GAP", (0.0, 0.0))
    monkeypatch.setattr(kbt, "kick", lambda: None)
    kbt._NEXT_AT.update(flow=0.0, gpt=0.0)
    created, gens = [], []

    def fake_create(media_id, theme, template_key, ck, cn, palettes=None, avoid=None):
        job = {"id": f"job{len(created):06d}", "mode": "theme", "inputs": [media_id], "theme": theme,
               "template": template_key, "collection": {"key": ck, "name": cn}, "form": None,
               "analysis": {"status": "running"}, "variants": {}, "palette_plan": palettes, "palette_avoid": avoid}
        kd._save(job)
        created.append(job["id"])
        return job

    def fake_generate(job_id, variants, model=None):
        gens.append((job_id, variants[0], model))
        job = kd.load(job_id)
        job["variants"][variants[0]] = {"status": "running"}
        kd._save(job)
        return job

    monkeypatch.setattr(kt, "create", fake_create)
    monkeypatch.setattr(kt, "generate", fake_generate)

    async def fake_plan(theme, n):
        return {"palettes": [{"hexes": h, "sub_theme_vi": name} for name, h in kp.FALLBACK[:3 * n]]}

    monkeypatch.setattr(kp, "plan_palettes", fake_plan)
    return created, gens


def _plan(bid):
    """The runner plans the lot palettes in a background task; tests run it inline."""
    asyncio.run(kbt._plan(bid))


def _finish_analysis(jid, n=3):
    job = kd.load(jid)
    job["analysis"] = {"status": "done"}
    job["options"] = [{"palette": []} for _ in range(n)]
    job["form"] = {}
    kd._save(job)


def _finish_running(jid):
    job = kd.load(jid)
    for cur in job["variants"].values():
        if cur["status"] == "running":
            cur.update(status="done", media_id="m")
    kd._save(job)


def test_batch_queues_analysis_then_six_images(monkeypatch, tmp_path):
    created, gens = _setup(monkeypatch, tmp_path)
    b = kbt.create([{"media_id": f"m{i}", "sku": f"QB_VLT_0{i + 3}"} for i in range(3)],
                   {"key": "VLT", "name": "Valentine 2027"}, "almond-medium")
    assert [it["plan"] for it in b["items"]][0] == ["gpt_0", "nb3_0", "gpt_1", "nb3_1", "gpt_2", "nb3_2"]
    asyncio.run(kbt._tick())
    assert not created  # Owner 11/12 v3: palettes of the whole lot are planned before any analysis
    _plan(b["id"])
    assert len(kbt.load(b["id"])["palettes"]) == 9
    asyncio.run(kbt._tick())
    j0 = kd.load("job000000")
    assert [p["hexes"] for p in j0["palette_plan"]] == [h for _, h in kp.FALLBACK[:3]]
    assert len(j0["palette_avoid"]) == 6 and j0["palette_avoid"][0]["label"].endswith("PA1")
    assert len(created) == kbt.ANALYZE_CONC, [(i["state"], i["error"]) for i in kbt.load(b["id"])["items"]]  # LLM limit: 2 analyses at a time
    assert kd.load("job000000")["theme"].startswith("Valentine 2027")
    for _ in range(40):
        for jid in list(created):
            if (kd.load(jid).get("analysis") or {}).get("status") == "running":
                _finish_analysis(jid)
            _finish_running(jid)
        asyncio.run(kbt._tick())
        kbt._NEXT_AT.update(flow=0.0, gpt=0.0)
    b = kbt.load(b["id"])
    assert [it["state"] for it in b["items"]] == ["done"] * 3
    assert len(gens) == 18 and len({(j, v) for j, v, _ in gens}) == 18


def test_lane_runs_one_command_at_a_time_and_stop(monkeypatch, tmp_path):
    created, gens = _setup(monkeypatch, tmp_path)
    b = kbt.create([{"media_id": "m0", "sku": "A_X_01"}, {"media_id": "m1", "sku": "A_X_02"}],
                   {"key": "X", "name": "X"}, "almond-medium", model="NANO_BANANA_2_1")
    assert b["items"][0]["plan"] == ["nb3_0", "nb3_1", "nb3_2"]  # a Flow model picked -> no GPT images
    _plan(b["id"])
    asyncio.run(kbt._tick())
    for jid in created:
        _finish_analysis(jid)
    asyncio.run(kbt._tick())
    asyncio.run(kbt._tick())
    flow = [g for g in gens if g[1].startswith("nb3")]
    assert len(flow) == 1 and flow[0][2] == "NANO_BANANA_2_1"  # previous one still running -> lane waits
    asyncio.run(kbt.stop(b["id"], 0 if flow[0][0] == "job000000" else 1))
    b = kbt.load(b["id"])
    assert "stopped" in [it["state"] for it in b["items"]]
    asyncio.run(kbt.retry(b["id"], [it["state"] for it in b["items"]].index("stopped")))
    assert "stopped" not in [it["state"] for it in kbt.load(b["id"])["items"]]


def test_batch_rejects_duplicate_sku(monkeypatch, tmp_path):
    _setup(monkeypatch, tmp_path)
    import pytest

    with pytest.raises(ValueError):
        kbt.create([{"media_id": "a1", "sku": "S1"}, {"media_id": "a2", "sku": "s1"}], {"key": "X"}, "almond-medium")
