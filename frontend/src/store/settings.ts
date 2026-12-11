import { create } from "zustand";

/**
 * Per-user model preferences. Survives page reload via localStorage —
 * single-user, single-host app, so no need for server persistence.
 *
 * Image model: Flow ships two checkpoints — "NANO_BANANA_PRO" (premium,
 * higher quality, slower) and "NANO_BANANA_2" (faster, lighter). Users
 * pick once in the dashboard Settings panel; every gen_image / edit_image
 * dispatch reads the cached preference and forwards it to the worker.
 *
 * Video model is currently derived from paygate tier + aspect (resolved
 * server-side via VIDEO_MODEL_KEYS), so it's a *display* on the panel
 * rather than a switchable preference. When/if Flow ships variants per
 * tier (e.g. fast vs quality) we extend this store with `videoModelKey`.
 */
export type FlowImageModelKey =
  | "NANO_BANANA_3"
  | "NANO_BANANA_PRO"
  | "NANO_BANANA_2_1"
  | "NANO_BANANA_2"
  | "NANO_BANANA_2_LITE";

/** Official OpenAI Image API models — key format ``OPENAI:<openai model id>``.
 *  The real list comes from GET /v1/models when the user presses "Kiểm tra"
 *  in Settings › OpenAI API (per user, server-side); `OPENAI_FALLBACK_MODELS`
 *  is only shown before that. Backend: agent/flowboard/services/openai_image.py. */
export type OpenAiImageModelKey = `OPENAI:${string}`;

export type ImageModelKey = FlowImageModelKey | OpenAiImageModelKey;

export const isOpenAiModel = (key: string | undefined | null): key is OpenAiImageModelKey =>
  typeof key === "string" && key.startsWith("OPENAI:") && key.length > 7;

export interface ImageModelOption {
  key: ImageModelKey;
  label: string;
  short: string;
  hint: string;
  provider: "flow" | "openai";
}

/** Image models offered by Google Flow (picker order = Flow's own menu).
 *  `short` is the node-chip label. Backend maps key → Flow model tag. */
export const FLOW_IMAGE_MODEL_OPTIONS: ImageModelOption[] = [
  { key: "NANO_BANANA_3", label: "Nano Banana 3", short: "🍌 3",
    hint: "Model mới nhất của Flow (12/2026) — mặc định", provider: "flow" },
  { key: "NANO_BANANA_PRO", label: "Nano Banana Pro", short: "🍌 Pro",
    hint: "Google đã ngừng cho dùng — tự chuyển sang model kế", provider: "flow" },
  { key: "NANO_BANANA_2_1", label: "Nano Banana 2.1", short: "🍌 2.1",
    hint: "BELUGA — bản 10/2026", provider: "flow" },
  { key: "NANO_BANANA_2", label: "Nano Banana 2", short: "🍌 2",
    hint: "NARWHAL — bản trước của 2.1, nhanh", provider: "flow" },
  { key: "NANO_BANANA_2_LITE", label: "Nano Banana 2 Lite", short: "🍌 2 Lite",
    hint: "HARBOR_SEAL — nhẹ và nhanh nhất", provider: "flow" },
];

/** A model row as served by GET /api/openai-image (`models`). */
export interface OpenAiModelRow {
  key: string;
  model: string;
  label: string;
  hint: string;
}

/** Fallback list (no key / key not tested yet) — same ids the server sends. */
export const OPENAI_FALLBACK_MODELS: OpenAiModelRow[] = [
  { key: "OPENAI:gpt-image-2.6-sunburst", model: "gpt-image-2.6-sunburst",
    label: "GPT Image 2.6 Sunburst", hint: "OpenAI — chất lượng cao nhất, chi tiết (11/2026)" },
  { key: "OPENAI:gpt-image-2.6-flare", model: "gpt-image-2.6-flare",
    label: "GPT Image 2.6 Flare", hint: "OpenAI — nhanh, rẻ hơn, hợp thử nhiều bản" },
  { key: "OPENAI:gpt-image-2.5-sunburst", model: "gpt-image-2.5-sunburst",
    label: "GPT Image 2.5 Sunburst", hint: "OpenAI — bản trước, chất lượng cao" },
  { key: "OPENAI:gpt-image-2.5-flare", model: "gpt-image-2.5-flare",
    label: "GPT Image 2.5 Flare", hint: "OpenAI — bản trước, nhanh" },
];

const shortOpenAi = (label: string) =>
  "◎ " + label.replace(/^GPT Image /, "").replace(/^ChatGPT Image /, "ChatGPT ");

export function openAiOptions(rows: OpenAiModelRow[]): ImageModelOption[] {
  return rows.map((r) => ({
    key: r.key as OpenAiImageModelKey,
    label: r.label,
    short: shortOpenAi(r.label),
    hint: r.hint,
    provider: "openai" as const,
  }));
}

/** Static list (Flow + fallback OpenAI) — for labels / older callers. */
export const IMAGE_MODEL_OPTIONS: ImageModelOption[] = [
  ...FLOW_IMAGE_MODEL_OPTIONS,
  ...openAiOptions(OPENAI_FALLBACK_MODELS),
];

/** Shown under an OpenAI model while the user has no key saved. */
export const OPENAI_NEEDS_KEY_HINT = "Thêm API key trong Cài đặt › OpenAI API";

/** Options for a ChipSelect model picker: Flow models + the OpenAI models
 *  this user's account can use (`openAiRows`, from the server). Without a
 *  key the OpenAI rows are greyed and can't be picked. */
export function imageModelChipOptions(
  hasOpenAiKey: boolean,
  short = false,
  openAiRows: OpenAiModelRow[] = OPENAI_FALLBACK_MODELS,
): { value: ImageModelKey; label: string; menuLabel?: string; hint: string; disabled?: boolean }[] {
  return [...FLOW_IMAGE_MODEL_OPTIONS, ...openAiOptions(openAiRows)].map((m) => {
    const locked = m.provider === "openai" && !hasOpenAiKey;
    return {
      value: m.key,
      label: short ? m.short : m.label,
      ...(short ? { menuLabel: m.label } : {}),
      hint: locked ? OPENAI_NEEDS_KEY_HINT : m.hint,
      ...(locked ? { disabled: true } : {}),
    };
  });
}

export const imageModelLabel = (key: string | undefined | null): string => {
  const hit = IMAGE_MODEL_OPTIONS.find((m) => m.key === key);
  if (hit) return hit.label;
  if (isOpenAiModel(key)) return key.slice(7);
  return key || "";
};

const isImageModelKey = (v: unknown): v is ImageModelKey =>
  FLOW_IMAGE_MODEL_OPTIONS.some((m) => m.key === v) || isOpenAiModel(v as string);
// Veo 3.1 ships in four flavours:
//   - Lite (smaller checkpoint, fastest, lower fidelity)
//   - Fast (default — bigger model, balanced)
//   - Quality (highest fidelity, slowest)
//   - Lite Relaxed (Lite on a low-priority queue, 0 credits — Ultra only)
// Choice applies globally across both portrait and landscape; backend
// resolves the actual model key at dispatch time from [tier][quality][aspect].
// Tier 1 (Pro) users picking `lite_relaxed` fall back to Fast on the
// backend (and the Settings UI locks that radio for them).
export type VideoQuality =
  | "fast"
  | "lite"
  | "quality"
  | "lite_relaxed";

// Video model family. "veo" = the existing Veo 3.1 i2v family controlled
// by videoQuality (lite/fast/quality/...). "omni_flash" = the new
// reference-image r2v model with per-duration credit cost and no
// per-tier quality variants — duration is picked per dispatch in the
// GenerationDialog. The video dispatch path branches on this.
export type VideoModelFamily = "veo" | "omni_flash";

// Omni Flash duration → credit cost (informational, surfaced in the
// dialog so the user sees the cost before submit). Mirrors the backend
// OMNI_FLASH_CREDIT_COST table — pin both via tests.
export const OMNI_FLASH_CREDIT_COST: Record<4 | 6 | 8 | 10, number> = {
  4: 15,
  6: 20,
  8: 25,
  10: 30,
};
export type OmniFlashDuration = 4 | 6 | 8 | 10;
export const OMNI_FLASH_DURATIONS: OmniFlashDuration[] = [4, 6, 8, 10];

interface SettingsState {
  imageModel: ImageModelKey;
  /** Owner 11/12: "Tự động" = worker fallback NB3 -> NB2.1 -> other account. Off = run exactly imageModel. */
  imageModelAuto: boolean;
  setImageModelAuto(on: boolean): void;
  videoQuality: VideoQuality;
  videoModel: VideoModelFamily;
  omniFlashDuration: OmniFlashDuration;
  setImageModel(model: ImageModelKey): void;
  setVideoQuality(q: VideoQuality): void;
  setVideoModel(m: VideoModelFamily): void;
  setOmniFlashDuration(d: OmniFlashDuration): void;
}

const STORAGE_KEY = "flowboard.settings.v1";

interface PersistShape {
  imageModel?: ImageModelKey;
  imageModelAuto?: boolean;
  videoQuality?: VideoQuality;
  videoModel?: VideoModelFamily;
  omniFlashDuration?: OmniFlashDuration;
}

function loadPersisted(): PersistShape {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function persist(state: PersistShape): void {
  try {
    const prev = loadPersisted();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...prev, ...state }));
  } catch {
    // Storage disabled / quota — non-fatal, just lose persistence.
  }
}

const persisted = loadPersisted();

const VALID_VIDEO_QUALITIES: VideoQuality[] = ["fast", "lite", "quality", "lite_relaxed"];

export const useSettingsStore = create<SettingsState>((set, get) => ({
  imageModel: isImageModelKey(persisted.imageModel) && persisted.imageModel !== "NANO_BANANA_PRO"
    ? persisted.imageModel : "NANO_BANANA_3",
  imageModelAuto: persisted.imageModelAuto ?? true,
  setImageModelAuto(on) {
    // auto runs on Flow (NB3 first) -> keep imageModel a Flow model so OpenAI-only paths stay off
    set(on ? { imageModelAuto: true, imageModel: "NANO_BANANA_3" } : { imageModelAuto: false });
    persist(on ? { imageModelAuto: true, imageModel: "NANO_BANANA_3" } : { imageModelAuto: false });
  },
  videoQuality:
    persisted.videoQuality && VALID_VIDEO_QUALITIES.includes(persisted.videoQuality)
      ? persisted.videoQuality
      : "fast",
  videoModel: persisted.videoModel ?? "veo",
  omniFlashDuration: persisted.omniFlashDuration ?? 4,
  setImageModel(model) {
    set({ imageModel: model, imageModelAuto: false });
    persist({
      imageModel: model,
      imageModelAuto: false,
      videoQuality: get().videoQuality,
      videoModel: get().videoModel,
      omniFlashDuration: get().omniFlashDuration,
    });
  },
  setVideoQuality(q) {
    set({ videoQuality: q });
    persist({
      imageModel: get().imageModel,
      videoQuality: q,
      videoModel: get().videoModel,
      omniFlashDuration: get().omniFlashDuration,
    });
  },
  setVideoModel(m) {
    set({ videoModel: m });
    persist({
      imageModel: get().imageModel,
      videoQuality: get().videoQuality,
      videoModel: m,
      omniFlashDuration: get().omniFlashDuration,
    });
  },
  setOmniFlashDuration(d) {
    set({ omniFlashDuration: d });
    persist({
      imageModel: get().imageModel,
      videoQuality: get().videoQuality,
      videoModel: get().videoModel,
      omniFlashDuration: d,
    });
  },
}));

/** Chip value "auto" = Tự động (worker fallback). */
export const AUTO_MODEL = "auto" as const;
export type ImageModelPick = ImageModelKey | typeof AUTO_MODEL;
export const AUTO_CHIP_OPTION = {
  value: AUTO_MODEL as ImageModelPick,
  label: "Tự động",
  menuLabel: "Tự động (NB3 → 2.1 → tài khoản khác)",
  hint: "Hết lượt thì tự chuyển model/tài khoản",
};

/** Request fields for the current pick: auto -> NB3 + fallback; a model -> exactly that model. */
export function imageModelParams(): { image_model: ImageModelKey; _user_model?: boolean; strict_model?: boolean } {
  const st = useSettingsStore.getState();
  return st.imageModelAuto ? { image_model: "NANO_BANANA_3" } : { image_model: st.imageModel, _user_model: true, ...(isOpenAiModel(st.imageModel) ? {} : { strict_model: true }) };
}
