"""Read-only lookup of Shopify variant SKUs so the Kanban popup never suggests
or accepts a product code that is already a live SKU.

Token: SHOPIFY_ADMIN_TOKEN + SHOPIFY_STORE in the server env (read_products is
enough). Results are cached briefly; any failure returns ``None`` ("unknown")
and callers decide how strict to be.
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
import urllib.request
from typing import Optional

logger = logging.getLogger(__name__)

_TTL = 120.0
_CACHE: dict[str, tuple[float, dict[str, dict]]] = {}
_API = "2025-01"


def _store() -> Optional[str]:
    s = (os.getenv("SHOPIFY_STORE") or "").strip()
    if not s:
        return None
    return s if s.endswith(".myshopify.com") else s + ".myshopify.com"


def configured() -> bool:
    return bool(_store() and os.getenv("SHOPIFY_ADMIN_TOKEN"))


def _gql(query: str, variables: dict) -> dict:
    req = urllib.request.Request(
        f"https://{_store()}/admin/api/{_API}/graphql.json",
        data=json.dumps({"query": query, "variables": variables}).encode(),
        headers={"X-Shopify-Access-Token": os.environ["SHOPIFY_ADMIN_TOKEN"],
                 "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=12) as r:
        out = json.loads(r.read().decode())
    if out.get("errors"):
        raise RuntimeError(str(out["errors"])[:200])
    return out["data"]


_Q = """query($q: String!, $after: String) {
  productVariants(first: 250, query: $q, after: $after) {
    nodes { sku product { title status } }
    pageInfo { hasNextPage endCursor }
  }
}"""


def skus_with_stem(stem: str) -> Optional[dict[str, dict]]:
    """All SKUs starting with ``stem`` (e.g. 'PA_SPR27_') → {SKU: {title, status}}.
    None when Shopify is not configured or unreachable."""
    stem = stem.strip().upper()
    if not configured() or not re.fullmatch(r"[A-Z0-9_]{3,30}", stem):
        return None
    hit = _CACHE.get(stem)
    if hit and time.time() - hit[0] < _TTL:
        return hit[1]
    found: dict[str, dict] = {}
    after = None
    try:
        for _ in range(8):
            d = _gql(_Q, {"q": f"sku:{stem}*", "after": after})["productVariants"]
            for n in d["nodes"]:
                sku = (n.get("sku") or "").strip().upper()
                if sku.startswith(stem):
                    p = n.get("product") or {}
                    found.setdefault(sku, {"title": p.get("title") or "", "status": p.get("status") or ""})
            if not d["pageInfo"]["hasNextPage"]:
                break
            after = d["pageInfo"]["endCursor"]
    except Exception as exc:  # noqa: BLE001
        logger.warning("shopify sku lookup %s failed: %s", stem, exc)
        return None
    _CACHE[stem] = (time.time(), found)
    return found


def base_code(sku: str) -> str:
    """'PA_SPR27_01-M' / 'PA_SPR27_01_S' → 'PA_SPR27_01' (size suffixes ignored)."""
    m = re.match(r"([A-Z]{2,4}_[A-Z0-9]{2,10}_\d{1,3})", sku.upper())
    return m.group(1) if m else sku.upper()
