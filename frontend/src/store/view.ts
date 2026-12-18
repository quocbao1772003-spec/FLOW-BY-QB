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
//   adslib   — Thư viện Ads (creative Meta thắng/thua, concept, insight)
//   maillib  — Thư viện mail (mail đối thủ từ Milled: lưới, lịch gửi, khuôn)
export type AppView = "canvas" | "flows" | "imagegen" | "music" | "video" | "library" | "accounts" | "templates" | "team" | "designlib" | "kanban" | "adslib" | "maillib";

interface ViewState {
  view: AppView;
  setView(v: AppView): void;
}

function initialView(): AppView {
  if (typeof window === "undefined") return "canvas";
  const h = window.location.hash;
  if (h.startsWith("#dl")) return "designlib";
  if (h.startsWith("#kanban")) return "kanban";
  if (h.startsWith("#al")) return "adslib";
  if (h.startsWith("#ml")) return "maillib";
  return "canvas";
}

export const useViewStore = create<ViewState>((set) => ({
  view: initialView(),
  setView: (v) => set({ view: v }),
}));
