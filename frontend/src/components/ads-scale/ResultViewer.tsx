import { useEffect, useRef, useState } from "react";
import { AsIcon } from "./AsIcon";
import { asMedia, type AsItem, type AsJob } from "./api";
import { EditLayersButton } from "../layer-editor/LayerEditor";

/** Ảnh kết quả có thể xem/tải: chỉ item đã có ảnh. */
export const viewable = (job: AsJob) => (job.items || []).filter((i) => !!i.image_path);

const slug = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D")
    .replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 60) || "creative";

/** Tên sản phẩm của item (lấy title trong products_json theo handle). */
export function itemName(job: AsJob, it: AsItem) {
  const p = (job.products_json || []).find((x: any) => x.handle && x.handle === it.product_handle) as any;
  return p?.title || it.product_handle || "Creative";
}

/** Tên file dễ hiểu: <ten-sp>-<job>-<so>.<ext> */
export function fileName(job: AsJob, it: AsItem) {
  const ext = (/\.(png|jpe?g|webp)$/i.exec(it.image_path || "")?.[1] || "png").toLowerCase();
  return `${slug(itemName(job, it))}-${job.id}-${String(it.idx + 1).padStart(2, "0")}.${ext}`;
}

/** Tải 1 ảnh gốc full-res thành file (blob, giữ đúng tên file). */
export async function downloadItem(job: AsJob, it: AsItem) {
  const r = await fetch(asMedia(it.image_path), { credentials: "include" });
  if (!r.ok) throw new Error(`Tải ảnh lỗi ${r.status}`);
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url; a.download = fileName(job, it);
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** Tải lần lượt TỪNG file (không zip). */
export async function downloadMany(job: AsJob, items: AsItem[], onProgress?: (done: number) => void) {
  let done = 0;
  for (const it of items) {
    await downloadItem(job, it);
    onProgress?.(++done);
    if (done < items.length) await new Promise((r) => setTimeout(r, 400));
  }
}

/** Lightbox toàn màn: mũi tên/vuốt chuyển ảnh, Esc đóng, bấm/pinch để phóng to, nút Tải ảnh này. */
export function ResultViewer({ job, items, index, onClose }: { job: AsJob; items: AsItem[]; index: number; onClose(): void }) {
  const [i, setI] = useState(index);
  const [zoom, setZoom] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const start = useRef<{ x: number; y: number; n: number } | null>(null);
  const n = items.length;
  const it = items[Math.min(i, n - 1)];
  const go = (d: number) => { setZoom(false); setErr(""); setI((v) => (v + d + n) % n); };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", k);
    const ov = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = ov; };
  }, [n]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!it) return null;
  const dl = async () => { setBusy(true); setErr(""); try { await downloadItem(job, it); } catch (e: any) { setErr(String(e?.message || e)); } setBusy(false); };
  return (
    <div className="as-lbx" role="dialog" aria-modal="true" aria-label="Xem ảnh kết quả">
      <div className="as-lbx__top">
        <span className="as-lbx__t"><b>{itemName(job, it)}</b><span>{i + 1} / {n}{it.qa_score != null ? ` · QA ${it.qa_score}` : ""}</span></span>
        <span className="as-sp" />
        <button type="button" className="as-btn" onClick={() => setZoom((z) => !z)} aria-pressed={zoom} aria-label="Phóng to"><AsIcon n="zoom" /><span className="as-lbx__lbl">{zoom ? "Vừa màn" : "Phóng to"}</span></button>
        <EditLayersButton src={asMedia(it.image_path)} title={itemName(job, it)} />
        <button type="button" className="as-btn as-btn--pri" disabled={busy} onClick={dl} aria-label="Tải ảnh này"><AsIcon n="download" /><span className="as-lbx__lbl">{busy ? "Đang tải…" : "Tải ảnh này"}</span></button>
        <button type="button" className="as-btn as-lbx__x" aria-label="Đóng" onClick={onClose}><AsIcon n="x" /></button>
      </div>
      {err && <div className="as-err as-lbx__err">{err}</div>}
      <div
        className={`as-lbx__stage${zoom ? " is-zoom" : ""}`}
        onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
        onTouchStart={(e) => { start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, n: e.touches.length }; }}
        onTouchEnd={(e) => {
          const s = start.current; start.current = null;
          if (!s || s.n > 1 || zoom) return;
          const dx = e.changedTouches[0].clientX - s.x, dy = e.changedTouches[0].clientY - s.y;
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
        }}
      >
        <img key={it.id} src={asMedia(it.image_path)} alt={itemName(job, it)} onClick={() => setZoom((z) => !z)} draggable={false} />
      </div>
      {n > 1 && <button type="button" className="as-lbx__nav as-lbx__prev" aria-label="Ảnh trước" onClick={() => go(-1)}><AsIcon n="left" /></button>}
      {n > 1 && <button type="button" className="as-lbx__nav as-lbx__next" aria-label="Ảnh sau" onClick={() => go(1)}><AsIcon n="right" /></button>}
    </div>
  );
}

/** Thứ tự xem ảnh trung gian: 3 ảnh thành phần + tay (Pantone) rồi nền → tách nền → ghép → chữ (collage). */
const PART_ORDER = ["mood1", "mood2", "mood3", "hand", "bg", "cutout", "compose", "text"];
export function sortedParts(it: AsItem) {
  const ps = Array.isArray(it.parts) ? it.parts.filter((p) => p && p.path) : [];
  const rank = (k: string) => { const i = PART_ORDER.indexOf(k); return i < 0 ? 99 : i; };
  return [...ps].sort((a, b) => rank(a.kind) - rank(b.kind));
}

/** Lightbox gọn cho ảnh trung gian của 1 creative: mũi tên/Esc, phóng to, tải ảnh. */
export function PartViewer({ job, it, index, onClose }: { job: AsJob; it: AsItem; index: number; onClose(): void }) {
  const list = sortedParts(it);
  const [i, setI] = useState(index);
  const [zoom, setZoom] = useState(false);
  const [err, setErr] = useState("");
  const n = list.length;
  const go = (d: number) => { setZoom(false); setI((v) => (v + d + n) % n); };
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); else if (e.key === "ArrowRight") go(1); else if (e.key === "ArrowLeft") go(-1); };
    window.addEventListener("keydown", k);
    const ov = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = ov; };
  }, [n]); // eslint-disable-line react-hooks/exhaustive-deps
  const p = list[Math.min(i, n - 1)];
  if (!p) return null;
  const dl = async () => {
    setErr("");
    try {
      const r = await fetch(asMedia(p.path), { credentials: "include" });
      if (!r.ok) throw new Error(`Tải ảnh lỗi ${r.status}`);
      const url = URL.createObjectURL(await r.blob());
      const ext = (/\.(png|jpe?g|webp)$/i.exec(p.path)?.[1] || "png").toLowerCase();
      const a = document.createElement("a");
      a.href = url; a.download = `${slug(itemName(job, it))}-${job.id}-${String(it.idx + 1).padStart(2, "0")}-${p.kind}.${ext}`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e: any) { setErr(String(e?.message || e)); }
  };
  return (
    <div className="as-lbx" role="dialog" aria-modal="true" aria-label="Xem ảnh trung gian">
      <div className="as-lbx__top">
        <span className="as-lbx__t"><b>{itemName(job, it)} · {p.label || p.kind}</b><span>Ảnh trung gian {i + 1} / {n}</span></span>
        <span className="as-sp" />
        <button type="button" className="as-btn" onClick={() => setZoom((z) => !z)} aria-pressed={zoom} aria-label="Phóng to"><AsIcon n="zoom" /><span className="as-lbx__lbl">{zoom ? "Vừa màn" : "Phóng to"}</span></button>
        <button type="button" className="as-btn as-btn--pri" onClick={dl} aria-label="Tải ảnh này"><AsIcon n="download" /><span className="as-lbx__lbl">Tải ảnh này</span></button>
        <button type="button" className="as-btn as-lbx__x" aria-label="Đóng" onClick={onClose}><AsIcon n="x" /></button>
      </div>
      {err && <div className="as-err as-lbx__err">{err}</div>}
      <div className={`as-lbx__stage${zoom ? " is-zoom" : ""}`} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <img key={p.path} src={asMedia(p.path)} alt={p.label || p.kind} onClick={() => setZoom((z) => !z)} draggable={false} />
      </div>
      {n > 1 && <button type="button" className="as-lbx__nav as-lbx__prev" aria-label="Ảnh trước" onClick={() => go(-1)}><AsIcon n="left" /></button>}
      {n > 1 && <button type="button" className="as-lbx__nav as-lbx__next" aria-label="Ảnh sau" onClick={() => go(1)}><AsIcon n="right" /></button>}
    </div>
  );
}
