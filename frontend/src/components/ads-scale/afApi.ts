import { api } from "../../api/client";

export interface AfTarget {
  has_data: boolean; ages?: string; genders?: string; locations?: string[]; eu_reach?: number;
  breakdown?: { age: string; gender: string; reach: number }[];
}
export interface AfScoreParts { days: number; versions: number; reposts: number; active: number; label: string }
export interface AfAd {
  id: string; brand: string; page_id: string | null; page_name?: string | null; start_date: string | null; end_date?: string | null;
  last_seen: string | null; days_running: number | null; versions: number | null; reposts?: number | null;
  type: string | null; ad_kind: string | null; season: string | null; media_path: string | null; thumb_path: string | null;
  media_list: string[]; platforms: string[]; countries: string[]; target: AfTarget;
  body: string | null; title: string | null; link_desc?: string | null; cta: string | null; link: string | null;
  active: number | null; win_signal: number | null; score: number | null; score_parts: AfScoreParts | null;
  w?: number | null; h?: number | null;
  siblings?: { id: string; thumb_path: string | null; media_path: string | null; score: number | null }[];
}
export interface AfFacets {
  brand: { key: string; n: number }[]; type: { key: string; n: number }[]; kind: { key: string; n: number }[];
  season: { key: string; n: number }[]; total: number; last_update: string | null; competitors: number;
  active?: { key: number; n: number }[];
}
export type AfSort = "newest" | "score" | "days" | "versions";
export interface AfQuery {
  brand?: string[]; type?: string[]; kind?: string; season?: string; active?: number; win?: number;
  d0?: string; d1?: string; q?: string; sort?: AfSort; page?: number; per?: number;
}
export interface AfCompetitor {
  id: number; name: string | null; page_id: string | null; query: string | null; ads_url: string | null; active: number;
  priority: number; created_at: string | null; last_scraped: string | null; n_ads: number | null; n_ads_db: number;
  status: "pending" | "ok" | "error" | "running" | null; err: string | null; scrape_now: number;
}

const B = "/api/af";
function qs(q: Record<string, unknown>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) v.forEach((x) => p.append(k, String(x)));
    else p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}
const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

export const afApi = {
  feed: (q: AfQuery) => api<{ total: number; items: AfAd[] }>(`${B}/feed${qs({ ...q })}`),
  item: (id: string) => api<AfAd>(`${B}/feed/item/${encodeURIComponent(id)}`),
  facets: () => api<AfFacets>(`${B}/facets`),
  competitors: () => api<{ items: AfCompetitor[] }>(`${B}/competitors`),
  addCompetitor: (input: string) => api<{ item: AfCompetitor; existing: boolean }>(`${B}/competitors`, json("POST", { input })),
  scrapeNow: (id: number) => api<{ item: AfCompetitor }>(`${B}/competitors/${id}`, json("PATCH", { scrape_now: 1 })),
  removeCompetitor: (id: number) => api<{ ok: boolean }>(`${B}/competitors/${id}`, json("DELETE")),
};

export const adsLibraryUrl = (id: string) => `https://www.facebook.com/ads/library/?id=${encodeURIComponent(id)}`;
