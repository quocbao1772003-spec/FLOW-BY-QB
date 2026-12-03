import type { AfAd } from "./afApi";

export const fd = (s: string | null | undefined) => {
  if (!s) return "—";
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
};
export const KIND_LB: Record<string, [string, string]> = { image: ["image", "Ảnh"], video: ["film", "Video"], carousel: ["layers", "Carousel"], dpa: ["grid", "DPA"] };
export const TYPE_LB: Record<string, string> = { sale: "Sale", product: "Sản phẩm", sp: "Sản phẩm", review: "Review", ugc: "UGC", other: "Khác" };
export const SEASON_LB: Record<string, string> = { christmas: "Christmas", bfcm: "BFCM", evergreen: "Quanh năm", fall: "Mùa thu", halloween: "Halloween", valentine: "Valentine", summer: "Hè" };
export const sl = (s: string) => SEASON_LB[s.toLowerCase()] || s;
export const tier = (score: number | null | undefined) => (score == null ? "lo" : score >= 70 ? "hi" : score >= 45 ? "mid" : "lo");
export const tierLabel = (a: Pick<AfAd, "score" | "score_parts">) =>
  a.score == null ? "Chưa có điểm" : (a.score_parts?.label || (a.score >= 70 ? "Rất hiệu quả" : a.score >= 45 ? "Khá" : "Chưa rõ"));
export const isVideoPath = (p: string | null | undefined) => !!p && /\.(mp4|webm|mov)(\?|$)/i.test(p);
export const cloneSrc = (a: AfAd) => ({
  name: a.title || a.body?.slice(0, 60) || `${a.brand} · ${a.id}`,
  thumb: a.thumb_path || a.media_path,
  brand: a.brand,
  tpl: a.ad_kind || undefined,
});
