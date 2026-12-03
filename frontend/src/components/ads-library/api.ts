import { api } from "../../api/client";

export interface AlCard {
  live?: boolean | number | null;
  key: string;
  kind: string;
  thumb: string | null;
  file: string | null;
  spend: number;
  roas: number | null;
  purchases: number;
  label: string;
  n_tests: number;
  concept_id: string | null;
  concept_name: string | null;
  concept_label: string | null;
  season: string | null;
  first_date: string | null;
  last_date: string | null;
  w?: number | null;
  h?: number | null;
}

export interface AlTest {
  adset_id: string;
  adset: string | null;
  camp: string | null;
  bm: string | null;
  start_date: string | null;
  end_date: string | null;
  spend: number;
  purchases: number;
  roas: number | null;
  link_ctr: number | null;
  result: string;
  reason_codes: string[] | null;
  evidence: Record<string, number | string | null> | null;
  pair_note: string | null;
  timing: string | null;
  page_type: string | null;
  funnel_break: string | null;
}

export interface AlConcept {
  concept_id: string;
  name: string;
  description: string | null;
  label: string;
  n_creatives: number;
  n_tests: number;
  n_tests_enough: number;
  n_wins: number;
  n_wins_prospecting: number;
  win_rate: number | null;
  spend: number;
  roas: number | null;
  seasons: string[] | null;
}

export interface AlConditions {
  concept_id: string;
  conditions: Record<string, Record<string, string> | number> | null;
  top_loss_codes: [string, number][] | null;
  fix_hint: string | null;
}

export interface AlSeasonRow {
  season_key: string;
  season_name: string;
  holiday_next: string | null;
  window_open: string | null;
  kind: "win" | "loss";
  concept_id: string;
  concept_name?: string;
  creative_key: string;
  thumb?: string | null;
  n_tests: number;
  n_wins: number;
  spend: number;
  roas: number | null;
  conditions: string[] | null;
  loss_codes: [string, number][] | null;
  fix_hint: string | null;
  best_lead: string | null;
  confidence: string | null;
}

export interface AlSeason {
  season_key: string;
  season_name: string;
  holiday_next: string | null;
  window_open: string | null;
  best_lead: string | null;
  confidence: string | null;
  upcoming: boolean;
  win: AlSeasonRow[];
  loss: AlSeasonRow[];
}

export interface AlDetail extends AlCard {
  width: number | null;
  height: number | null;
  tags: Record<string, string | number | null>;
  copy: { headline: string | null; body: string | null; link: string | null; cta: string | null; name: string | null } | null;
  live: number;
  segments: Record<string, { spend: number; roas: number | null }>;
  tests: AlTest[];
  concept: AlConcept | null;
  concept_conditions: AlConditions | null;
  next_seasons: AlSeasonRow[];
  same_concept: AlCard[];
}

export interface AlMeta {
  built_at: string | null;
  creatives: number;
  ads: number;
  concepts: number;
  spend: number;
  roas: number | null;
  d0: string | null;
  d1: string | null;
  breakeven: number;
  win_roas: number;
  aov: number;
  cpa_be: number;
  ctr_median: number;
  k_meta: number;
}

export interface AlFacets {
  total: number;
  label: { key: string; n: number }[];
  clabel: { key: string; n: number }[];
  concept: { key: string; name: string; n: number }[];
  season: { key: string; n: number }[];
  kind: { key: string; n: number }[];
  bm: { key: string; n: number }[];
  status?: { key: string; n: number }[];
}

export interface AlQuery {
  concept?: string;
  label?: string;
  clabel?: string;
  season?: string;
  kind?: string;
  bm?: string;
  q?: string;
  sort?: string;
  status?: string;
  d0?: string;
  d1?: string;
}

export interface AlInsight {
  meta: AlMeta;
  labels: { label: string; n: number; sp: number; roas: number | null }[];
  budget_modes: { bm: string; n: number; sp: number; roas: number }[];
  reasons: { win: { code: string; n: number }[]; loss: { code: string; n: number }[] };
  concepts: AlConcept[];
}

function qs(o: Record<string, string | number | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export interface AlDay { d: string; spend: number; value: number; pur: number; ctr: number | null; freq: number | null }
export interface AlLife {
  adset_id: string; adset?: string | null; days: number; d0: string | null; d1: string | null;
  peak_start: number | null; peak_roas: number | null; fatigue_day: number | null; fatigue_date: string | null;
  post_spend: number | null; post_excess: number | null; label: string | null; [k: string]: unknown;
}
export interface AlTemplate extends AlCard {
  peak_roas: number | null; late_off: number; fatigue_day: number | null;
  scale_to: { season_name: string; holiday_next: string | null; window_open: string | null }[];
}

export interface AlTop { key: string; name: string; concept: string | null; thumb: string | null; spend: number; roas: number; purchases: number; type: string }

export const alMedia = (p: string | null | undefined) => (p ? `/api/al/media/${p}` : "");
/** Thumbnail nhỏ (webp, server cache) cho lưới/thẻ: w ∈ 160/320/480/640. Ảnh gốc chỉ dùng ở lightbox/nguồn Scale. */
export const alThumb = (p: string | null | undefined, w: 160 | 320 | 480 | 640 = 480) => (p ? `/api/al/media/${p}${/\.(jpe?g|png|webp)$/i.test(p) ? `?w=${w}` : ""}` : "");

export const alApi = {
  meta: () => api<AlMeta>("/api/al/meta"),
  facets: (q: AlQuery) => api<AlFacets>(`/api/al/facets${qs({ ...q, sort: undefined })}`),
  creatives: (q: AlQuery, page = 1, per = 48) => api<{ total: number; items: AlCard[] }>(`/api/al/creatives${qs({ ...q, page, per })}`),
  creative: (key: string) => api<AlDetail>(`/api/al/creatives/${encodeURIComponent(key)}`),
  concepts: () => api<{ items: AlConcept[] }>("/api/al/concepts"),
  seasons: () => api<{ today: string; items: AlSeason[] }>("/api/al/seasons"),
  daily: (key: string) => api<{ days: AlDay[]; lifecycle: AlLife[] }>(`/api/al/daily${qs({ key })}`),
  templates: () => api<{ items: AlTemplate[]; win_roas: number }>("/api/al/templates"),
  insight: () => api<AlInsight>("/api/al/insight"),
  top: (days: number, n = 10) => api<{ items: AlTop[]; days: number; d0: string | null; d1: string | null }>(`/api/al/top?days=${days}&n=${n}`),
};
