import { api } from "../../api/client";

export interface DlCard {
  uid: string;
  sku: string;
  brand: string;
  title: string;
  price: number | null;
  img: string | null;
  tier: string | null;
  analysed: boolean;
  popularity: number | null;
  score?: number;
  why?: [string, string][];
  element_id?: string;
  img_large?: string | null;
}

export interface DlTag {
  key: string;
  n: number;
  searches: number | null;
  has_elements?: boolean;
  on?: boolean;
}

export interface DlFacets {
  total: number;
  groups: Record<string, DlTag[]>;
  matched_tags: { grp: string; key: string }[];
}

export interface DlElement {
  id: string;
  code: string;
  uid: string;
  position: string;
  role: string | null;
  category: string;
  subtype: string;
  shape_desc: string | null;
  colors: string[];
  finish: string | null;
  size: string | null;
  placement: string | null;
  quality: string | null;
  img: string | null;
  bbox: number[] | null;
  what: string | null;
  what_key: string | null;
  make: string | null;
  paint_style: string | null;
  color_pairing: string[];
  occasions: string[];
  seasons: string[];
  holidays: string[];
  audience: string[];
  age_band: string[];
  confidence: number | null;
  source?: DlCard | null;
  also_in?: DlCard[];
}

export interface DlAudience {
  audiences: string[];
  age_bands: string[];
  persona_vi: string;
  evidence: { source: string; detail: string }[];
  confidence: "low" | "medium" | "high";
  n_reviews: number;
}

export interface DlProduct {
  uid: string;
  sku: string;
  brand: string;
  handle: string;
  url: string;
  title: string;
  price: number | null;
  compare_at: number | null;
  price_tier: string | null;
  price_rank_pct: number | null;
  img: string | null;
  images: string[];
  analysed: number;
  analysis_mode: string | null;
  confidence: number | null;
  complexity: string | null;
  three_d_level: string | null;
  difficulty: string | null;
  shape: string | null;
  length: string | null;
  palette: Record<string, { hex: string; pct: number; name?: string }> | DlColor[] | null;
  nails: DlNails | unknown[] | null;
  color_harmony: string | null;
  layout: string | null;
  hero_nails: number | null;
  popularity: number | null;
  popularity_pct: number | null;
  best_rank: number | null;
  rank_of?: number;
  units_90d: number | null;
  units_365d: number | null;
  review_count: number | null;
  rating: number | null;
  seo_name: string | null;
  seo_title: string | null;
  meta_desc: string | null;
  name_type: string | null;
  story: string | null;
  inspiration: string | null;
  mood: string | null;
  target_customer: string | null;
  audience: DlAudience | null;
  tags: Record<string, DlTag[]>;
  elements: DlElement[];
  reviews: { items: { id: string; rating: number; date: string; body: string; has_photo: number; verified: number; topics: string[] }[]; dist: Record<string, number> };
  symbols: { element: string; meanings: string; brands: string }[];
}

export interface DlMeta {
  built_at: string;
  products: number;
  analysed: number;
  elements: number;
  u2: number;
  u3: number;
  by_brand: Record<string, number>;
  analysed_by_brand: Record<string, number>;
}

export interface DlQuery {
  q?: string;
  tags?: string[];
  brand?: string[];
  analysed?: boolean;
  sort?: string;
}

function qs(o: Record<string, string | number | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

function base(q: DlQuery) {
  return {
    q: q.q?.trim() || undefined,
    tags: q.tags?.length ? q.tags.join(",") : undefined,
    brand: q.brand?.length ? q.brand.join(",") : undefined,
    analysed: q.analysed === false ? 0 : 1,
  };
}

export const dlImg = (p: string | null | undefined) => (p ? `/api/dl/img/${p}` : "");

export const dlApi = {
  meta: () => api<DlMeta>("/api/dl/meta"),
  facets: (q: DlQuery) => api<DlFacets>(`/api/dl/facets${qs(base(q))}`),
  products: (q: DlQuery, page = 1, per = 40) =>
    api<{ total: number; items: DlCard[] }>(`/api/dl/products${qs({ ...base(q), sort: q.sort, page, per })}`),
  product: (key: string) => api<DlProduct>(`/api/dl/products/${encodeURIComponent(key)}`),
  similar: (uid: string) => api<{ items: DlCard[] }>(`/api/dl/products/${encodeURIComponent(uid)}/similar?limit=24`),
  elements: (o: { tag?: string; what?: string; page?: number; per?: number; brand?: string }) =>
    api<{ total: number; products: number; category: string | null; subtype: string | null; whats: { key: string; n: number }[]; items: DlElement[] }>(
      `/api/dl/elements${qs({ tag: o.tag, what: o.what, page: o.page, per: o.per ?? 60, brand: o.brand })}`,
    ),
  element: (id: string) => api<DlElement>(`/api/dl/elements/${encodeURIComponent(id)}`),
};

/** Bảng màu mới (u8): màu thật trên vùng móng, kèm móng nào + hiệu ứng ánh. */
export type DlColor = { hex: string; pct: number; nails?: string[]; effects?: string[] };
/** Móng tách từ ảnh khay (u8). */
export type DlNail = { position: string; img: string | null; bbox: number[] | null; base: string | null;
  colors: { name: string; effect: string }[] | null; tech: string[]; td: string[] };
export type DlNails = { v: 8; source_kind: string | null; seg_ok: boolean | null; n: number | null; items: DlNail[];
  tech_conf: Record<string, { conf: number; nails: string[] }>; td_conf: Record<string, { conf: number; nails: string[] }> };
