import { create } from "zustand";
import { getOpenAiImageStatus, type OpenAiImageStatus } from "../api/client";
import { OPENAI_FALLBACK_MODELS, type OpenAiModelRow } from "./settings";

/** The signed-in user's OpenAI key state + the image models their account
 *  can use (from GET /v1/models on the last "Kiểm tra"). Model pickers read
 *  it; Settings › OpenAI API refreshes it. */
interface OpenAiKeyState {
  status: OpenAiImageStatus | null;
  loaded: boolean;
  refresh(): Promise<void>;
  set(status: OpenAiImageStatus): void;
}

export const useOpenAiKeyStore = create<OpenAiKeyState>((set) => ({
  status: null,
  loaded: false,
  async refresh() {
    try {
      const st = await getOpenAiImageStatus();
      set({ status: st, loaded: true });
    } catch {
      set({ loaded: true });
    }
  },
  set(status) {
    set({ status, loaded: true });
  },
}));

let started = false;
function ensureLoaded() {
  if (!started) {
    started = true;
    void useOpenAiKeyStore.getState().refresh();
  }
}

/** True when the current user has an OpenAI key. Loads once. */
export function useHasOpenAiKey(): boolean {
  ensureLoaded();
  return useOpenAiKeyStore((s) => !!s.status?.configured);
}

/** OpenAI image models to list in pickers (account list, else fallback). */
export function useOpenAiModels(): OpenAiModelRow[] {
  ensureLoaded();
  return useOpenAiKeyStore((s) => s.status?.models ?? OPENAI_FALLBACK_MODELS);
}
