import { api } from "../../api/client";

export type JobStatus = "draft" | "queued" | "running" | "review" | "done" | "failed" | "cancelled";
export type ScaleAction = "analyze" | "products" | "refcheck" | "webscan" | "generate" | "copy" | "redo" | "notify";

export interface AsCampaign {
  season?: string;
  collection?: string;
  offers?: string[];
  offers_all?: string[];
  keys?: string[];
  headline?: string;
  headlines?: string[];
  message?: string;
  sources?: Record<string, string>;
}
export interface AsParams {
  preset?: string;
  n?: number;
  custom_urls?: string[];
  campaign?: AsCampaign;
  action?: ScaleAction | null;
  src?: { name?: string; thumb?: string | null; brand?: string; win_score?: number; roas?: number; spend?: number; tpl?: string };
  [k: string]: unknown;
}
export interface AsAnalysis {
  template?: string;
  confidence?: number;
  has_product?: boolean;
  ref_need?: string;
  text_slots?: string[];
  variants?: number;
  [k: string]: unknown;
}
export interface AsProduct {
  product_id?: string | number;
  handle: string;
  title: string;
  image?: string | null;
  sku?: string;
  collection?: string;
  orders30?: number;
  atc?: number;
  rate?: number;
  picked?: boolean;
}
export interface AsProgress {
  pct?: number;
  stage?: string;
  eta_s?: number | null;
  cost_usd?: number;
  log?: string[];
  cache?: number;
}
export interface AsQa { code: string; name: string; pass: boolean; hard?: boolean; why?: string }
export interface AsCopy { primary?: string; headline?: string; description?: string }
export type ItemStatus = "pending" | "gen" | "qa" | "ready" | "approved" | "rejected" | "redo" | "failed";
export interface AsItem {
  id: string;
  job_id: string;
  idx: number;
  product_handle: string | null;
  ref_url: string | null;
  ref_score: number | null;
  ref_status: "ok" | "weak" | "miss" | "replaced" | null;
  status: ItemStatus;
  image_path: string | null;
  qa_score: number | null;
  qa_json: AsQa[] | null;
  reason: string | null;
  copy_json: AsCopy | null;
  cost_usd: number;
}
export interface AsJob {
  id: string;
  kind: "scale" | "clone";
  source_key: string;
  has_product: number;
  status: JobStatus;
  step: number;
  params_json: AsParams | null;
  analysis_json: AsAnalysis | null;
  products_json: AsProduct[] | null;
  progress_json: AsProgress | null;
  cost_usd: number;
  created_at: string;
  updated_at: string;
  error: string | null;
  items?: AsItem[];
}
export interface AsPreset { id: string; name: string; desc: string; icon: string }
export interface AsCandidate { key: string; thumb: string | null; name: string; roas: number; spend: number; win_score: number; concept: string | null; has_product_guess: boolean }
export interface AsFeedAd {
  id: string; brand: string; start_date: string | null; last_seen: string | null; days_running: number | null; versions: number | null;
  type: string | null; ad_kind: string | null; season: string | null; media_path: string | null; thumb_path: string | null;
  body: string | null; title: string | null; active: number | null; win_signal: number | null;
}
export interface AsFacets { brand: { key: string; n: number }[]; type: { key: string; n: number }[]; kind: { key: string; n: number }[]; season: { key: string; n: number }[]; total: number; last_update: string | null }
export interface AsFeedQuery { brand?: string; type?: string; kind?: string; season?: string; active?: number; win?: number; d0?: string; d1?: string; page?: number; per?: number }

const B = "/api/as";
const j = (body: unknown): RequestInit => ({ body: JSON.stringify(body) });
function qs(o: Record<string, string | number | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export const asMedia = (p: string | null | undefined) => (!p ? "" : /^(https?:)?\/\//.test(p) || p.startsWith("/") ? p : `${B}/media/${p}`);

export const asApi = {
  meta: () => api<{ n_jobs: number; last_feed_update: string | null; presets: AsPreset[] }>(`${B}/meta`),
  candidates: (limit = 300) => api<{ items: AsCandidate[]; total: number }>(`${B}/candidates${qs({ limit })}`),
  createJob: (kind: "scale" | "clone", source_key: string, params?: AsParams, has_product?: boolean) =>
    api<AsJob>(`${B}/jobs`, { method: "POST", ...j({ kind, source_key, params, has_product }) }),
  jobs: (status?: string, kind?: string) => api<{ items: AsJob[] }>(`${B}/jobs${qs({ status, kind })}`),
  job: (id: string) => api<AsJob>(`${B}/jobs/${id}`),
  patchJob: (id: string, body: Partial<Omit<AsJob, "id" | "items">>) => api<AsJob>(`${B}/jobs/${id}`, { method: "PATCH", ...j(body) }),
  queue: (id: string) => api<AsJob>(`${B}/jobs/${id}/queue`, { method: "POST", ...j({}) }),
  cancel: (id: string) => api<AsJob>(`${B}/jobs/${id}/cancel`, { method: "POST", ...j({}) }),
  patchItem: (id: string, body: Partial<Pick<AsItem, "copy_json" | "ref_url" | "ref_status" | "status">>) => api<AsItem>(`${B}/items/${id}`, { method: "PATCH", ...j(body) }),
  decide: (id: string, decision: "approve" | "reject", reason?: string) => api<AsItem>(`${B}/items/${id}/decision`, { method: "POST", ...j({ decision, reason }) }),
  redo: (id: string) => api<AsItem>(`${B}/items/${id}/redo`, { method: "POST", ...j({}) }),
  feed: (q: AsFeedQuery) => api<{ total: number; items: AsFeedAd[] }>(`${B}/feed${qs({ ...q })}`),
  facets: () => api<AsFacets>(`${B}/feed/facets`),
};

/** Chạy 1 bước cần máy: PATCH params_json.action → queue → poll 2s tới khi về draft/review/done/failed. */
export async function runAction(
  job: AsJob,
  action: ScaleAction,
  extra: Partial<AsParams> = {},
  onTick?: (j: AsJob) => void,
  extraJob: Partial<Omit<AsJob, "id" | "items">> = {},
): Promise<AsJob> {
  const params: AsParams = { ...(job.params_json || {}), ...extra, action };
  await asApi.patchJob(job.id, { params_json: params, ...extraJob });
  await asApi.queue(job.id);
  let cur = await asApi.job(job.id);
  const t0 = Date.now();
  while ((cur.status === "queued" || cur.status === "running") && Date.now() - t0 < 45 * 60_000) {
    await new Promise((r) => setTimeout(r, 2000));
    cur = await asApi.job(job.id);
    onTick?.(cur);
  }
  return cur;
}
