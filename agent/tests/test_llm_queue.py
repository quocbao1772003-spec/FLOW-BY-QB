"""Claude jobs on the main PC + 9router fallback (Owner 11/12/2026)."""
import asyncio

import pytest

from flowboard.services import claude_cli
from flowboard.services import llm_queue as q


@pytest.fixture(autouse=True)
def _on(monkeypatch):
    monkeypatch.setenv("FLOWBOARD_CLAUDE_VIA", "main_pc")
    q._jobs.clear()
    q._seen.clear()
    q._wakeup = None
    yield


def test_offline_worker_falls_back_immediately():
    with pytest.raises(q.Fallback):
        asyncio.run(q.run("hi", feature="planner"))


def test_vision_job_goes_to_worker_with_opus(tmp_path):
    img = tmp_path / "a.png"
    img.write_bytes(b"\x89PNG\r\n\x1a\nxx")

    async def main():
        q._touch("main-pc")
        t = asyncio.ensure_future(q.run("read", system_prompt="sys", attachments=[str(img)], feature="vision"))
        job = await q.claim("main-pc", 2)
        assert job["model"] == "claude-opus-5-5" and job["attachments"] == ["a.png"]
        assert q.attachment(job["id"], 0) == img.resolve()
        q.heartbeat(job["id"], "main-pc")
        q.complete(job["id"], '{"ok": 1}', "main-pc", 3.2, "claude-opus-5-5")
        out = await t
        return out, q.SOURCE.get()

    out, _ = asyncio.run(main())
    assert out == '{"ok": 1}'


def test_text_job_uses_sonnet_and_worker_failure_falls_back():
    async def main():
        q._touch("main-pc")
        t = asyncio.ensure_future(q.run("plan", feature="planner"))
        job = await q.claim("main-pc", 2)
        assert job["model"] == "claude-sonnet-5-5"
        q.fail(job["id"], "usage limit", "main-pc")
        with pytest.raises(q.Fallback):
            await t

    asyncio.run(main())


def test_unclaimed_job_falls_back(monkeypatch):
    monkeypatch.setattr(q, "CLAIM_WAIT_S", 1)

    async def main():
        q._touch("main-pc")
        with pytest.raises(q.Fallback):
            await q.run("x", feature="planner", timeout=5)

    asyncio.run(main())


def test_claude_cli_runs_9router_backup_with_vision_model(monkeypatch, tmp_path):
    img = tmp_path / "a.png"
    img.write_bytes(b"x")
    seen = []

    async def fake_local(prompt, sysp, atts, timeout, model):
        seen.append(model)
        if model == "claude-opus-5-5":
            raise claude_cli.ClaudeCliError("model not found")
        return "ok"

    monkeypatch.setattr(claude_cli, "_run_local", fake_local)

    async def main():
        tok = q.FEATURE.set("vision")
        try:
            out = await claude_cli.run_claude("read", attachments=[str(img)])
            return out, q.SOURCE.get()
        finally:
            q.FEATURE.reset(tok)

    out, src = asyncio.run(main())
    assert out == "ok" and seen == ["claude-opus-5-5", "claude-sonnet-5-5"]
    assert src == "9router dự phòng · claude-sonnet-5-5"


def test_local_backup_passes_model_and_attachments(monkeypatch, tmp_path):
    import json
    import subprocess

    img = tmp_path / "a.png"
    img.write_bytes(b"x")
    got = {}

    class R:
        returncode = 0
        stdout = json.dumps({"result": "ok", "is_error": False}).encode()
        stderr = b""

    def fake_run(args, **kw):
        got["args"], got["input"] = args, kw.get("input")
        return R()

    monkeypatch.setattr(subprocess, "run", fake_run)
    monkeypatch.setattr(claude_cli, "resolve_cli_binary", lambda *a: "claude")
    out = asyncio.run(claude_cli._run_local("read", None, [str(img)], 30, "claude-opus-5-5"))
    assert out == "ok"
    assert got["args"][got["args"].index("--model") + 1] == "claude-opus-5-5"
    assert b"@" in got["input"]
