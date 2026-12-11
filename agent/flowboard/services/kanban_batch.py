"""Redesign hàng loạt (Owner 11/12): nhiều ảnh mẫu → mỗi ảnh 1 SKU → AI phân tích 3 phương án → mỗi phương án
2 ảnh (ChatGPT + Nano Banana) = 6 ảnh / SKU. Chạy trên server, đóng trình duyệt vẫn chạy.

Mỗi SKU là 1 job Redesign theo chủ đề (services/kanban_theme.py); ảnh của phương án i là biến thể
``gpt_i`` / ``nb3_i`` của job đó. Hàng đợi:
  * phân tích: tối đa ANALYZE_CONC SKU cùng lúc (giới hạn LLM),
  * ảnh: 2 làn độc lập chạy song song (Owner 11/12 tối): GPT = API key OpenAI, tối đa
    API_CONCURRENCY lệnh cùng lúc, không giãn cách; Flow = tối đa 3 luồng (mỗi luồng 1 tài khoản,
    giãn 30–60 s trong TỪNG tài khoản do processor._pace_image_send lo),
  * mỗi SKU dừng / chạy lại riêng, không ảnh hưởng SKU khác.
"""
from __future__ import annotations

import asyncio
import json
import logging
import random
import secrets
import time
from typing import Any, Optional

from flowboard.config import STORAGE_DIR
from flowboard.services import kanban as kb
from flowboard.services import kanban_design as kd
from flowboard.services import model_pick as mp
from flowboard.services import users

logger = logging.getLogger(__name__)

DIR = STORAGE_DIR / "kanban_batch"
ANALYZE_CONC = 2
N_OPTIONS = 3
GAP = (30.0, 60.0)
LANE_STAGGER = (2.0, 4.0)
TERMINAL = {"done", "stopped", "failed", "approved"}
LANES = {"flow": "nb3", "gpt": "gpt"}

_RUNNER: Optional[asyncio.Task] = None
_NEXT_AT: dict[str, float] = {"flow": 0.0, "gpt": 0.0}
_LOCK = asyncio.Lock()
_PLANNING: set[str] = set()  # batch ids whose palette plan is being written


# ── storage ───────────────────────────────────────────────────────────────

def _path(bid: str):
    if not bid.isalnum():
        raise ValueError("batch id không hợp lệ")
    return DIR / f"{bid}.json"


def load(bid: str) -> dict:
    p = _path(bid)
    if not p.exists():
        raise KeyError(bid)
    return json.loads(p.read_text(encoding="utf-8"))


def _save(b: dict) -> dict:
    DIR.mkdir(parents=True, exist_ok=True)
    b["updated_at"] = kb.iso(kb.now())
    tmp = _path(b["id"]).with_suffix(".tmp")
    tmp.write_text(json.dumps(b, ensure_ascii=False), encoding="utf-8")
    tmp.replace(_path(b["id"]))
    return b


def all_batches(user_id: Optional[int] = None, limit: int = 30) -> list[dict]:
    if not DIR.exists():
        return []
    out = []
    for p in sorted(DIR.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            b = json.loads(p.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            continue
        if user_id is not None and b.get("user_id") not in (None, user_id):
            continue
        out.append(b)
        if len(out) >= limit:
            break
    return out


# ── create / item actions ─────────────────────────────────────────────────

def plan_variants(model: Optional[str], n_opt: int = N_OPTIONS) -> list[str]:
    """Images of one SKU: option i x (GPT, Nano Banana); a picked model keeps only its side."""
    k = mp.norm(model)
    sides = ["gpt"] if k == mp.GPT else ["nb3"] if k != mp.AUTO else ["gpt", "nb3"]
    return [f"{s}_{i}" for i in range(n_opt) for s in sides]


def create(items: list[dict], collection: dict, template: str, extra: str = "", model: Optional[str] = None,
           theme: str = "") -> dict:
    from flowboard.services import kanban_theme as kt

    if not items:
        raise ValueError("Chưa có ảnh mẫu nào")
    if len(items) > 60:
        raise ValueError("Tối đa 60 ảnh / lần")
    tkey = kt.template(template)["key"]
    coll = {"key": str(collection.get("key", "")).strip().upper()[:20],
            "name": str(collection.get("name", "")).strip()[:60],
            "prefix": str(collection.get("prefix", "") or "QB").strip().upper()[:6]}
    if not coll["key"]:
        raise ValueError("Chọn collection")
    seen: set[str] = set()
    rows = []
    for it in items:
        sku = str(it.get("sku", "")).strip().upper()[:40]
        mid = str(it.get("media_id", "")).strip()
        if not mid:
            raise ValueError("Ảnh thiếu media_id")
        if not sku or sku in seen:
            raise ValueError(f"SKU trống hoặc trùng: {sku or '(trống)'}")
        seen.add(sku)
        c = it.get("collection") or {}
        rows.append({"sku": sku, "media_id": mid,
                     "collection": {"key": str(c.get("key") or coll["key"]).strip().upper()[:20],
                                    "name": str(c.get("name") or coll["name"]).strip()[:60]},
                     "state": "queued", "step": "Đang xếp hàng phân tích", "job_id": None, "error": None,
                     "plan": plan_variants(model), "approved": None})
    b = {"id": secrets.token_hex(6), "created_at": kb.iso(kb.now()), "user_id": users.current_user_id.get(),
         "collection": coll, "template": tkey, "theme": theme.strip()[:200], "extra": extra.strip()[:400],
         "model": mp.norm(model), "items": rows}
    _save(b)
    kick()
    return b


def batch_theme(b: dict, it: dict) -> str:
    theme = b.get("theme") or kt_theme(it["collection"]["name"])
    if b.get("extra"):
        theme = f"{theme}. Yêu cầu thêm: {b['extra']}"
    return theme


async def _plan(bid: str) -> None:
    """Owner 11/12 v3: one palette plan for the whole lot BEFORE any analysis (no palette repeats in the lot)."""
    from flowboard.services import kanban_palette as kp

    try:
        b = load(bid)
        res = await kp.plan_palettes(batch_theme(b, b["items"][0]), len(b["items"]))
    except Exception as exc:  # noqa: BLE001
        logger.exception("batch palette plan")
        res = {"palettes": [], "error": str(exc)[:200]}
    async with _LOCK:
        b = load(bid)
        b["palettes"] = res.get("palettes") or []
        b["palette_check"] = {k: res.get(k) for k in ("issues", "ai_issues", "source", "error") if res.get(k)}
        _save(b)
    _PLANNING.discard(bid)


def item_palettes(b: dict, i: int) -> tuple[list[dict], list[dict]]:
    """(the 3 planned palettes of item i, every other palette of the lot as 'avoid')."""
    pals = b.get("palettes") or []
    mine = pals[3 * i:3 * i + 3]
    avoid = [{**p, "label": f"{b['items'][j // 3]['sku']} PA{j % 3 + 1}"} for j, p in enumerate(pals)
             if not 3 * i <= j < 3 * i + 3 and j // 3 < len(b["items"])]
    return mine, avoid


def _item(b: dict, i: int) -> dict:
    if not 0 <= i < len(b["items"]):
        raise ValueError("Không có dòng này")
    return b["items"][i]


def _cancel_job_tasks(job_id: Optional[str]) -> None:
    if not job_id:
        return
    for name, t in list(kd._TASKS.items()):
        if name.startswith(f"{job_id}:") and not t.done():
            t.cancel()


async def stop(bid: str, i: int) -> dict:
    async with _LOCK:
        b = load(bid)
        it = _item(b, i)
        if it["state"] in ("done", "approved"):
            raise ValueError("SKU này đã xong")
        _cancel_job_tasks(it.get("job_id"))
        if it.get("job_id"):
            def f(j):
                for cur in (j.get("variants") or {}).values():
                    if (cur or {}).get("status") == "running":
                        cur.update(status="done" if cur.get("media_id") else "failed", step="Đã dừng",
                                   error=None if cur.get("media_id") else "Đã dừng")
                if (j.get("analysis") or {}).get("status") == "running":
                    j["analysis"].update(status="failed", step="Đã dừng", error="Đã dừng")
            try:
                await kd._update(it["job_id"], f)
            except Exception:  # noqa: BLE001
                pass
        it.update(state="stopped", step="Đã dừng")
        return _save(b)


async def retry(bid: str, i: int) -> dict:
    """Run a stopped / failed SKU again from where it stopped (a finished analysis is kept)."""
    async with _LOCK:
        b = load(bid)
        it = _item(b, i)
        if it["state"] not in ("stopped", "failed"):
            raise ValueError("Chỉ chạy lại SKU đã dừng hoặc lỗi")
        job = _job(it)
        if job and (job.get("analysis") or {}).get("status") == "done" and job.get("options"):
            it.update(state="generating", step="Chờ tới lượt tạo ảnh", error=None)
            # failed / stopped images without a result are made again
            def f(j):
                for v in list((j.get("variants") or {}).keys()):
                    if v in it["plan"] and not (j["variants"][v] or {}).get("media_id"):
                        j["variants"].pop(v)
            await kd._update(it["job_id"], f)
        else:
            it.update(state="queued", step="Đang xếp hàng phân tích", error=None, job_id=None)
        _save(b)
    kick()
    return b


async def set_sku(bid: str, i: int, sku: str) -> dict:
    async with _LOCK:
        b = load(bid)
        it = _item(b, i)
        sku = sku.strip().upper()[:40]
        if not sku or any(x["sku"] == sku for k, x in enumerate(b["items"]) if k != i):
            raise ValueError("SKU trống hoặc trùng")
        it["sku"] = sku
        return _save(b)


async def mark_approved(bid: str, i: int, variant: str, card_id: Optional[int]) -> dict:
    async with _LOCK:
        b = load(bid)
        it = _item(b, i)
        it.update(state="approved", step="Đã duyệt", approved={"variant": variant, "card_id": card_id,
                                                                "at": kb.iso(kb.now())})
        return _save(b)


# ── view ──────────────────────────────────────────────────────────────────

def _job(it: dict) -> Optional[dict]:
    if not it.get("job_id"):
        return None
    try:
        return kd.load(it["job_id"])
    except Exception:  # noqa: BLE001
        return None


def view(b: dict) -> dict:
    out = json.loads(json.dumps(b))
    for it in out["items"]:
        job = _job(it)
        it["job"] = None
        if job:
            jv = kd.view(job)
            it["job"] = {
                "id": jv["id"], "analysis": jv.get("analysis"), "template": jv.get("template"), "layout": jv.get("layout"),
                "options": [{"name_vi": o.get("option_name_vi") or o.get("theme_vi") or f"Phương án {k + 1}",
                             "mood_vi": o.get("mood_vi", ""), "palette": o.get("palette") or [],
                             "summary_vi": o.get("summary_vi", ""), "main_vi": o.get("main_element_vi", "")}
                            for k, o in enumerate(jv.get("options") or [])],
                "variants": {v: {k: x for k, x in (cur or {}).items() if k in (
                    "status", "step", "media_id", "model", "error", "qa", "history")}
                    for v, cur in (jv.get("variants") or {}).items()},
            }
    return out


# ── runner ────────────────────────────────────────────────────────────────

def kick() -> None:
    global _RUNNER
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        logger.warning("batch kick outside the event loop - runner starts on the next async call / restart")
        return
    if _RUNNER is None or _RUNNER.done():
        _RUNNER = loop.create_task(_run(), name="kanban-batch-runner")


def _active() -> list[dict]:
    return [b for b in all_batches(limit=200)
            if any(it["state"] not in TERMINAL for it in b["items"])]


async def _run() -> None:
    idle = 0
    while idle < 3:
        try:
            busy = await _tick()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("batch tick failed")
            busy = True
        idle = 0 if busy else idle + 1
        await asyncio.sleep(3)


def _lane_cap(lane: str) -> int:
    """Lệnh ảnh chạy cùng lúc của một làn (Owner 11/12 tối)."""
    if lane == "gpt":
        from flowboard.services import openai_image

        return openai_image.API_CONCURRENCY
    from flowboard.worker.processor import flow_lanes_per_user

    return flow_lanes_per_user()


def _lane_busy(base: str, batches: list[dict], cap: int = 1) -> bool:
    n = 0
    for b in batches:
        for it in b["items"]:
            job = _job(it) if it["state"] == "generating" else None
            for v, cur in ((job or {}).get("variants") or {}).items():
                if v.startswith(base + "_") and (cur or {}).get("status") == "running":
                    n += 1
                    if n >= cap:
                        return True
    return False


async def _tick() -> bool:
    from flowboard.services import kanban_theme as kt

    async with _LOCK:
        batches = _active()
        if not batches:
            return False
        # 1. analysis lane (LLM): finish / start
        analyzing = 0
        for b in batches:
            changed = False
            for it in b["items"]:
                if it["state"] != "analyzing":
                    continue
                job = _job(it)
                st = ((job or {}).get("analysis") or {})
                if job is None or st.get("status") == "failed":
                    it.update(state="failed", step="Phân tích lỗi", error=st.get("error") or "không đọc được ảnh")
                    changed = True
                elif st.get("status") == "done" and job.get("options"):
                    it["plan"] = [v for v in it["plan"] if kt.split_v(v)[1] < len(job["options"])]
                    it.update(state="generating", step="Chờ tới lượt tạo ảnh")
                    changed = True
                else:
                    analyzing += 1
                    it["step"] = st.get("step") or "AI đang phân tích"
            if changed:
                _save(b)
        for b in batches:
            if "palettes" not in b and any(it["state"] == "queued" for it in b["items"]):
                # Owner 11/12 v3: palettes of the whole lot first, then the analyses
                if b["id"] not in _PLANNING:
                    _PLANNING.add(b["id"])
                    asyncio.get_running_loop().create_task(_plan(b["id"]), name=f"batch-palettes-{b['id']}")
                for it in b["items"]:
                    if it["state"] == "queued":
                        it["step"] = "AI đang lập bảng màu cho cả lô"
                continue
            for i, it in enumerate(b["items"]):
                if analyzing >= ANALYZE_CONC:
                    break
                if it["state"] != "queued":
                    continue
                token = users.current_user_id.set(b.get("user_id"))
                try:
                    mine, avoid = item_palettes(b, i)
                    job = kt.create(it["media_id"], batch_theme(b, it), b["template"], it["collection"]["key"],
                                    it["collection"]["name"], palettes=mine, avoid=avoid)
                    it.update(state="analyzing", job_id=job["id"], step="AI đang đọc ảnh mẫu")
                    analyzing += 1
                except Exception as exc:  # noqa: BLE001
                    it.update(state="failed", step="Không tạo được job", error=str(exc)[:200])
                finally:
                    users.current_user_id.reset(token)
                _save(b)
        # 2. image lanes side by side; each up to its cap (GPT API 4, Flow 3 accounts),
        #    no lane-wide gap: Flow spacing is per account in the worker.
        now = time.monotonic()
        for lane, base in LANES.items():
            if now < _NEXT_AT[lane] or _lane_busy(base, batches, _lane_cap(lane)):
                continue
            pick = _next_variant(batches, base)
            if not pick:
                continue
            b, it, v = pick
            token = users.current_user_id.set(b.get("user_id"))
            try:
                kt.generate(it["job_id"], [v], b.get("model") if b.get("model") != mp.AUTO else None)
                it["step"] = f"Đang tạo {_vlabel(v)}"
            except Exception as exc:  # noqa: BLE001
                logger.warning("batch %s %s %s: %s", b["id"], it["sku"], v, exc)
                it["plan"] = [x for x in it["plan"] if x != v]
            finally:
                users.current_user_id.reset(token)
            _save(b)
            # short stagger only (the variant's status flips to running a moment later)
            _NEXT_AT[lane] = time.monotonic() + random.uniform(*LANE_STAGGER)
        # 3. finished SKUs
        for b in batches:
            changed = False
            for it in b["items"]:
                if it["state"] != "generating":
                    continue
                job = _job(it) or {}
                vs = job.get("variants") or {}
                if all(v in vs and (vs[v] or {}).get("status") != "running" for v in it["plan"]):
                    ok = sum(1 for v in it["plan"] if (vs[v] or {}).get("media_id"))
                    it.update(state="done" if ok else "failed",
                              step=f"Xong {ok}/{len(it['plan'])} ảnh" if ok else "Không tạo được ảnh nào",
                              error=None if ok else "tạo ảnh lỗi")
                    changed = True
                else:
                    done = sum(1 for v in it["plan"] if (vs.get(v) or {}).get("status") in ("done", "failed"))
                    run = [v for v in it["plan"] if (vs.get(v) or {}).get("status") == "running"]
                    it["step"] = (f"Đang tạo {', '.join(_vlabel(v) for v in run)} · " if run else "Chờ tới lượt · ") \
                        + f"{done}/{len(it['plan'])} ảnh"
            if changed:
                _save(b)
        return True


def kt_theme(collection_name: str) -> str:
    """Theme from the collection name, same rule as the UI (ThemeMode.themeFromCollection)."""
    drop = {"nail", "nails", "collection", "bst", "bộ", "sưu", "tập"}
    t = " ".join(w for w in (collection_name or "").split() if w.lower() not in drop)
    return t or (collection_name or "").strip() or "theme of the collection"


def _vlabel(v: str) -> str:
    base, _, i = v.partition("_")
    return f"PA{int(i) + 1} {'ChatGPT' if base == 'gpt' else 'Nano Banana'}" if i.isdigit() else v


def _next_variant(batches: list[dict], base: str) -> Optional[tuple[dict, dict, str]]:
    """Fair: the SKU with the fewest started images goes first (option order inside a SKU)."""
    best = None
    for b in batches:
        for it in b["items"]:
            if it["state"] != "generating":
                continue
            vs = (_job(it) or {}).get("variants") or {}
            todo = [v for v in it["plan"] if v.startswith(base + "_") and v not in vs]
            if not todo:
                continue
            started = sum(1 for v in it["plan"] if v in vs)
            if best is None or started < best[0]:
                best = (started, b, it, todo[0])
    return best[1:] if best else None


def resume_all() -> int:
    """Startup: the runner picks every unfinished batch up again (theme jobs resume their own images)."""
    n = sum(1 for b in _active())
    if n:
        kick()
    return n
