/** Ô chọn model cạnh nút tạo / sửa ảnh (Owner 11/12). Một store dùng chung, nhớ lựa chọn cuối trên máy.
 *  "auto" = dự phòng NB3 → 2.1 → tài khoản khác; model cụ thể = chạy đúng model đó, hết lượt thì báo lỗi. */
import { create } from "zustand";

export type ModelPick = "auto" | "NANO_BANANA_3" | "NANO_BANANA_PRO" | "NANO_BANANA_2_1" | "GPT";

export const MODEL_PICKS: { value: ModelPick; label: string; short: string }[] = [
  { value: "auto", label: "Tự động (NB3 → 2.1 → tài khoản khác)", short: "Tự động" },
  { value: "NANO_BANANA_3", label: "Nano Banana 3", short: "NB 3" },
  { value: "NANO_BANANA_PRO", label: "Nano Banana PRO", short: "NB PRO" },
  { value: "NANO_BANANA_2_1", label: "Nano Banana 2.1", short: "NB 2.1" },
  { value: "GPT", label: "GPT Image (Codex/API)", short: "GPT" },
];

const KEY = "flowboard.kanban.modelPick";
const load = (): ModelPick => {
  try {
    const v = localStorage.getItem(KEY) as ModelPick | null;
    return v && MODEL_PICKS.some((m) => m.value === v) ? v : "auto";
  } catch {
    return "auto";
  }
};

export const useModelPick = create<{ pick: ModelPick; setPick(p: ModelPick): void }>((set) => ({
  pick: load(),
  setPick(p) {
    set({ pick: p });
    try { localStorage.setItem(KEY, p); } catch { /* storage off */ }
  },
}));

/** Value to send to the API: undefined for auto (server keeps its fallback). */
export const modelParam = (p: ModelPick = useModelPick.getState().pick): string | undefined =>
  p === "auto" ? undefined : p;

export function ModelPicker({ compact = false, exclude = [] as ModelPick[], title }: {
  compact?: boolean; exclude?: ModelPick[]; title?: string;
}) {
  const { pick, setPick } = useModelPick();
  const opts = MODEL_PICKS.filter((m) => !exclude.includes(m.value));
  const value = opts.some((m) => m.value === pick) ? pick : "auto";
  return (
    <label className={`kb-model${compact ? " kb-model--compact" : ""}`}
      title={title ?? "Model tạo ảnh — Tự động: hết lượt tự chuyển; chọn model cụ thể: chạy đúng model đó"}>
      <span className="kb-model__lbl">Model</span>
      <select className="kb-input kb-select" value={value} aria-label="Model tạo ảnh" onChange={(e) => setPick(e.target.value as ModelPick)}>
        {opts.map((m) => <option key={m.value} value={m.value}>{compact ? m.short : m.label}</option>)}
      </select>
    </label>
  );
}
