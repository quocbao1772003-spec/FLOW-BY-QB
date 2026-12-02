import { create } from "zustand";

// App-level view switching for the Magnific-style sidebar:
//   canvas   — the node canvas (default)
//   flows    — gallery of boards ("Spaces" page)
//   imagegen — standalone single-image generator
//   music    — Flow Music: compose songs, queue, personal library
//   video    — Flow Video: Veo / Omni run inside the Flow tab (extension)
//   library  — all generated/uploaded media
//   accounts — Google Flow accounts (Chrome profiles) and auto switching
//   templates — shared template library
//   team     — admin: Flowboard user accounts
//   designlib — Thư viện thiết kế nails (tra cứu DNA mẫu móng, element)
//   kanban   — bảng Kanban kiểu Trello, thẻ gắn luồng tạo ảnh
export type AppView = "canvas" | "flows" | "imagegen" | "music" | "video" | "library" | "accounts" | "templates" | "team" | "designlib" | "kanban";

interface ViewState {
  view: AppView;
  setView(v: AppView): void;
}

export const useViewStore = create<ViewState>((set) => ({
  view: typeof window !== "undefined" && window.location.hash.startsWith("#dl")
    ? "designlib"
    : typeof window !== "undefined" && window.location.hash.startsWith("#kanban")
      ? "kanban"
      : "canvas",
  setView: (v) => set({ view: v }),
}));
