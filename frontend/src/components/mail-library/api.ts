import { api } from "../../api/client";

export interface MlBrand { slug: string; name: string; domain: string | null; visible_count: number | null; hidden_count: number | null; pulled_at: string | null; n: number }
export interface MlMeta { missing: boolean; note: string | null; total: number; d0: string | null; d1: string | null; tagged: number; shots?: number; brands: MlBrand[] }
export interface MlCard {
  key: string; brand: string; post_slug: string; subject: string | null; preheader: string | null; sent_at: string; sent_date: string;
  dow: number; hour_et: number | null; template: string | null; template_vi: string | null; occasion: string | null;
  offer_type: string | null; offer_value: string | null; has_model: number | null; thumb: string | null; shot: string | null; shot_w: number | null; shot_h: number | null;
}
export interface MlDetail extends MlCard {
  hero: string | null; sections: string[]; palette: string[]; cta_count: number | null; notes_vi: string | null; html: string | null;
  brand_name: string | null; domain: string | null; permalink: string;
}
export interface MlFacetItem { key: string; n: number; name?: string | null }
export interface MlFacets { missing: boolean; total: number; brand: MlFacetItem[]; template: MlFacetItem[]; occasion: MlFacetItem[]; offer_type: MlFacetItem[]; month: MlFacetItem[]; has_model: MlFacetItem[] }
export interface MlDay { date: string; n: number; occasions: { key: string; n: number }[] }
export interface MlCalendar { missing: boolean; days: MlDay[]; weeks: { wk: string; n: number }[]; hours: { h: number; n: number }[]; dows: { d: number; n: number }[] }
export interface MlTemplate { key: string; name: string; n: number; last: string | null; examples: MlCard[] }

export interface MlQuery { brand?: string; template?: string; occasion?: string; offer_type?: string; month?: string; has_model?: string; d0?: string; d1?: string; q?: string; sort?: string }

function qs(o: Record<string, unknown>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export const mlMedia = (p: string | null | undefined) => (p ? `/api/ml/media/${p}` : "");

export const mlApi = {
  meta: () => api<MlMeta>("/api/ml/meta"),
  facets: (q: MlQuery) => api<MlFacets>(`/api/ml/facets${qs({ ...q, sort: undefined })}`),
  mails: (q: MlQuery, page = 1, per = 48) => api<{ missing: boolean; total: number; items: MlCard[] }>(`/api/ml/mails${qs({ ...q, page, per })}`),
  mail: (key: string) => api<MlDetail>(`/api/ml/mails/${key}`),
  calendar: (brand?: string) => api<MlCalendar>(`/api/ml/calendar${qs({ brand })}`),
  templates: (brand?: string) => api<{ missing: boolean; items: MlTemplate[] }>(`/api/ml/templates${qs({ brand })}`),
};

export const DOW_VI = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
const OCC_VI: Record<string, string> = {
  christmas: "Giáng sinh", holiday: "Lễ cuối năm", black_friday: "Black Friday", cyber_monday: "Cyber Monday", thanksgiving: "Tạ ơn", halloween: "Halloween",
  valentine: "Valentine", valentines: "Valentine", new_year: "Năm mới", lny: "Tết Âm lịch", easter: "Phục sinh", mothers_day: "Ngày của Mẹ", july4: "4/7",
  back_to_school: "Tựu trường", summer: "Mùa hè", spring: "Mùa xuân", fall: "Mùa thu", winter: "Mùa đông", launch: "Ra mắt", none: "Không dịp", evergreen: "Thường ngày",
};
const OFFER_VI: Record<string, string> = { percent: "Giảm %", pct: "Giảm %", bogo: "Mua 1 tặng 1", bxgy: "Mua X tặng Y", free_shipping: "Free ship", gift: "Quà tặng", fixed: "Giảm tiền", none: "Không ưu đãi", code: "Mã giảm giá", bundle: "Combo" };
const humanize = (k: string) => k.replace(/[_-]+/g, " ");
export const occLabel = (k: string | null | undefined) => (!k ? "Chưa gắn dịp" : OCC_VI[k] || humanize(k));
export const offerLabel = (k: string | null | undefined) => (!k ? "Chưa gắn ưu đãi" : OFFER_VI[k] || humanize(k));
export const modelLabel = (k: string) => (k === "1" ? "Có người mẫu" : k === "0" ? "Không người mẫu" : "Chưa gắn");

/** Ngày YYYY-MM-DD (giờ ET) + thứ, vd "T5 10/12/2026". */
export function fmtDay(date: string, dow?: number): string {
  const [y, m, d] = date.split("-");
  const w = dow ?? (new Date(Date.parse(date + "T00:00:00Z")).getUTCDay() + 6) % 7;
  return `${DOW_VI[w]} ${d}/${m}/${y}`;
}
export const fmtShort = (date: string) => { const [, m, d] = date.split("-"); return `${d}/${m}`; };

const OCC_COLORS = ["#f2558f", "#60dbb0", "#edbd44", "#8aa0ff", "#f66950", "#b38cff", "#4fc3f7", "#ff9e4a", "#9ccc65", "#e57ad8"];
export function occColor(k: string): string {
  let h = 0;
  for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) >>> 0;
  return OCC_COLORS[h % OCC_COLORS.length];
}
