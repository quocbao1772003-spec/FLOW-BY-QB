"""Codex image worker — runs on the MAIN PC (where Codex CLI is signed in to
ChatGPT). Owner 08/12/2026: every GPT Image job of Flowboard is made here
with ``codex exec`` (tool image_gen) instead of the paid OpenAI API.

Loop (one job at a time):
  POST {FLOWBOARD_URL}/api/codex-image/claim (long poll, admin token)
  → download inputs → ram_guard wait → codex exec → resize to the wanted size
  → POST /jobs/{id}/done  (or /fail with kind quota|error|blocked|timeout)
The server keeps the queue (DB): failed / limit-hit jobs are re-queued with a
back-off, never sent to the API. Repeated failures → @handora_ops_bot message
(Lỗi / Ảnh hưởng / Nguyên nhân / Phương án + Đồng ý/Bỏ qua), ≤1 per kind per
12 h, edited to "đã hồi phục" on the next success.

Run:  python worker.py            (forever; started hidden by run_worker.vbs)
      python worker.py --once     (one job then exit — tests)
Token: env FLOWBOARD_URL / FLOWBOARD_TOKEN, else ~/.claude.json
(mcpServers.flowboard.env). Never printed.
"""
from __future__ import annotations

import argparse
import datetime as dt
import glob
import io
import json
import math
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request
import uuid

from PIL import Image, ImageDraw, ImageOps

HOME = os.environ.get("CODEX_IMG_HOME", r"C:\ProgramData\handora-codex-image")
WORK = os.path.join(HOME, "work")
LOG = os.path.join(HOME, "worker.log")
STATE = os.path.join(HOME, "state.json")
LOCK = os.path.join(HOME, "worker.lock")
WORKER = (os.environ.get("CODEX_IMG_WORKER") or socket.gethostname())[:60]
CODEX_TIMEOUT = int(os.environ.get("CODEX_IMG_TIMEOUT", "900"))
MAX_REFS = 5            # image_gen: referenced_image_paths ≤ 5 (tested 08/12)
ALERT_AFTER = 3         # consecutive failures before telling the Owner
ALERT_GAP_H = 12
GEN_DIR = os.path.join(os.path.expanduser("~"), ".codex", "generated_images")
WATCHDOG = r"C:\Users\ADMIN\orca\projects\ai-company-os\ops\watchdog"

try:
    sys.path.insert(0, r"C:\ProgramData\handora-ram")
    import ram_guard as _rg  # noqa: E402
except Exception:  # noqa: BLE001
    _rg = None

os.makedirs(WORK, exist_ok=True)


# ── utils ─────────────────────────────────────────────────────────────

def log(msg: str) -> None:
    line = f"{dt.datetime.now():%Y-%m-%d %H:%M:%S} {msg}"
    try:
        if os.path.exists(LOG) and os.path.getsize(LOG) > 5_000_000:
            shutil.move(LOG, LOG + ".1")
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass
    print(line, flush=True)


def jload(p, d):
    try:
        return json.load(open(p, encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return d


def jsave(p, o):
    tmp = p + ".tmp"
    json.dump(o, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    os.replace(tmp, p)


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


def call(method: str, path: str, body=None, files=None, form=None, raw=False, timeout=90):
    headers = {"Authorization": "Bearer " + TOKEN, "User-Agent": "codex-image-worker"}
    data = None
    if files is not None:
        bnd = uuid.uuid4().hex
        parts = []
        for k, v in (form or {}).items():
            parts.append(f'--{bnd}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
        for name, (fname, blob, mime) in files:
            parts.append(f'--{bnd}\r\nContent-Disposition: form-data; name="{name}"; filename="{fname}"\r\n'
                         f"Content-Type: {mime}\r\n\r\n".encode() + blob + b"\r\n")
        parts.append(f"--{bnd}--\r\n".encode())
        data = b"".join(parts)
        headers["Content-Type"] = f"multipart/form-data; boundary={bnd}"
    elif body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        b = r.read()
    return b if raw else json.loads(b or b"{}")


# ── prompt / inputs ───────────────────────────────────────────────────

def grid(paths: list[str], out: str) -> str:
    """>5 reference images: one numbered sheet (Owner 08/12, như bản thử)."""
    n = len(paths)
    cols = min(3, n) if n <= 6 else math.ceil(math.sqrt(n))
    rows = math.ceil(n / cols)
    t = 640 if n <= 6 else 480
    sheet = Image.new("RGB", (cols * t + (cols + 1) * 12, rows * t + (rows + 1) * 12), "white")
    d = ImageDraw.Draw(sheet)
    for i, p in enumerate(paths):
        im = ImageOps.contain(Image.open(p).convert("RGB"), (t, t))
        x = 12 + (i % cols) * (t + 12) + (t - im.width) // 2
        y = 12 + (i // cols) * (t + 12) + (t - im.height) // 2
        sheet.paste(im, (x, y))
        d.rectangle([x, y, x + 34, y + 30], fill="black")
        d.text((x + 10, y + 8), str(i + 1), fill="white")
    sheet.save(out, quality=92)
    return out


def orientation(size: str) -> str:
    try:
        w, h = (int(v) for v in size.lower().split("x"))
    except Exception:  # noqa: BLE001
        return ""
    shape = "square" if abs(w - h) < 0.04 * max(w, h) else ("portrait (vertical)" if h > w else "landscape (horizontal)")
    g = math.gcd(w, h)
    return f"Output: one {shape} image, aspect ratio {w // g}:{h // g} (final size {w}x{h}), highest resolution available."


def build(job: dict, files: list[str], mask: str | None, work: str) -> tuple[list[str], str]:
    """→ (images to attach with -i, prompt text)."""
    src = files[0] if job["is_edit"] and files else None
    refs = files[1:] if src else files
    slots = MAX_REFS - (1 if src else 0) - (1 if mask else 0)
    notes = []
    if len(refs) > slots:
        refs = [grid(refs, os.path.join(work, "refs_grid.jpg"))]
        notes.append(f"is ONE sheet that holds {len(files) - (1 if src else 0)} numbered reference images "
                     "(number in the top-left corner of each, reading order left→right, top→bottom); "
                     "treat each numbered cell as its own reference image")
    attach = ([src] if src else []) + refs + ([mask] if mask else [])
    lines = ["Use your image generation tool (image_gen) exactly ONCE to create ONE image. "
             "Do not write code, do not run shell commands, do not ask questions. "
             "When done, reply with only the file path of the generated image."]
    k = 1
    if src:
        lines.append("Attached image 1 is the image to EDIT: keep everything the instructions do not ask to change.")
        k = 2
    if refs:
        if notes:
            lines.append(f"Attached image {k} {notes[0]}.")
        elif len(refs) == 1:
            lines.append(f"Attached image {k} is a reference image.")
        else:
            lines.append(f"Attached images {k}-{k + len(refs) - 1} are reference images.")
    if mask:
        lines.append("The LAST attached image is a mask: change only the transparent / white area of the mask, "
                     "keep the rest of the edited image identical.")
    o = orientation(job.get("size") or "")
    if o:
        lines.append(o)
    lines.append("\nINSTRUCTIONS:\n" + (job.get("prompt") or "").strip())
    return attach, "\n".join(lines)


def fit(png: str, size: str) -> bytes:
    """Cover-crop + resize to the wanted WxH (Codex gives ~1.57 MP)."""
    im = Image.open(png).convert("RGB")
    try:
        w, h = (int(v) for v in size.lower().split("x"))
        if w > 0 and h > 0 and (w, h) != im.size:
            im = ImageOps.fit(im, (w, h), Image.LANCZOS)
    except Exception:  # noqa: BLE001
        pass
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=False)
    return buf.getvalue()


# ── codex ─────────────────────────────────────────────────────────────

QUOTA_RE = re.compile(r"usage limit|rate.?limit|too many requests|\b429\b|quota|limit reached|hit your (?:usage )?limit|"
                      r"reached your .*limit", re.I)
BLOCK_RE = re.compile(r"safety system|content polic|moderation|violat|not allowed to (?:create|generate)|"
                      r"can(?:no|')t (?:create|generate|help with) (?:that|this)", re.I)
AUTH_RE = re.compile(r"not logged in|please (?:log ?in|sign in)|codex login|unauthori[sz]ed|\b401\b|token (?:has )?expired", re.I)


def retry_after(text: str) -> int | None:
    m = re.search(r"try again in\s+(?:(\d+)\s*h\w*)?\s*(?:(\d+)\s*m\w*)?\s*(?:(\d+)\s*s\w*)?", text, re.I)
    if m and any(m.groups()):
        h, mi, s = (int(x or 0) for x in m.groups())
        return max(60, h * 3600 + mi * 60 + s + 60)
    m = re.search(r"try again (?:at|after)\s+(\d{1,2}):(\d{2})\s*(AM|PM)?", text, re.I)
    if m:
        hh, mm = int(m.group(1)), int(m.group(2))
        if m.group(3):
            hh = hh % 12 + (12 if m.group(3).upper() == "PM" else 0)
        now = dt.datetime.now()
        at = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if at <= now:
            at += dt.timedelta(days=1)
        return int((at - now).total_seconds()) + 60
    return None


def codex_cmd() -> list[str]:
    exe = shutil.which("codex.cmd") or shutil.which("codex")
    if not exe:
        raise RuntimeError("codex CLI not found")
    return [exe]


def run_codex(attach: list[str], prompt: str, work: str) -> tuple[str | None, str, str]:
    """→ (png path | None, error kind | '', message)."""
    args = codex_cmd() + ["exec", "--skip-git-repo-check", "-C", work, "-s", "read-only"]
    for a in attach:
        args += ["-i", a]
    args.append("-")
    t0 = time.time()
    try:
        p = subprocess.run(args, input=prompt, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=CODEX_TIMEOUT,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        out = (p.stdout or "") + "\n" + (p.stderr or "")
    except subprocess.TimeoutExpired as e:
        out = str(e.stdout or "") + str(e.stderr or "")
        return None, "timeout", f"Codex quá {CODEX_TIMEOUT // 60} phút chưa xong"
    open(os.path.join(work, "codex.log"), "w", encoding="utf-8").write(out)
    flat = out.replace("\r", "").replace("\n", "")
    found = [m for m in re.findall(r"[A-Za-z]:\\[^\s\"'<>|]*?generated_images\\[^\s\"'<>|]+?\.png", flat) if os.path.exists(m)]
    if not found:  # fallback: newest image written during this run
        found = sorted((f for f in glob.glob(os.path.join(GEN_DIR, "*", "*.png")) if os.path.getmtime(f) >= t0 - 1),
                       key=os.path.getmtime)
    if found:
        return found[-1], "", ""
    tail = " ".join(l.strip() for l in out.strip().splitlines()[-6:] if l.strip() and not l.startswith("hook:"))[:400]
    if AUTH_RE.search(out):
        return None, "auth", "Codex chưa đăng nhập / phiên ChatGPT hết hạn — " + tail
    if QUOTA_RE.search(out):
        return None, "quota", tail
    if BLOCK_RE.search(out):
        return None, "blocked", tail
    return None, "error", "Codex không trả ảnh — " + tail


# ── alerts (@handora_ops_bot) ─────────────────────────────────────────

def _tg():
    try:
        sys.path.insert(0, WATCHDOG)
        import tg  # noqa: E402
        return tg if tg.TOKEN and tg.OWNER else None
    except Exception:  # noqa: BLE001
        return None


PLAN = {
    "quota": ("Gói ChatGPT hết lượt tạo ảnh", "Chờ gói hồi lượt; job vẫn giữ trong hàng đợi và tự thử lại. "
              "Đồng ý = cho thử lại ngay; Bỏ qua = để tự thử lại theo lịch."),
    "auth": ("Codex trên máy chính mất đăng nhập ChatGPT", "Mở terminal máy chính chạy 'codex login' (tài khoản ChatGPT), "
             "rồi bấm Đồng ý để thử lại ngay."),
    "blocked": ("ChatGPT chặn nội dung prompt/ảnh", "Sửa prompt hoặc ảnh tham chiếu rồi tạo lại (job này đã dừng)."),
    "timeout": ("Codex chạy quá lâu không trả ảnh", "Tự thử lại sau 5 phút; nếu vẫn lặp, kiểm tra mạng/Codex máy chính."),
    "error": ("Codex lỗi khi tạo ảnh", "Tự thử lại sau 5 phút (tối đa 6 lần/job); nếu lặp, kiểm tra log "
              r"C:\ProgramData\handora-codex-image\worker.log."),
}


def alert(st: dict, kind: str, msg: str, job: dict) -> None:
    fails = st.setdefault("fails", 0) + 1
    st["fails"] = fails
    if fails < ALERT_AFTER and kind != "auth":
        return
    last = st.setdefault("alerts", {}).get(kind) or {}
    if last.get("at") and time.time() - last["at"] < ALERT_GAP_H * 3600:
        return
    tg = _tg()
    if not tg:
        log("alert: không gửi được Telegram (thiếu ops-bot.env)")
        return
    cause, plan = PLAN.get(kind, PLAN["error"])
    try:
        q = call("GET", "/api/codex-image")
        waiting = f"{q.get('queued', 0)} ảnh đang chờ"
    except Exception:  # noqa: BLE001
        waiting = "không đọc được hàng đợi"
    iid = f"codeximg-{int(time.time())}"
    text = (f"⚠️ Tạo ảnh Codex lỗi {fails} lần liên tiếp\n"
            f"Lỗi: {msg[:300]}\n"
            f"Ảnh hưởng: ảnh GPT Image trên Flowboard (Clone/Scale/redesign) chưa ra — {waiting}; không dùng API trả phí.\n"
            f"Nguyên nhân: {cause}\n"
            f"Phương án: {plan}")
    try:
        mid = tg.send(text, iid=iid)
        st["alerts"][kind] = {"at": time.time(), "mid": mid, "iid": iid}
        log(f"alert {kind} sent (msg {mid})")
    except Exception as e:  # noqa: BLE001
        log(f"alert send failed: {e}")


def recovered(st: dict) -> None:
    st["fails"] = 0
    alerts = st.get("alerts") or {}
    tg = None
    for kind, a in list(alerts.items()):
        if a.get("mid") and not a.get("recovered"):
            tg = tg or _tg()
            if tg:
                try:
                    tg.api("editMessageText", chat_id=tg.OWNER, message_id=a["mid"],
                           text=f"✅ Tạo ảnh Codex đã hồi phục lúc {dt.datetime.now():%H:%M %d/%m} (lỗi trước: {PLAN.get(kind, PLAN['error'])[0]}).",
                           reply_markup={"inline_keyboard": []})
                except Exception as e:  # noqa: BLE001
                    log(f"edit alert failed: {e}")
            a["recovered"] = True


# ── one job ───────────────────────────────────────────────────────────

def do_job(job: dict, st: dict) -> None:
    jid = job["id"]
    work = os.path.join(WORK, f"job{jid}")
    shutil.rmtree(work, ignore_errors=True)
    os.makedirs(work)
    files: list[str] = []
    try:
        for i in range(job["inputs"]):
            b = call("GET", f"/api/codex-image/jobs/{jid}/input/{i}", raw=True, timeout=120)
            p = os.path.join(work, f"in{i}.png")
            Image.open(io.BytesIO(b)).convert("RGB").save(p)
            files.append(p)
        mask = None
        if job.get("mask"):
            b = call("GET", f"/api/codex-image/jobs/{jid}/input/-1", raw=True, timeout=120)
            mask = os.path.join(work, "mask.png")
            Image.open(io.BytesIO(b)).save(mask)
    except Exception as e:  # noqa: BLE001
        log(f"job {jid}: input download failed: {e}")
        call("POST", f"/api/codex-image/jobs/{jid}/fail", {"kind": "error", "message": f"Không tải được ảnh vào: {e}"[:300],
                                                           "retry_after_s": 120, "worker": WORKER})
        return
    attach, prompt = build(job, files, mask, work)
    open(os.path.join(work, "prompt.txt"), "w", encoding="utf-8").write(prompt)
    outs: list[bytes] = []
    t0 = time.time()
    for k in range(max(1, int(job.get("n") or 1))):
        if _rg:
            _rg.wait(1.5, f"codex-image-{jid}", max_wait=600)
        try:
            call("POST", f"/api/codex-image/jobs/{jid}/heartbeat?worker={WORKER}")
        except Exception:  # noqa: BLE001
            pass
        png, kind, msg = run_codex(attach, prompt, work)
        if not png:
            log(f"job {jid}: {kind} — {msg[:200]}")
            if outs:  # keep what we have rather than lose it
                break
            server_kind = "error" if kind == "auth" else kind
            ra = retry_after(msg) if kind == "quota" else (600 if kind == "auth" else None)
            try:
                call("POST", f"/api/codex-image/jobs/{jid}/fail",
                     {"kind": server_kind, "message": msg[:480], "retry_after_s": ra, "worker": WORKER})
            except Exception as e:  # noqa: BLE001
                log(f"job {jid}: report fail failed: {e}")
            alert(st, kind, msg, job)
            return
        outs.append(fit(png, job.get("size") or ""))
        log(f"job {jid}: image {k + 1} ok ({os.path.basename(png)})")
    secs = int(time.time() - t0)
    call("POST", f"/api/codex-image/jobs/{jid}/done",
         files=[("files", (f"codex_{jid}_{i}.png", b, "image/png")) for i, b in enumerate(outs)],
         form={"seconds": str(secs), "worker": WORKER}, timeout=180)
    log(f"job {jid}: done {len(outs)} image(s) in {secs}s (size {job.get('size')}, edit={job['is_edit']}, inputs={job['inputs']})")
    recovered(st)
    shutil.rmtree(work, ignore_errors=True)


# ── main ──────────────────────────────────────────────────────────────

def single_instance():
    """Lesson 30/11: never two listeners — exclusive lock file."""
    import msvcrt

    f = open(LOCK, "a+")
    try:
        msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        log("another worker is running — exit")
        sys.exit(0)
    return f


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    a = ap.parse_args()
    _lock = single_instance()  # noqa: F841
    log(f"worker start ({WORKER}) → {BASE}")
    st = jload(STATE, {})
    backoff = 5
    while True:
        try:
            job = call("POST", f"/api/codex-image/claim?worker={WORKER}&wait=25", timeout=60).get("job")
            backoff = 5
        except urllib.error.HTTPError as e:
            log(f"claim HTTP {e.code} — {e.read()[:200]!r}")
            time.sleep(min(backoff, 300)); backoff *= 2
            continue
        except Exception as e:  # noqa: BLE001
            log(f"claim failed: {type(e).__name__} {e}")
            time.sleep(min(backoff, 300)); backoff *= 2
            continue
        if not job:
            if a.once:
                log("no job")
                return
            continue
        log(f"job {job['id']}: claimed (attempt {job['attempt']}, edit={job['is_edit']}, inputs={job['inputs']}, size={job['size']})")
        try:
            do_job(job, st)
        except Exception as e:  # noqa: BLE001
            log(f"job {job['id']}: crash {e}\n{traceback.format_exc()[-800:]}")
            try:
                call("POST", f"/api/codex-image/jobs/{job['id']}/fail",
                     {"kind": "error", "message": f"worker crash: {e}"[:300], "retry_after_s": 120, "worker": WORKER})
            except Exception:  # noqa: BLE001
                pass
        jsave(STATE, st)
        if a.once:
            return


if __name__ == "__main__":
    main()
