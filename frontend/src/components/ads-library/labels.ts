// Nhãn tiếng Việt cho Thư viện Ads (mã lý do do Phòng Meta Ads định nghĩa).
export const LABEL_VI: Record<string, string> = {
  win: "Win",
  win_retarget: "Win retarget",
  win_conditional: "Win có điều kiện",
  loss: "Loss",
  neutral: "Hoà",
  nodata: "Chưa đủ data",
  not_enough: "Chưa đủ data",
  stop: "Ngừng",
  banned: "Cấm test lại",
  testing: "Đang test",
};

/** Nhãn → tông màu (class .al-b-*) */
export const LABEL_TONE: Record<string, string> = {
  win: "good", win_retarget: "good", win_conditional: "warn", loss: "bad", stop: "bad", banned: "bad",
  neutral: "mute", nodata: "mute", not_enough: "mute", testing: "warn",
};

export const REASON_VI: Record<string, string> = {
  LECH_MUA: "Lệch mùa",
  SP_YEU: "SP/giá yếu",
  TRANG_DICH: "Trang đích sai",
  CAU_TRUC_CAMP: "Ad set quá đông",
  MOI_CREATIVE: "Creative mỏi",
  UU_DAI_SAI: "Ưu đãi lệch",
  ANH_KHONG_HUT: "Ảnh không hút",
  CPM_CAO: "CPM cao",
  KHAC: "Biên mỏng",
  W_CHUYEN_DOI: "Chuyển đổi cao",
  W_DUNG_MUA: "Đúng mùa",
  W_TRANG_DICH: "Collection đúng mùa",
  W_TEP_AM: "Nhờ khách cũ",
  W_ANH_HUT: "Ảnh hút",
  W_CPM_RE: "CPM rẻ",
};
export const reason = (c: string) => REASON_VI[c] || c;

export const SEASON_VI: Record<string, string> = {
  christmas: "Giáng sinh", fall: "Thu", halloween: "Halloween", summer: "Hè", spring: "Xuân", valentine: "Valentine",
  evergreen: "Quanh năm", bfcm_sale: "BF/CM", bfcm: "BF/CM", back_to_school: "Back to school", easter: "Easter", july4: "4/7",
  lny: "Tết âm lịch", mothers_day: "Mother's Day", new_year: "Năm mới", st_patrick: "St Patrick", thanksgiving: "Thanksgiving",
};
export const season = (s: string | null | undefined) => (s ? SEASON_VI[s] || s : "—");

export const KIND_VI: Record<string, string> = { image: "Ảnh tĩnh", video: "Video", carousel: "Carousel", dpa: "Catalog (DPA)" };
export const BM_VI: Record<string, string> = { ABO: "ABO", CBO: "CBO", ASC: "ASC (Advantage+)" };
export const SEG_VI: Record<string, string> = { prospecting: "Khách mới", engaged: "Đã tương tác", existing: "Khách cũ" };
export const COND_VI: Record<string, string> = {
  thoi_diem: "Thời điểm", trang_dich: "Trang đích", cau_truc: "Cấu trúc camp", mua_creative: "Mùa creative",
  dung_mua: "Đúng mùa", lech: "Lệch mùa", khong_mua: "Không theo mùa", collection: "Collection", pdp: "Trang SP", dpa: "Catalog",
};
export const cond = (c: string) => COND_VI[c] || c;

export const money = (v: number | null | undefined) => (v == null ? "—" : "$" + Math.round(v).toLocaleString("en-US"));
export const roasFmt = (v: number | null | undefined) => (v == null ? "—" : v.toFixed(2));
