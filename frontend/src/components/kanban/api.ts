// Kanban REST client (agent/flowboard/routes/kanban.py).

export interface KbLabel { text: string; color: string }
export interface KbCheck { text: string; done: boolean; by?: number; can_delete?: boolean }
export interface KbGen {
  status: "running" | "done" | "failed" | "idle" | "missing";
  node_id: number;
  node_short_id?: string;
  flow_board_id?: number;
  request_id: number | null;
  request_status: string | null;
  type?: string;
  variants?: number;
  media_id: string | null;
  media_ids?: string[];
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
}
export interface KbPhoto {
  id: number;
  card_id: number;
  pos: number;
  label: string;
  media_id: string | null;
  node_id: number | null;
  status: "pending" | "approved" | "rejected" | "regenerating" | "failed";
  is_reference: boolean;
  is_white?: boolean; // ảnh nền trắng (cover thẻ, đứng đầu danh sách)
  request_id: number | null;
  reject: { reason?: string; chips?: string[]; by?: string; at?: string; analysis?: string; prompt?: string; error?: string;
    fix?: { status: "running" | "done" | "failed"; step?: string; at?: string } };
  history: { media_id: string; at: string; note: string; model?: string; kind?: "fresh" | "edit" }[];
  updated_at: string | null;
  can_delete?: boolean;
  /** Owner 11/12: model đã vẽ ảnh đang hiện; model_nb3 false = model khác NB3 (cần tạo lại). */
  model?: string | null;
  model_nb3?: boolean | null;
  edits_used?: number;
  can_edit?: boolean;
  needs_nb3?: boolean;
}
export interface KbComment { id: number; author: string; is_agent: boolean; text: string; created_at: string | null; can_delete?: boolean }
export interface KbActivity { at: string; by: string; what: string }
export interface KbCounts { total: number; approved: number; pending: number; rejected: number; regenerating: number; failed: number; waiting?: number }
export interface KbCard {
  id: number;
  board_id: number;
  list_id: number;
  pos: number;
  code: string | null;
  title: string;
  description: string;
  labels: KbLabel[];
  assignees: string[];
  due: string | null;
  checklist: KbCheck[];
  node_id: number | null;
  cover_media_id: string | null;
  gen: KbGen | null;
  photo_counts: KbCounts;
  quota_retry_at?: number | null; // epoch s: all Flow accounts out of quota until then
  comment_count: number;
  created_by: string;
  created_at: string | null;
  updated_at: string | null;
  photos?: KbPhoto[];
  comments?: KbComment[];
  photoset?: KbPhotoset | null;
  can_delete?: boolean;
  activity?: KbActivity[];
}
export interface KbPhotoset {
  status: "queued" | "running" | "toe_running" | "done" | "partial" | "failed" | "waiting_quota";
  retry_at?: number | null;
  step: string | null;
  name: string | null;
  shape: string | null;
  collection_key: string | null;
  collection_name: string | null;
  folder: string | null;
  files: string[] | null;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  thumb?: KbThumb | null;
  ai_guessed?: string[] | null;
  kind?: string;
}
export interface KbSuggest {
  name: string; collection_key: string; collection_name: string; collection_new: boolean;
  prefix: string; code: string; shape: string; why: string;
}
export interface KbThumb {
  status: "pending" | "retry" | "running" | "done" | "failed" | "canva_down";
  step: string | null;
  error: string | null;
  qa?: { verdict?: string; blown?: number; median?: number } | null;
}
export interface KbCollection { key: string; name: string; prefix: string; max: number; count: number; next_code: string }
export interface KbList { id: number; name: string; pos: number; auto_status: string | null }
export interface KbBoard { id: number; name: string; owner_user_id: number | null; flow_board_id: number | null; owner_name?: string; can_edit?: boolean; can_delete?: boolean; lists: KbList[]; cards: KbCard[] }
export interface KbBoardSummary { id: number; name: string; owner_user_id: number | null; owner_name?: string; can_edit?: boolean; can_delete?: boolean; card_count: number }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/kanban${path}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (typeof j.detail === "string") msg = j.detail;
    } catch {
      /* keep */
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const kb = {
  boards: (all = false) => call<KbBoardSummary[]>("GET", `/boards${all ? "?all=true" : ""}`),
  board: (id: number) => call<KbBoard>("GET", `/boards/${id}`),
  createBoard: (name: string) => call<KbBoard>("POST", "/boards", { name }),
  renameBoard: (id: number, name: string) => call<KbBoard>("PATCH", `/boards/${id}`, { name }),
  deleteBoard: (id: number) => call<{ ok: boolean }>("DELETE", `/boards/${id}`),
  createList: (board_id: number, name: string) => call<KbList>("POST", "/lists", { board_id, name }),
  updateList: (id: number, patch: Partial<{ name: string; pos: number; auto_status: string }>) =>
    call<KbList>("PATCH", `/lists/${id}`, patch),
  deleteList: (id: number) => call<{ ok: boolean }>("DELETE", `/lists/${id}`),
  createCard: (board_id: number, list: number, title: string) =>
    call<KbCard>("POST", "/cards", { board_id, list, title }),
  card: (id: number) => call<KbCard>("GET", `/cards/${id}`),
  updateCard: (id: number, patch: Record<string, unknown>) => call<KbCard>("PATCH", `/cards/${id}`, patch),
  moveCard: (id: number, list: number, index: number) => call<KbCard>("POST", `/cards/${id}/move`, { list, index }),
  deleteCard: (id: number) => call<{ ok: boolean }>("DELETE", `/cards/${id}`),
  deleteComment: (id: number) => call<{ ok: boolean }>("DELETE", `/comments/${id}`),
  comment: (id: number, text: string) => call<KbComment>("POST", `/cards/${id}/comments`, { text }),
  addPhoto: (id: number, label: string, media_id: string) => call<KbPhoto>("POST", `/cards/${id}/photos`, { label, media_id }),
  approve: (photoId: number) => call<KbPhoto>("POST", `/photos/${photoId}/approve`),
  reject: (photoId: number, reason: string, chips: string[], model?: string) =>
    call<KbPhoto>("POST", `/photos/${photoId}/reject`, { reason, chips, regenerate: true, model }),
  regenerate: (photoId: number, model?: string) => call<KbPhoto>("POST", `/photos/${photoId}/regenerate`, { model }),
  nailPicker: (cardRef: string | number) =>
    call<{ media_id: string; cells: { row: number; col: number; x: number; y: number; w: number; h: number }[] }>(
      "GET", `/cards/${encodeURIComponent(String(cardRef))}/nail-picker`),
  fixNail: (photoId: number, body: { x: number; y: number; w: number; h: number; row: number; col: number; note?: string; model?: string }) =>
    call<KbPhoto>("POST", `/photos/${photoId}/fix-nail`, body),
  updatePhoto: (photoId: number, patch: Record<string, unknown>) => call<KbPhoto>("PATCH", `/photos/${photoId}`, patch),
  deletePhoto: (photoId: number) => call<{ ok: boolean }>("DELETE", `/photos/${photoId}`),
  collections: () => call<{ collections: KbCollection[]; shapes: string[] }>("GET", "/collections"),
  nextCode: (prefix: string, collection: string) =>
    call<{ code: string }>("GET", `/next-code?prefix=${encodeURIComponent(prefix)}&collection=${encodeURIComponent(collection)}`),
  codeCheck: (code: string) =>
    call<{ code: string; used: boolean; where: string[]; shopify: boolean | null }>("GET", `/code-check?code=${encodeURIComponent(code)}`),
  suggest: (media_id: string) => call<KbSuggest>("POST", "/suggest", { media_id }),
  createPhotoset: (body: { board_id: number; name: string; code: string; collection_key: string; collection_name: string; shape: string; white_media_id: string; ai_guessed?: string[];
    palette?: { hex: string; name: string }[]; design_job?: string; design_variant?: string; kind?: "toe" }) =>
    call<KbCard>("POST", "/cards/photoset", body),
  toePhotos: (id: number, refs?: string[]) => call<{ ok: boolean; refs: string[] }>("POST", `/photoset/${id}/toe-photos`, refs ? { refs } : {}),
  retryPhotoset: (id: number) => call<{ ok: boolean; retry: number }>("POST", `/cards/${id}/photoset/retry`),
  retryThumb: (id: number) => call<KbThumb>("POST", `/cards/${id}/thumb/retry`),
  photosetZipUrl: (id: number) => `/api/kanban/cards/${id}/photoset.zip`,
};

export const AUTO_LABEL: Record<string, string> = {
  running: "Đang chạy",
  done: "Tạo xong",
  failed: "Lỗi",
  complete: "Đủ ảnh đạt",
};

export const REJECT_CHIPS = [
  "Sai design móng",
  "Ngược ngón cái",
  "Móng tràn khay",
  "Da / tay giả",
  "Màu lệch",
  "Dấu ✦ / chữ lạ",
  "Bóng đổ",
];

// Label colours: same accents the app already uses (success/warn/error/accent).
export const LABEL_COLORS = ["#f66950", "#60dbb0", "#9c82e5", "#edbd44", "#2f6fe0", "#f2558f"];

export function labelColor(l: KbLabel): string {
  if (l.color) return l.color;
  let h = 0;
  for (const ch of l.text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return LABEL_COLORS[h % LABEL_COLORS.length];
}

export function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean);
  if (!w.length) return "?";
  if (w.length === 1) return w[0].slice(0, 2).toUpperCase();
  return (w[0][0] + w[w.length - 1][0]).toUpperCase();
}

const AV_COLORS = ["#2f6fe0", "#9c82e5", "#1f9e7a", "#c2410c", "#be185d", "#4a4a4a"];
export function avatarColor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 17 + ch.charCodeAt(0)) >>> 0;
  return AV_COLORS[h % AV_COLORS.length];
}

export function fmtDue(due: string | null): { text: string; cls: string } {
  if (!due) return { text: "", cls: "" };
  const d = new Date(due + (due.length === 10 ? "T23:59:59" : ""));
  if (isNaN(d.getTime())) return { text: due, cls: "" };
  const text = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
  const ms = d.getTime() - Date.now();
  return { text, cls: ms < 0 ? "kb-due--late" : ms < 86_400_000 ? "kb-due--soon" : "" };
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const sameDay = new Date().toDateString() === d.toDateString();
  return sameDay ? hm : `${hm} ${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}
