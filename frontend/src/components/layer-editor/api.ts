export type LayerAspect = "4:5" | "1:1" | "3:4" | "9:16";

export interface LayerJob {
  id: string;
  kind: "svg" | "layers";
  status: "queued" | "running" | "done" | "failed";
  step: string;
  aspect: LayerAspect;
  title?: string;
  error?: string;
  assets?: { name: string; mime: string; note: string }[];
  texts?: string[];
  credits_before?: number | null;
  credits_after?: number | null;
  credits_used?: number | null;
  created_at?: number;
  finished_at?: number;
  exports?: string[];
}

async function j<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
  if (!r.ok) {
    let msg = `${r.status}`;
    try { const b = await r.json(); msg = b?.detail ? (typeof b.detail === "string" ? b.detail : JSON.stringify(b.detail)) : msg; } catch { /* keep */ }
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}

export const fileUrl = (jobId: string, name: string) => `/api/layer-jobs/${jobId}/files/${encodeURIComponent(name)}`;

export const leApi = {
  create: (b: { kind?: "svg" | "layers"; aspect: LayerAspect; image_b64?: string; media_id?: string; board_id?: number; title?: string; prompt?: string }) =>
    j<LayerJob>("/api/layer-jobs", { method: "POST", body: JSON.stringify({ kind: "svg", ...b }) }),
  get: (id: string) => j<LayerJob>(`/api/layer-jobs/${id}`),
  list: (limit = 20) => j<{ items: LayerJob[] }>(`/api/layer-jobs?limit=${limit}`),
  svg: async (id: string) => {
    const r = await fetch(fileUrl(id, "design.svg"), { credentials: "include" });
    if (!r.ok) throw new Error(`Tải SVG lỗi ${r.status}`);
    return r.text();
  },
  saveExport: (id: string, png_b64: string, name: string, design_svg?: string) =>
    j<{ name: string; url: string }>(`/api/layer-jobs/${id}/export`, { method: "POST", body: JSON.stringify({ png_b64, name, design_svg }) }),
};

/** Fetch any same-origin / CORS image URL and return base64 (no data: prefix). */
export async function urlToBase64(url: string): Promise<string> {
  const r = await fetch(url, { credentials: "include" });
  if (!r.ok) throw new Error(`Tải ảnh nguồn lỗi ${r.status}`);
  const b = await r.blob();
  return blobToDataUrl(b).then((d) => d.split(",", 2)[1]);
}

export function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(b);
  });
}
