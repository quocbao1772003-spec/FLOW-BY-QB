"""Chân dung khách hàng · Từ khoá & trend — dữ liệu cho team idea.

Nguồn số liệu (chỉ số thật từ API, thiếu thì để trống):
  - Google Ads Keyword Planner (KeywordPlanIdeaService): generateKeywordHistoricalMetrics cho bộ seed
    + generateKeywordIdeas để gợi ý từ khoá mới, monthlySearchVolumes 24 tháng gần nhất.
  - Google Search Console (handoranails.com): clicks / impressions / vị trí theo truy vấn, 90 ngày.
  - AI phân tích: run_llm("planner") — provider đã cấu hình trong Flowboard.

Cache: STORAGE_DIR/kw_trend.sqlite (mỗi lần cập nhật = 1 dòng / mục). Trang chỉ đọc cache.
Lịch: trend_loop() chạy nền, cập nhật khi bản mới nhất cũ hơn REFRESH_DAYS (mặc định 7 ngày).

Secret KHÔNG nằm trong repo — đọc lúc chạy từ FLOWBOARD_TREND_SECRETS (mặc định STORAGE_DIR/secrets/google):
  google_ads.env (GOOGLE_ADS_DEVELOPER_TOKEN, GOOGLE_ADS_CUSTOMER_ID, GOOGLE_ADS_LOGIN_CUSTOMER_ID),
  google_token.json (client_id, client_secret, refresh_token), gsc_service_account.json.

Chạy tay: python -m flowboard.services.kw_trend [--no-ai] [--cat nails]
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import re
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

from flowboard.config import STORAGE_DIR

logger = logging.getLogger(__name__)

SECRETS = Path(os.getenv("FLOWBOARD_TREND_SECRETS", STORAGE_DIR / "secrets" / "google"))
DB_FILE = STORAGE_DIR / "kw_trend.sqlite"
REFRESH_DAYS = float(os.getenv("FLOWBOARD_TREND_REFRESH_DAYS", "7"))
GSC_SITE = "https://handoranails.com/"
VERSIONS = ["v25", "v24", "v23", "v22", "v21"]
MONTHS = ["", "JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST",
          "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"]
GEO_US = ["2840"]
GEO_INTL = ["2124", "2036", "2826"]  # Canada, Úc, Anh (EU gom theo UK — thị trường tiếng Anh lớn nhất châu Âu)

# ── bộ seed theo mục ────────────────────────────────────────────────────
# Màu sắc: hex là ô màu minh hoạ (do người chọn), không phải số liệu.
CATS: dict[str, dict] = {
    "nails": {
        "label": "Nails",
        "core": ["nail", "manicure", "press on", "press-on"],
        "seeds": [
            "press on nails", "press on nails short", "almond press on nails", "reusable press on nails",
            "custom press on nails", "luxury press on nails", "nail designs", "nail art", "nail ideas",
            "christmas nails", "winter nails", "new years nails", "valentines nails", "spring nails",
            "summer nails", "fall nails", "halloween nails", "thanksgiving nails", "easter nails",
            "4th of july nails", "french tip nails", "almond nails", "coffin nails", "short nail designs",
            "square nails", "chrome nails", "cat eye nails", "3d nails", "glitter nails", "ombre nails",
            "milky white nails", "aura nails", "glazed donut nails", "jelly nails", "nail charms",
            "gel x nails", "birthday nails", "wedding nails", "vacation nails", "minimalist nails",
            "snowflake nails", "velvet nails", "bow nails", "christmas nail designs", "cute nails",
        ],
    },
    "fashion": {
        "label": "Thời trang",
        "core": [],
        "seeds": [
            "winter outfits", "christmas outfit", "new years eve outfit", "valentines day outfit",
            "date night outfit", "holiday party outfit", "party outfit", "outfit ideas", "spring outfits",
            "summer outfits", "fall outfits", "coquette aesthetic", "clean girl aesthetic", "old money aesthetic",
            "mob wife aesthetic", "quiet luxury", "y2k fashion", "cottagecore", "balletcore", "bow trend",
            "burgundy outfit", "leopard print outfit", "pearl jewelry", "gold jewelry", "chunky gold rings",
            "matching set outfit", "wedding guest dress", "bridesmaid dresses", "prom dresses", "boho outfit",
            "red dress", "corset top", "maxi skirt outfit", "brown outfit",
        ],
    },
    "trend": {
        "label": "Trend chung",
        "core": [],
        "seeds": [
            "gift ideas for her", "christmas gifts for her", "stocking stuffers for women", "secret santa gifts",
            "valentines gifts for her", "galentines day", "mothers day gifts", "birthday gift ideas for her",
            "self care gifts", "bachelorette party", "girls night", "spa day at home", "beauty advent calendar",
            "skincare routine", "glass skin", "lip oil", "hair bows", "makeup trends", "vision board",
            "new year resolution", "winter wedding", "coquette room decor", "cozy aesthetic", "hygge",
            "color of the year", "pinterest trends", "self care ideas", "wedding season", "prom",
            "graduation party", "summer vacation",
        ],
    },
    "colors": {
        "label": "Màu sắc",
        "core": ["nail"],
        "seeds": [
            "cherry red nails", "burgundy nails", "mocha nails", "chocolate brown nails", "chrome nails",
            "silver chrome nails", "gold nails", "milky white nails", "nude nails", "pink nails",
            "baby pink nails", "hot pink nails", "red nails", "black nails", "navy blue nails",
            "emerald green nails", "sage green nails", "olive green nails", "lavender nails", "purple nails",
            "baby blue nails", "ice blue nails", "orange nails", "yellow nails", "butter yellow nails",
            "white nails", "plum nails", "terracotta nails", "champagne nails", "dark red nails",
        ],
        "swatch": {
            "cherry red": "#8B0A1A", "burgundy": "#6D1A2B", "mocha": "#7B5544", "chocolate brown": "#4A2C21",
            "silver chrome": "#C0C2C9", "chrome": "#C9CED6", "gold": "#C9A24A", "milky white": "#F3EFE6",
            "nude": "#D8B4A0", "baby pink": "#F8C8D4", "hot pink": "#E5398C", "pink": "#F3A6C0",
            "dark red": "#6B0F1A", "red": "#C1121F", "black": "#111111", "navy blue": "#1F2A5A",
            "emerald green": "#0B6E4F", "sage green": "#9CAF88", "olive green": "#6B7A3A",
            "lavender": "#B9A3D9", "purple": "#6A3FA0", "baby blue": "#A8CCE8", "ice blue": "#CFE6F2",
            "orange": "#F2762E", "butter yellow": "#F6E7A1", "yellow": "#F4D35E", "white": "#FFFFFF",
            "plum": "#5E2750", "terracotta": "#C0603A", "champagne": "#E9D7B3", "brown": "#6B4226",
            "green": "#2E8B57", "blue": "#2F6FD6", "silver": "#C0C0C8", "beige": "#E8D8C4",
            "maroon": "#5C1A1B", "wine": "#5B1A2A", "coral": "#F27C6B", "peach": "#F7B89A",
            "lilac": "#C8A2C8", "mint": "#A8E6CF", "teal": "#1F8A8A", "grey": "#8A8D93", "gray": "#8A8D93",
            "neon": "#C6FF00", "rose gold": "#D8A39D", "mauve": "#B784A7", "espresso": "#3B2418",
            "caramel": "#B87333", "cream": "#F5ECD7", "ivory": "#F6F1E3", "berry": "#7A1F45",
            "fuchsia": "#D4307A", "magenta": "#C2185B", "cobalt": "#1F4FB8", "sky blue": "#87C4EE",
            "forest green": "#1E4D2B", "dark green": "#1B4332", "metallic": "#B8BCC6", "pearl": "#EDE6DA",
        },
    },
}


# ── credential + gọi API ────────────────────────────────────────────────
_tok: dict = {}
_lock = threading.Lock()


def _env() -> dict:
    f = SECRETS / "google_ads.env"
    if not f.exists():
        raise RuntimeError("missing_google_ads_secrets")
    return {k.strip(): v.strip() for k, v in (l.split("=", 1) for l in f.read_text(encoding="utf-8").splitlines() if "=" in l)}


def _post_form(url: str, data: dict) -> dict:
    return json.load(urllib.request.urlopen(url, urllib.parse.urlencode(data).encode(), timeout=60))


def _ads_token() -> str:
    """Access token Google Ads từ refresh_token (chỉ giữ trong RAM, không ghi file)."""
    if _tok.get("ads_exp", 0) > time.time() + 60:
        return _tok["ads"]
    t = json.loads((SECRETS / "google_token.json").read_text(encoding="utf-8"))
    r = _post_form("https://oauth2.googleapis.com/token", {
        "client_id": t["client_id"], "client_secret": t["client_secret"],
        "refresh_token": t["refresh_token"], "grant_type": "refresh_token"})
    _tok["ads"], _tok["ads_exp"] = r["access_token"], time.time() + int(r.get("expires_in", 3600))
    return _tok["ads"]


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _gsc_token() -> str:
    """Service account → JWT RS256 → access token (webmasters.readonly)."""
    if _tok.get("gsc_exp", 0) > time.time() + 60:
        return _tok["gsc"]
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    sa = json.loads((SECRETS / "gsc_service_account.json").read_text(encoding="utf-8"))
    now = int(time.time())
    head = _b64(json.dumps({"alg": "RS256", "typ": "JWT"}).encode())
    claim = _b64(json.dumps({"iss": sa["client_email"], "scope": "https://www.googleapis.com/auth/webmasters.readonly",
                             "aud": sa.get("token_uri", "https://oauth2.googleapis.com/token"),
                             "iat": now, "exp": now + 3600}).encode())
    key = serialization.load_pem_private_key(sa["private_key"].encode(), password=None)
    sig = key.sign(f"{head}.{claim}".encode(), padding.PKCS1v15(), hashes.SHA256())
    r = _post_form(sa.get("token_uri", "https://oauth2.googleapis.com/token"), {
        "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": f"{head}.{claim}.{_b64(sig)}"})
    _tok["gsc"], _tok["gsc_exp"] = r["access_token"], now + int(r.get("expires_in", 3600))
    return _tok["gsc"]


def _ads_call(path: str, body: dict) -> dict:
    env, last = _env(), None
    for v in VERSIONS:
        hdr = {"Authorization": "Bearer " + _ads_token(), "developer-token": env["GOOGLE_ADS_DEVELOPER_TOKEN"],
               "Content-Type": "application/json"}
        if env.get("GOOGLE_ADS_LOGIN_CUSTOMER_ID"):
            hdr["login-customer-id"] = env["GOOGLE_ADS_LOGIN_CUSTOMER_ID"]
        req = urllib.request.Request(f"https://googleads.googleapis.com/{v}/{path}", data=json.dumps(body).encode(),
                                     method="POST", headers=hdr)
        for attempt in range(4):
            try:
                return json.load(urllib.request.urlopen(req, timeout=120))
            except urllib.error.HTTPError as e:
                last = (e.code, e.read().decode("utf-8", "replace"))
                if e.code == 429 or "RESOURCE_EXHAUSTED" in last[1]:
                    time.sleep(10 * (attempt + 1))
                    continue
                break
        if last and (last[0] == 404 or "UNSUPPORTED_VERSION" in last[1]):
            continue
        raise RuntimeError(f"google_ads HTTP {last[0]}: {last[1][:400]}")
    raise RuntimeError(f"google_ads HTTP {last[0] if last else '?'}: no supported version")


def _month_range(n: int = 24) -> tuple[dict, dict, list[str]]:
    """n tháng trọn gần nhất (bỏ tháng hiện tại chưa hết)."""
    today = date.today()
    end = date(today.year, today.month, 1) - timedelta(days=1)  # cuối tháng trước
    ms = []
    y, m = end.year, end.month
    for _ in range(n):
        ms.append(f"{y}-{m:02d}")
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    ms.reverse()
    s = ms[0].split("-")
    return ({"year": int(s[0]), "month": MONTHS[int(s[1])]},
            {"year": end.year, "month": MONTHS[end.month]}, ms)


def _parse(results: list, months: list[str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for r in results:
        kw = (r.get("text") or r.get("searchQuery") or "").strip().lower()
        m = r.get("keywordIdeaMetrics") or r.get("keywordMetrics") or {}
        if not kw or not m:
            continue
        mv = {f"{x['year']}-{MONTHS.index(x['month']):02d}": int(x.get("monthlySearches", 0) or 0)
              for x in m.get("monthlySearchVolumes", []) if x.get("month") in MONTHS}
        out[kw] = {
            "kw": kw,
            "avg": int(m.get("avgMonthlySearches", 0) or 0),
            "comp": m.get("competition") or None,
            "comp_idx": int(m["competitionIndex"]) if m.get("competitionIndex") not in (None, "") else None,
            "cpc_lo": round(int(m.get("lowTopOfPageBidMicros", 0) or 0) / 1e6, 2) or None,
            "cpc_hi": round(int(m.get("highTopOfPageBidMicros", 0) or 0) / 1e6, 2) or None,
            "series": [mv.get(x) for x in months],
        }
    return out


def _base(geo: list[str]) -> dict:
    return {"geoTargetConstants": [f"geoTargetConstants/{g}" for g in geo], "language": "languageConstants/1000",
            "keywordPlanNetwork": "GOOGLE_SEARCH", "includeAdultKeywords": False}


def historical(keywords: list[str], geo: list[str], months: list[str], rng: tuple[dict, dict]) -> dict[str, dict]:
    cid = _env()["GOOGLE_ADS_CUSTOMER_ID"]
    body = {**_base(geo), "keywords": keywords,
            "historicalMetricsOptions": {"yearMonthRange": {"start": rng[0], "end": rng[1]}}}
    return _parse(_ads_call(f"customers/{cid}:generateKeywordHistoricalMetrics", body).get("results", []), months)


def ideas(seeds: list[str], geo: list[str], months: list[str], rng: tuple[dict, dict], limit: int = 600) -> dict[str, dict]:
    cid = _env()["GOOGLE_ADS_CUSTOMER_ID"]
    body = {**_base(geo), "keywordSeed": {"keywords": seeds[:20]}, "pageSize": limit,
            "historicalMetricsOptions": {"yearMonthRange": {"start": rng[0], "end": rng[1]}}}
    return _parse(_ads_call(f"customers/{cid}:generateKeywordIdeas", body).get("results", []), months)


def gsc_queries(days: int = 90) -> tuple[dict[str, dict], dict]:
    end = date.today() - timedelta(days=3)  # GSC trễ ~2–3 ngày
    start = end - timedelta(days=days - 1)
    url = f"https://searchconsole.googleapis.com/webmasters/v3/sites/{urllib.parse.quote(GSC_SITE, safe='')}/searchAnalytics/query"
    body = {"startDate": start.isoformat(), "endDate": end.isoformat(), "dimensions": ["query"], "rowLimit": 25000}
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Authorization": "Bearer " + _gsc_token(), "Content-Type": "application/json"})
    rows = json.load(urllib.request.urlopen(req, timeout=120)).get("rows", [])
    out = {r["keys"][0].strip().lower(): {"clicks": int(r["clicks"]), "impr": int(r["impressions"]),
                                         "pos": round(float(r["position"]), 1)} for r in rows}
    return out, {"start": start.isoformat(), "end": end.isoformat(), "queries": len(out)}


# ── chỉ số ──────────────────────────────────────────────────────────────
def _avg(xs: list) -> Optional[float]:
    v = [x for x in xs if x is not None]
    return sum(v) / len(v) if v else None


def _growth(a: Optional[float], b: Optional[float]) -> Optional[float]:
    if a is None or b is None or b <= 0:
        return None
    return round((a - b) / b * 100, 1)


def metrics(row: dict) -> dict:
    s = row["series"]
    n = len(s)
    last3 = _avg(s[-3:]) if n >= 3 else None
    prev3 = _avg(s[-6:-3]) if n >= 6 else None
    yoy3 = _avg(s[-15:-12]) if n >= 15 else None
    last12 = _avg(s[-12:]) if n >= 12 else None
    prev12 = _avg(s[-24:-12]) if n >= 24 else None
    row["g3"] = _growth(last3, prev3)          # 3 tháng gần nhất so với 3 tháng trước đó
    row["g12"] = _growth(last3, yoy3)          # 3 tháng gần nhất so với cùng kỳ năm trước (khử mùa vụ)
    row["g_year"] = _growth(last12, prev12)    # 12 tháng gần nhất so với 12 tháng trước đó
    row["last3"] = round(last3) if last3 is not None else None
    peak = max(range(n), key=lambda i: s[i] or 0) if n and any(s) else None
    row["peak"] = peak
    g = row["g12"] if row["g12"] is not None else row["g3"]
    row["group"] = None if g is None else ("up" if g >= 20 else "down" if g <= -20 else "flat")
    return row


def _relevant(kw: str, core: list[str]) -> bool:
    return not core or any(c in kw for c in core)


def _swatch(kw: str, sw: dict) -> Optional[str]:
    for name in sorted(sw, key=len, reverse=True):
        if re.search(rf"\b{re.escape(name)}\b", kw):
            return sw[name]
    return None


def build_cat(cat: str, gsc: Optional[dict]) -> dict:
    spec = CATS[cat]
    s0, s1, months = _month_range(24)
    rng = (s0, s1)
    seeds = list(dict.fromkeys(k.lower() for k in spec["seeds"]))
    us = historical(seeds, GEO_US, months, rng)
    time.sleep(1.5)
    # gợi ý từ Google: lấy ý tưởng từ seed lớn nhất, giữ từ có volume ≥ 1.000 + đang lên, không trùng seed
    top_seeds = sorted(us.values(), key=lambda r: -r["avg"])[:15]
    idea_rows: dict[str, dict] = {}
    try:
        raw = ideas([r["kw"] for r in top_seeds] or seeds[:15], GEO_US, months, rng)
        cand = [metrics(r) for k, r in raw.items() if k not in us and r["avg"] >= 1000 and _relevant(k, spec["core"])
                and "near me" not in k]
        cand = [r for r in cand if (r.get("g12") or -999) >= 20 or (r.get("g3") or -999) >= 30]
        if spec.get("swatch"):  # Màu: chỉ giữ "<màu> nails", bỏ polish/gel/toenail
            cand = [r for r in cand if _swatch(r["kw"], spec["swatch"]) and r["kw"].endswith("nails")
                    and not re.search(r"polish|gel|toe|armou?r", r["kw"])]
        cand.sort(key=lambda r: -((r.get("g12") or r.get("g3") or 0) * min(r["avg"], 50000) ** 0.5))
        seen = {tuple(r["series"]) for r in us.values()}
        for r in cand:  # Google trả nhiều biến thể cùng 1 series → giữ 1
            sig = tuple(r["series"])
            if sig in seen:
                continue
            seen.add(sig)
            idea_rows[r["kw"]] = r
            if len(idea_rows) >= 25:
                break
    except Exception as e:  # noqa: BLE001 — ideas chỉ là phần thêm
        logger.warning("kw_trend ideas %s failed: %s", cat, e)
    time.sleep(1.5)
    intl = historical(seeds + list(idea_rows), GEO_INTL, months, rng)
    rows = []
    for kw in seeds:
        if kw not in us:
            rows.append({"kw": kw, "src": "seed", "missing": True})
            continue
        r = metrics(dict(us[kw]))
        r["src"] = "seed"
        rows.append(r)
    for kw, r in idea_rows.items():
        r["src"] = "idea"
        rows.append(r)
    for r in rows:
        it = intl.get(r["kw"])
        if it:
            it = metrics(dict(it))
            r["intl"] = {"avg": it["avg"], "g12": it["g12"], "g3": it["g3"]}
        if gsc is not None and not r.get("missing"):
            ex = gsc.get(r["kw"])
            cont = [v for q, v in gsc.items() if r["kw"] in q]
            r["gsc"] = {
                "clicks": ex["clicks"] if ex else None, "impr": ex["impr"] if ex else None, "pos": ex["pos"] if ex else None,
                "c_clicks": sum(v["clicks"] for v in cont), "c_impr": sum(v["impr"] for v in cont), "c_n": len(cont),
            }
        if spec.get("swatch"):
            r["hex"] = _swatch(r["kw"], spec["swatch"])
    return {"cat": cat, "label": spec["label"], "months": months, "rows": rows,
            "geo": {"main": "US", "intl": "CA + AU + UK"}}


# ── AI phân tích ────────────────────────────────────────────────────────
_AI_SYSTEM = (
    "Bạn là chuyên gia nghiên cứu thị trường cho Handora Nails — shop press-on nails thủ công bán cho khách nữ ở Mỹ, "
    "Canada, Úc, châu Âu. Chỉ dựa trên số liệu được đưa (volume tìm kiếm Google theo tháng, tăng trưởng %), "
    "không bịa số. Viết tiếng Việt, ngắn gọn, cụ thể, có thể làm ngay. Trả về DUY NHẤT một JSON hợp lệ.\n"
    "Luật Handora: KHÔNG làm idea xoay quanh hạn giao hàng ('kịp Giáng sinh', 'ship before…', express); "
    "không hứa giảm giá/mã; sản xuất 2–3 ngày + ship 7–10 ngày nên mùa lễ còn dưới ~3 tuần là đã muộn, "
    "hãy hướng idea sang mùa/lễ kế tiếp; tên sản phẩm gợi ý tối đa 2 từ tiếng Anh."
)


def _ai_prompt(d: dict) -> str:
    rows = [r for r in d["rows"] if not r.get("missing")]
    def line(r):
        g = r.get("gsc") or {}
        gs = f", site clicks {g.get('clicks') or 0}/impr {g.get('impr') or 0}" if g else ""
        return (f"- {r['kw']}: TB {r['avg']}/tháng, 3T gần nhất {r.get('last3')}, so 3T trước {r.get('g3')}%, "
                f"so cùng kỳ {r.get('g12')}%, cạnh tranh {r.get('comp')}{gs}")
    up = sorted([r for r in rows if r.get("g12") is not None], key=lambda r: -r["g12"])[:18]
    down = sorted([r for r in rows if r.get("g12") is not None], key=lambda r: r["g12"])[:8]
    big = sorted(rows, key=lambda r: -r["avg"])[:12]
    m = d["months"]
    return (
        f"Mục: {d['label']}. Dữ liệu Google Keyword Planner, thị trường US, {m[0]} → {m[-1]}.\n"
        f"Hôm nay: {date.today().isoformat()}.\n\nTăng mạnh nhất (so cùng kỳ năm trước):\n" + "\n".join(map(line, up)) +
        "\n\nGiảm mạnh nhất:\n" + "\n".join(map(line, down)) +
        "\n\nVolume lớn nhất:\n" + "\n".join(map(line, big)) +
        "\n\nTrả JSON: {\"summary\": [3-5 câu nhận định trend nổi bật, mỗi câu có số liệu dẫn chứng], "
        "\"ideas\": [6-10 object {\"title\": tên idea ngắn, \"type\": \"mẫu móng\"|\"content\"|\"ads\"|\"phối màu\", "
        "\"detail\": 1-2 câu làm gì cụ thể, \"keywords\": [từ khoá làm căn cứ]}]}. "
        "Idea phải hợp với press-on nails Handora và mùa sắp tới (1–3 tháng tới)."
    )


def _json_from(text: str) -> Optional[dict]:
    m = re.search(r"\{.*\}", text or "", re.S)
    if not m:
        return None
    try:
        return json.loads(m.group(0))
    except Exception:
        return None


async def ai_analyse(d: dict) -> dict:
    from flowboard.services.llm.registry import run_llm

    try:
        text = await run_llm("planner", _ai_prompt(d), system_prompt=_AI_SYSTEM, timeout=180.0)
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)[:300]}
    j = _json_from(text)
    if not j:
        return {"error": "ai_bad_json"}
    return {"summary": [str(x) for x in (j.get("summary") or [])][:6],
            "ideas": [i for i in (j.get("ideas") or []) if isinstance(i, dict)][:10],
            "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}


# ── cache ───────────────────────────────────────────────────────────────
def _conn() -> sqlite3.Connection:
    c = sqlite3.connect(DB_FILE, timeout=30)
    c.execute("create table if not exists snap (id integer primary key, cat text, at text, data text)")
    c.execute("create index if not exists snap_cat on snap(cat, id)")
    return c


def save(cat: str, d: dict) -> None:
    with _conn() as c:
        c.execute("insert into snap(cat, at, data) values (?,?,?)", (cat, d["updated_at"], json.dumps(d, ensure_ascii=False)))
        c.execute("delete from snap where cat=? and id not in (select id from snap where cat=? order by id desc limit 12)", (cat, cat))


def latest(cat: Optional[str] = None) -> dict:
    if not DB_FILE.exists():
        return {}
    with _conn() as c:
        q = "select cat, data from snap where id in (select max(id) from snap group by cat)"
        out = {k: json.loads(v) for k, v in c.execute(q)}
    return {cat: out[cat]} if cat and cat in out else ({} if cat else out)


def last_at() -> Optional[datetime]:
    d = latest()
    ts = [v.get("updated_at") for v in d.values() if v.get("updated_at")]
    if len(d) < len(CATS) or not ts:
        return None
    return min(datetime.fromisoformat(t) for t in ts)


_state = {"running": False, "error": None, "started": None, "finished": None}


def state() -> dict:
    return dict(_state, secrets=(SECRETS / "google_ads.env").exists(), refresh_days=REFRESH_DAYS)


async def refresh(cats: Optional[list[str]] = None, ai: bool = True) -> dict:
    if _state["running"]:
        return {"ok": False, "detail": "running"}
    _state.update(running=True, error=None, started=datetime.now(timezone.utc).isoformat(timespec="seconds"))
    done = []
    try:
        gsc, gmeta = None, None
        try:
            gsc, gmeta = await asyncio.to_thread(gsc_queries, 90)
        except Exception as e:  # noqa: BLE001
            logger.warning("kw_trend gsc failed: %s", e)
            gmeta = {"error": str(e)[:200]}
        for cat in cats or list(CATS):
            d = await asyncio.to_thread(build_cat, cat, gsc)
            d["gsc_meta"] = gmeta
            d["updated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
            d["ai"] = await ai_analyse(d) if ai else None
            save(cat, d)
            done.append(cat)
            logger.info("kw_trend %s: %d rows", cat, len(d["rows"]))
        return {"ok": True, "done": done}
    except Exception as e:  # noqa: BLE001
        logger.exception("kw_trend refresh failed")
        _state["error"] = str(e)[:400]
        return {"ok": False, "detail": str(e)[:400], "done": done}
    finally:
        _state.update(running=False, finished=datetime.now(timezone.utc).isoformat(timespec="seconds"))


async def trend_loop() -> None:
    """Chạy nền: kiểm mỗi giờ, cập nhật khi cache cũ hơn REFRESH_DAYS. Không có secret thì im."""
    await asyncio.sleep(120)
    while True:
        try:
            if (SECRETS / "google_ads.env").exists():
                t = last_at()
                if t is None or datetime.now(timezone.utc) - t > timedelta(days=REFRESH_DAYS):
                    await refresh()
        except Exception:  # noqa: BLE001
            logger.exception("kw_trend loop")
        await asyncio.sleep(3600)


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("--cat", action="append")
    ap.add_argument("--no-ai", action="store_true")
    a = ap.parse_args()
    logging.basicConfig(level=logging.INFO)
    print(json.dumps(asyncio.run(refresh(a.cat, ai=not a.no_ai)), ensure_ascii=False))
