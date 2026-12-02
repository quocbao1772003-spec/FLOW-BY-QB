import { api } from "../../api/client";

export interface AlElement {
  element: string; where: string; name: string; n_creatives: number; n_tests_enough: number; wins: number; win_rate: number | null;
  spend: number; value: number; roas: number | null; roas_shrunk: number | null; lift_vs_without: number | null;
  ci_low: number | null; ci_high: number | null; conf: string; rank: number | null;
}
export interface AlConceptRank {
  concept_id: string; name: string; n_tests_enough: number; spend: number; roas: number | null; roas_shrunk: number | null;
  ci_low: number | null; ci_high: number | null; conf: string; rank: number | null;
}
export interface AlPair {
  element_a: string; element_b: string; name_a: string; name_b: string; n_tests_enough: number; wins: number;
  spend: number; roas: number | null; roas_shrunk: number | null; conf: string;
}
export interface AlElements { elements: AlElement[]; concepts: AlConceptRank[]; pairs: AlPair[] }

export interface AlAudRow {
  key: string; label: string; extra: unknown;
  spend?: number; impressions?: number; link_ctr?: number | null; atc?: number; purchases?: number; value?: number; roas?: number | null; cpa?: number | null; pct_purchases?: number | null;
  orders?: number; pct_orders?: number; revenue?: number; aov?: number; units_per_order?: number; units?: number; count?: number;
  spend_share_us_states?: number; shop_order_share_us?: number; shop_revenue_per_ad_dollar?: number;
}
export interface AlAudience { sections: Record<string, AlAudRow[]> }

export interface AlStructRank { dim: string; key: string; n_adsets: number; spend: number; roas: number | null; cpa: number | null; purchases: number; win_rate: number | null; conf: string }
export interface AlAdset {
  id: string; name: string; budget_mode: string | null; objective: string | null; optimization_goal: string | null; bid_strategy: string | null;
  budget: number | null; attribution: string | null; audience_type: string | null; age_min: number | null; age_max: number | null; genders: string | null;
  geo: string | null; placements: string | null; n_ads_active_avg: number | null; spend: number; roas: number | null; purchases: number; cpa: number | null; days: number | null; win_rate: number | null; status: string | null;
}
export interface AlReco { section: string; rank: number; title: string; detail: string; evidence: string; conf: string; updated_at: string }
export interface AlStructure { rank: Record<string, AlStructRank[]>; top: AlAdset[]; bottom: AlAdset[]; reco: AlReco[] }

export const alApi2 = {
  elements: () => api<AlElements>("/api/al/elements"),
  audience: () => api<AlAudience>("/api/al/audience"),
  structure: () => api<AlStructure>("/api/al/structure"),
};
