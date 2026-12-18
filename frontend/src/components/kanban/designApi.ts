// "Tạo ảnh mẫu" (mode 2 of the Thẻ mới popup, Owner 10/12/2026) — /api/kanban/design.

export type Technique =
  | "solid" | "french" | "ombre" | "cateye" | "chrome" | "glitter" | "shimmer" | "pattern" | "dots" | "lines"
  | "hand-painted" | "3d" | "matte";
export const TECHNIQUES: { v: Technique; t: string }[] = [
  { v: "solid", t: "Sơn trơn" }, { v: "french", t: "French" }, { v: "ombre", t: "Ombre" },
  { v: "cateye", t: "Mắt mèo" }, { v: "chrome", t: "Tráng gương" }, { v: "glitter", t: "Nhũ kim tuyến" },
  { v: "shimmer", t: "Nhũ mịn" }, { v: "matte", t: "Sơn lì" }, { v: "pattern", t: "Hoạ tiết" },
  { v: "dots", t: "Chấm bi" }, { v: "lines", t: "Kẻ line" }, { v: "hand-painted", t: "Vẽ tay" }, { v: "3d", t: "Charm 3D" },
];
export const LENGTHS = [
  { v: "short", t: "Short" }, { v: "medium", t: "Medium" }, { v: "long", t: "Long" }, { v: "xl", t: "Extra long" },
];

export interface DNail { technique: Technique; colors: string[]; source: number; desc: string }
export interface DForm {
  shape: string; length: string; style_vi: string; summary_vi: string;
  palette: { hex: string; name: string }[];
  sources: { photo: number; take_vi: string }[];
  top: DNail[]; bottom: DNail[];
}
export type VariantKey = "nb3" | "gpt" | "clawzy" | "real";
export interface DVariant {
  status?: "running" | "done" | "failed"; step?: string; error?: string; media_id?: string; model?: string;
  history?: { media_id: string; model: string; note: string; at: string }[];
  last_edit?: { before: string; after: string; box: Box; request: string };
  flat_media_id?: string;
  qa?: { pass?: boolean; score?: number; palette_ok?: boolean; dots_ok?: boolean; layout_ok?: boolean; real_ok?: boolean; issues?: string[]; skipped?: string };
}
export interface Box { x: number; y: number; w: number; h: number }
export interface DJob {
  id: string; inputs: string[]; collection: { key: string; name: string };
  form: DForm | null; analysis: { status: string; step: string };
  variants: Partial<Record<VariantKey, DVariant>>;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/kanban/design${path}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (typeof j.detail === "string") msg = j.detail;
    } catch { /* keep */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const design = {
  create: (media_ids: string[], collection_key: string, collection_name: string) =>
    call<DJob>("POST", "/jobs", { media_ids, collection_key, collection_name }),
  get: (id: string) => call<DJob>("GET", `/jobs/${id}`),
  reanalyze: (id: string) => call<DJob>("POST", `/jobs/${id}/analyze`),
  saveForm: (id: string, form: DForm) => call<DJob>("PUT", `/jobs/${id}/form`, { form }),
  generate: (id: string, variants: VariantKey[], form?: DForm, model?: string) =>
    call<DJob>("POST", `/jobs/${id}/generate`, { variants, form, model }),
  edit: (id: string, v: VariantKey, box: Box, request: string, model?: string) =>
    call<DJob>("POST", `/jobs/${id}/variants/${v}/edit`, { box, request, model }),
  pick: (id: string, v: VariantKey, index: number) => call<DJob>("POST", `/jobs/${id}/variants/${v}/pick`, { index }),
};

// ── chế độ B "Redesign theo chủ đề" (Owner 11/12/2026) — /api/kanban/design/theme ──
export interface NailTemplate { key: string; shape: string; length: string; label: string; media_id: string }
export interface TNail {
  hero?: boolean;
  finger: string; technique: Technique; orig: string; orig_vi: string; new: string; new_vi: string; colors: string[];
  base_vi?: string; elements?: TElement[];
}
/** Owner 11/12: per-nail element table — recolor (giữ, đổi màu) | swap (đổi element cùng chỗ/cỡ/số lượng). */
export interface TElement { old: string; old_vi: string; count: number; place: string; action: "recolor" | "swap"; new: string; new_vi: string }
export interface TMap { old: string; old_vi: string; role: string; new: string; new_vi: string; why_vi: string }
export interface TForm {
  palette: { hex: string; name: string }[]; theme_vi: string; summary_vi: string; nails: TNail[];
  element_map?: TMap[]; story_old_vi?: string; story_new_vi?: string; bottom_order?: number[];
  option_name_vi?: string; mood_vi?: string; main_element_vi?: string;
}
export type TVariant = DVariant & { raw_media_id?: string; fit?: { iou_min?: number }; qa?: DVariant["qa"] & { layout_ok?: boolean; theme_ok?: boolean; clean_ok?: boolean; count_ok?: boolean; bottom_ok?: boolean } };
export interface TJob {
  id: string; mode: "theme"; inputs: string[]; theme: string; template: string; collection: { key: string; name: string };
  form: TForm | null; analysis: { status: string; step: string };
  /** Owner 11/12: >= 3 palette + design directions; picking one copies it into ``form``. */
  options?: TForm[];
  variants: Partial<Record<"gpt" | "nb3", TVariant>>;
}

// ── chế độ C "Móng chân matching" (Owner 18/12/2026) — /api/kanban/design/toe ──
export interface ToeJob {
  id: string; mode: "toe"; inputs: string[]; note?: string; base_media_id?: string;
  collection: { key: string; name: string }; analysis: { status: string; step: string };
  variants: Partial<Record<"gpt" | "nb3", TVariant>>;
}
export const toe = {
  base: () => call<{ media_id: string }>("GET", "/toe/base"),
  create: (media_id: string, collection_key: string, collection_name: string, note?: string) =>
    call<ToeJob>("POST", "/toe/jobs", { media_id, collection_key, collection_name, note: note || "" }),
  get: (id: string) => call<ToeJob>("GET", `/jobs/${id}`),
  generate: (id: string, variants: ("gpt" | "nb3")[], model?: string) =>
    call<ToeJob>("POST", `/toe/jobs/${id}/generate`, { variants, model }),
  edit: (id: string, v: "gpt" | "nb3", box: Box, request: string, model?: string) =>
    call<ToeJob>("POST", `/jobs/${id}/variants/${v}/edit`, { box, request, model }),
  pick: (id: string, v: "gpt" | "nb3", index: number) => call<ToeJob>("POST", `/jobs/${id}/variants/${v}/pick`, { index }),
};

export const theme = {
  templates: () => call<{ templates: NailTemplate[] }>("GET", "/templates"),
  create: (media_id: string, themeText: string, template: string, collection_key: string, collection_name: string) =>
    call<TJob>("POST", "/theme/jobs", { media_id, theme: themeText, template, collection_key, collection_name }),
  reanalyze: (id: string, themeText?: string, template?: string) =>
    call<TJob>("POST", `/theme/jobs/${id}/analyze`, { theme: themeText, template }),
  get: (id: string) => call<TJob>("GET", `/jobs/${id}`),
  generate: (id: string, variants: ("gpt" | "nb3")[], form?: TForm, template?: string, model?: string) =>
    call<TJob>("POST", `/theme/jobs/${id}/generate`, { variants, form, template, model }),
  edit: (id: string, v: "gpt" | "nb3", box: Box, request: string, model?: string) =>
    call<TJob>("POST", `/jobs/${id}/variants/${v}/edit`, { box, request, model }),
  pick: (id: string, v: "gpt" | "nb3", index: number) => call<TJob>("POST", `/jobs/${id}/variants/${v}/pick`, { index }),
};
