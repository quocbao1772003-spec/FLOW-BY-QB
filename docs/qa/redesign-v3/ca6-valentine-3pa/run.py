# Ca 6: Valentine 3 phương án trên ảnh 5 móng Owner (QB_VLT_03). FB_SESSION env.
import json, os, sys, time
import requests
B = "https://flowboard.flowytb.app"
S = requests.Session(); S.cookies.set("fb_session", os.environ["FB_SESSION"], domain="flowboard.flowytb.app")
out = os.path.dirname(os.path.abspath(__file__))
if sys.argv[1] == "analyze":
    r = S.post(B + "/api/kanban/design/theme/jobs", json={"media_id": "151dc1ad-6454-4dde-b4ef-9b24927b6593",
        "theme": "Valentine 2027", "template": "almond-medium", "collection_key": "VLT",
        "collection_name": "Valentine 2027"}, timeout=60); r.raise_for_status(); jid = r.json()["id"]
    print("job", jid, flush=True)
    while True:
        time.sleep(10)
        j = S.get(B + f"/api/kanban/design/jobs/{jid}", timeout=60).json()
        if j["analysis"]["status"] != "running":
            break
    json.dump(j, open(os.path.join(out, "job.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(j["analysis"])
    for k, o in enumerate(j.get("options") or [j["form"]]):
        print(k + 1, o.get("option_name_vi"), "|", o.get("mood_vi"), "|", [p["hex"] + " " + p["name"] for p in o["palette"]])
    f = j["form"]; print("hero", [n.get("hero") for n in f["nails"]], "order", f["bottom_order"])
if sys.argv[1] == "gen":
    jid, k, var = sys.argv[2], int(sys.argv[3]), sys.argv[4]
    j = json.load(open(os.path.join(out, "job.json"), encoding="utf-8"))
    form = (j.get("options") or [j["form"]])[k]
    S.post(B + f"/api/kanban/design/theme/jobs/{jid}/generate", json={"variants": [var], "form": form}, timeout=120).raise_for_status()
    last = ""
    while True:
        time.sleep(15)
        j = S.get(B + f"/api/kanban/design/jobs/{jid}", timeout=60).json()
        v = j["variants"].get(var) or {}
        if v.get("step") != last:
            last = v.get("step"); print(time.strftime("%H:%M:%S"), v.get("status"), last, flush=True)
        if v.get("status") != "running":
            break
    json.dump(j, open(os.path.join(out, f"job-{var}-pa{k+1}.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    if v.get("media_id"):
        open(os.path.join(out, f"ket-qua-{var}-pa{k+1}.png"), "wb").write(S.get(B + f"/media/{v['media_id']}", timeout=60).content)
    print("done", v.get("status"), v.get("note") or v.get("error"), json.dumps(v.get("qa"), ensure_ascii=False))
