"""Ca thử Redesign theo chủ đề qua domain public (QA 11/12).

python run_case.py <ảnh gốc> "<chủ đề>" <template> <tên ca>   (env FB_SESSION = cookie fb_session tạm)
Chỉ tạo bản nb3 (Flow). Ghi job.json + ket-qua.png + raw.png vào thư mục <tên ca>.
"""
import json
import os
import sys
import time
from pathlib import Path

import requests

BASE = os.environ.get("FB_BASE", "https://flowboard.flowytb.app")
VAR = os.environ.get("VAR", "nb3")
S = requests.Session()
S.cookies.set("fb_session", os.environ["FB_SESSION"], domain=BASE.split("//")[1])
S.headers["User-Agent"] = "fb-qa-redesign-v3"


def call(method, path, **kw):
    for _ in range(6):
        r = S.request(method, BASE + path, timeout=120, **kw)
        if r.status_code in (502, 503, 504):
            time.sleep(10)
            continue
        r.raise_for_status()
        return r.json() if "json" in r.headers.get("content-type", "") else r.content
    r.raise_for_status()


def main():
    if sys.argv[1] == "gen":  # gen <job id> <tên ca>: tạo ảnh cho job đã phân tích
        return gen(sys.argv[2], Path(__file__).parent / sys.argv[3])
    img, theme, tpl, name = sys.argv[1:5]
    out = Path(__file__).parent / name
    out.mkdir(exist_ok=True)
    with open(img, "rb") as f:
        up = call("POST", "/api/upload-local", files={"file": (Path(img).name, f, "image/png")})
    mid = up.get("media_id") or up.get("mediaId") or up.get("id")
    print("upload", mid, flush=True)
    job = call("POST", "/api/kanban/design/theme/jobs", json={"media_id": mid, "theme": theme, "template": tpl,
                                                              "collection_key": "QA", "collection_name": theme.split(",")[0][:40]})
    jid = job["id"]
    print("job", jid, flush=True)
    while job["analysis"]["status"] == "running":
        time.sleep(8)
        job = call("GET", f"/api/kanban/design/jobs/{jid}")
    print("analysis", job["analysis"], flush=True)
    (out / "form.json").write_text(json.dumps(job.get("form"), ensure_ascii=False, indent=1), encoding="utf-8")
    (out / "job_id.txt").write_text(jid)
    if job["analysis"]["status"] != "done" or os.environ.get("ANALYZE_ONLY"):
        return


def gen(jid, out):
    job = call("POST", f"/api/kanban/design/theme/jobs/{jid}/generate", json={"variants": [VAR]})
    last = ""
    while True:
        time.sleep(15)
        job = call("GET", f"/api/kanban/design/jobs/{jid}")
        v = job["variants"].get(VAR) or {}
        if v.get("step") != last:
            last = v.get("step")
            print(time.strftime("%H:%M:%S"), v.get("status"), last, flush=True)
        if v.get("status") != "running":
            break
    (out / f"job-{VAR}.json").write_text(json.dumps(job, ensure_ascii=False, indent=1), encoding="utf-8")
    for k, fn in (("media_id", f"ket-qua-{VAR}.png"), ("raw_media_id", f"raw-{VAR}.png")):
        if v.get(k):
            (out / fn).write_bytes(call("GET", f"/media/{v[k]}"))
    print("done", v.get("status"), v.get("note") or v.get("error"), json.dumps(v.get("qa"), ensure_ascii=False))


if __name__ == "__main__":
    main()
