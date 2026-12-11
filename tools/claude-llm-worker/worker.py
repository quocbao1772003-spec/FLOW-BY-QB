"""Claude LLM worker — MAIN PC (Owner 11/12/2026).

Flowboard (server) queues every Claude call (vision "AI đọc 5 móng", AI chấm, auto_prompt, planner, chat,
assistant). This worker long-polls the queue and runs ``claude -p`` with the Claude subscription Orca is
signed in with here (profile from C:/ProgramData/handora-claude/claude_env.py → CLAUDE_CONFIG_DIR of the
selected Orca profile; ANTHROPIC_* removed, so never 9router). The server keeps 9router only as a backup
when this worker is off / slow / failing.

Loop (2 jobs in parallel):
  POST {FLOWBOARD_URL}/api/llm-queue/claim (long poll, admin token)
  → download attachments → ram_guard wait → claude -p --model <job model> → POST /jobs/{id}/done
  (or /fail → the server runs that job through 9router).

Run:  python worker.py          (forever; hidden by run-hidden.vbs, task 'Handora Claude LLM Worker')
      python worker.py --once   (one job then exit)
Token: env FLOWBOARD_URL / FLOWBOARD_TOKEN, else ~/.claude.json (mcpServers.flowboard.env). Never printed.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request

HOME = os.environ.get("CLAUDE_LLM_HOME", r"C:\ProgramData\handora-claude-llm")
WORK = os.path.join(HOME, "work")
LOG = os.path.join(HOME, "worker.log")
LOCK = os.path.join(HOME, "worker.lock")
WORKER = (os.environ.get("CLAUDE_LLM_WORKER") or socket.gethostname())[:60]
TIMEOUT = int(os.environ.get("CLAUDE_LLM_TIMEOUT", "600"))
PARALLEL = int(os.environ.get("CLAUDE_LLM_PARALLEL", "2"))

sys.path.insert(0, r"C:\ProgramData\handora-claude")
import claude_env as ce  # noqa: E402

try:
    sys.path.insert(0, r"C:\ProgramData\handora-ram")
    import ram_guard as _rg  # noqa: E402
except Exception:  # noqa: BLE001
    _rg = None

os.makedirs(WORK, exist_ok=True)
_log_lock = threading.Lock()


def log(msg: str) -> None:
    line = f"{dt.datetime.now():%Y-%m-%d %H:%M:%S} {msg}"
    with _log_lock:
        try:
            if os.path.exists(LOG) and os.path.getsize(LOG) > 5_000_000:
                shutil.move(LOG, LOG + ".1")
            with open(LOG, "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except OSError:
            pass
    print(line, flush=True)


def _cfg() -> tuple[str, str]:
    url, tok = os.environ.get("FLOWBOARD_URL"), os.environ.get("FLOWBOARD_TOKEN")
    if url and tok:
        return url.rstrip("/"), tok
    cfg = json.load(open(os.path.expanduser("~/.claude.json"), encoding="utf-8"))

    def find(o):
        if isinstance(o, dict):
            fb = o.get("flowboard")
            if isinstance(fb, dict) and isinstance(fb.get("env"), dict):
                return fb["env"]
            for v in o.values():
                r = find(v)
                if r:
                    return r
        return None

    env = find(cfg) or {}
    return env["FLOWBOARD_URL"].rstrip("/"), env["FLOWBOARD_TOKEN"]


BASE, TOKEN = _cfg()


def call(method: str, path: str, body=None, raw=False, timeout=90):
    headers = {"Authorization": "Bearer " + TOKEN, "User-Agent": "claude-llm-worker"}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        b = r.read()
    return b if raw else json.loads(b or b"{}")


def _beat(jid: int, stop: threading.Event) -> None:
    while not stop.wait(30):
        try:
            call("POST", f"/api/llm-queue/jobs/{jid}/heartbeat?worker={WORKER}", timeout=30)
        except Exception:  # noqa: BLE001
            pass


def do_job(job: dict) -> None:
    jid = job["id"]
    work = os.path.join(WORK, f"j{jid}_{int(time.time())}")
    os.makedirs(work, exist_ok=True)
    stop = threading.Event()
    threading.Thread(target=_beat, args=(jid, stop), daemon=True).start()
    t0 = time.time()
    try:
        paths = []
        for i, name in enumerate(job.get("attachments") or []):
            safe = "".join(c for c in name if c.isalnum() or c in "._-")[:80] or f"in{i}.png"
            p = os.path.join(work, f"{i}_{safe}")
            with open(p, "wb") as f:
                f.write(call("GET", f"/api/llm-queue/jobs/{jid}/input/{i}", raw=True, timeout=120))
            paths.append(p)
        if _rg:
            _rg.wait(0.3, f"claude-llm-{jid}", max_wait=30)  # claude -p ~250 MB
        prompt = job.get("prompt") or ""
        if paths:
            prompt = (prompt + "\n\n" if prompt else "") + " ".join("@" + p for p in paths)
        model = job["model"]
        args = [ce.exe(), "-p", "--output-format", "json", "--model", model, "--strict-mcp-config",
                "--disallowedTools", "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Task,PowerShell"]
        sp = job.get("system_prompt") or ""
        if sp:
            args += ["--system-prompt" if job.get("system_mode") == "replace" else "--append-system-prompt", sp]
        if paths:
            args += ["--add-dir", work, "--permission-mode", "bypassPermissions"]
        r = subprocess.run(args, input=prompt.encode("utf-8"), capture_output=True, timeout=TIMEOUT, cwd=work,
                           env=ce.env(), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        out = r.stdout.decode("utf-8", "replace").strip()
        err = r.stderr.decode("utf-8", "replace").strip()
        try:
            env = json.loads(out)
        except ValueError:
            env = None
        secs = round(time.time() - t0, 1)
        if r.returncode != 0 or not isinstance(env, dict) or env.get("is_error") or not isinstance(env.get("result"), str):
            msg = (env or {}).get("result") if isinstance(env, dict) else None
            msg = str(msg or err or out or f"exit {r.returncode}")[:500]
            log(f"job {jid}: FAIL model={model} rc={r.returncode} {secs}s — {msg[:200]}")
            call("POST", f"/api/llm-queue/jobs/{jid}/fail", {"message": msg, "worker": WORKER})
            return
        used = ",".join(sorted((env.get("modelUsage") or {}).keys())) or model
        log(f"job {jid}: done feature={job.get('feature')} model={model} used={used} images={len(paths)} {secs}s "
            f"cost=${env.get('total_cost_usd', 0)}")
        call("POST", f"/api/llm-queue/jobs/{jid}/done",
             {"text": env["result"], "seconds": secs, "model_used": used[:80], "worker": WORKER})
    except subprocess.TimeoutExpired:
        log(f"job {jid}: timeout {TIMEOUT}s")
        call("POST", f"/api/llm-queue/jobs/{jid}/fail", {"message": f"claude -p quá {TIMEOUT}s", "worker": WORKER})
    finally:
        stop.set()
        shutil.rmtree(work, ignore_errors=True)


def single_instance():
    import msvcrt

    f = open(LOCK, "a+")
    try:
        msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        log("another worker is running — exit")
        sys.exit(0)
    return f


def loop(once: bool) -> None:
    backoff = 5
    while True:
        try:
            job = call("POST", f"/api/llm-queue/claim?worker={WORKER}&wait=25", timeout=60).get("job")
            backoff = 5
        except urllib.error.HTTPError as e:
            log(f"claim HTTP {e.code}")
            time.sleep(min(backoff, 120)); backoff *= 2
            continue
        except Exception as e:  # noqa: BLE001
            log(f"claim failed: {type(e).__name__} {str(e)[:120]}")
            time.sleep(min(backoff, 120)); backoff *= 2
            continue
        if not job:
            if once:
                return
            continue
        log(f"job {job['id']}: claimed feature={job.get('feature')} model={job.get('model')} "
            f"images={len(job.get('attachments') or [])}")
        try:
            do_job(job)
        except urllib.error.HTTPError as e:
            if e.code in (404, 409):  # the server gave up waiting and ran it through 9router
                log(f"job {job['id']}: server no longer waits (HTTP {e.code}) — answered by 9router backup")
            else:
                log(f"job {job['id']}: HTTP {e.code} on reply")
        except Exception as e:  # noqa: BLE001
            log(f"job {job['id']}: crash {e}\n{traceback.format_exc()[-600:]}")
            try:
                call("POST", f"/api/llm-queue/jobs/{job['id']}/fail", {"message": f"worker crash: {e}"[:300],
                                                                        "worker": WORKER})
            except Exception:  # noqa: BLE001
                pass
        if once:
            return


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    a = ap.parse_args()
    _lock = single_instance()  # noqa: F841
    log(f"worker start ({WORKER}) → {BASE} · Claude profile {ce.config_dir()} · parallel {PARALLEL}")
    if a.once:
        loop(True)
        return
    ts = [threading.Thread(target=loop, args=(False,), daemon=True) for _ in range(PARALLEL)]
    for t in ts:
        t.start()
    while True:
        time.sleep(60)


if __name__ == "__main__":
    main()
