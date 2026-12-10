import { useCallback, useEffect, useRef, useState } from "react";
import { AsIcon } from "./AsIcon";
import { asApi } from "./api";
import { openScale } from "./openScale";
import "./ads-scale.css";
import { IMAGE_ACCEPT, isImageFile } from "../../lib/imageFiles";

/** Hộp thoại "Clone mẫu ngoài": thả ảnh / dán link / Ctrl+V → xem trước → tạo job clone ext. */
export function CloneExtDialog({ onClose }: { onClose(): void }) {
  const [file, setFile] = useState<Blob | null>(null);
  const [url, setUrl] = useState("");
  const [prompt, setPrompt] = useState("");
  const [prev, setPrev] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const inp = useRef<HTMLInputElement>(null);

  const setImg = useCallback((f: Blob) => {
    setErr("");
    setFile(f);
    setUrl("");
    setPrev((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(f); });
  }, []);
  useEffect(() => () => { if (prev) URL.revokeObjectURL(prev); }, [prev]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const it = Array.from(e.clipboardData?.items || []).find((x) => x.type.startsWith("image/"));
      const f = it?.getAsFile();
      if (f) { e.preventDefault(); setImg(f); }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("paste", onPaste); window.removeEventListener("keydown", onKey); };
  }, [setImg, busy, onClose]);

  const onUrl = (v: string) => {
    setUrl(v);
    setErr("");
    if (v.trim()) { setFile(null); setPrev((old) => { if (old) URL.revokeObjectURL(old); return /^https?:\/\//i.test(v.trim()) && /\.(png|jpe?g|webp|gif)(\?|$)/i.test(v.trim()) ? v.trim() : null; }); }
  };

  const go = async () => {
    setBusy(true);
    setErr("");
    try {
      const s = file ? await asApi.sourceFile(file, (file as File).name || "mau.png") : await asApi.sourceUrl(url.trim());
      const j = await asApi.createJob("clone", `ext:${s.path}`, { origin: "external", src_url: s.src_url || undefined, thumb: s.path, src: { name: "Mẫu ngoài", thumb: s.path }, custom_prompt: prompt.trim() || undefined }, true);
      onClose();
      openScale(j.id);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
      setBusy(false);
    }
  };

  const ok = !!file || /^https?:\/\//i.test(url.trim());
  return (
    <div className="as-cx as-root" role="dialog" aria-modal="true" aria-label="Clone mẫu ngoài" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="as-cx__box">
        <div className="as-cx__h"><AsIcon n="upload" size={18} /><h3>Clone mẫu ngoài</h3><button type="button" className="as-ibtn" aria-label="Đóng" disabled={busy} onClick={onClose}><AsIcon n="x" size={16} /></button></div>
        <div className="as-cx__b">
          <div
            className={`as-drop${drag ? " as-on" : ""}`}
            role="button"
            tabIndex={0}
            onClick={() => inp.current?.click()}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inp.current?.click(); } }}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); const f = Array.from(e.dataTransfer.files).find(isImageFile); if (f) setImg(f); else setErr("Chỉ nhận file ảnh"); }}
          >
            {prev ? <img src={prev} alt="Xem trước" onError={() => setPrev(null)} /> : (
              <>
                <AsIcon n="image" size={28} />
                <b>Kéo thả ảnh vào đây</b>
                <small>hoặc bấm để chọn file · Ctrl+V để dán ảnh · tối đa 15MB</small>
              </>
            )}
            <input ref={inp} type="file" accept={IMAGE_ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) setImg(f); e.target.value = ""; }} />
          </div>
          <div className="as-cx__url">
            <input className="as-inp" placeholder="Hoặc dán link ảnh / link trang (lấy og:image)" value={url} onChange={(e) => onUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && ok && !busy) void go(); }} />
          </div>
          <div>
            <div className="as-ff__h" style={{ marginBottom: 8 }}>Yêu cầu riêng (không bắt buộc)</div>
            <textarea className="as-inp as-ta" rows={2} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Ví dụ: vibe mùa đông ấm, giữ bố cục tối giản, chữ to hơn…" />
          </div>
          <div className="as-note"><AsIcon n="shield" size={16} /><span>Mẫu thuộc ngành nào cũng được. Máy chỉ học bố cục và phong cách, rồi dựng lại bằng SP móng Handora.</span></div>
          {err && <div className="as-reason"><AsIcon n="alert" size={14} /><span>{err}</span></div>}
        </div>
        <div className="as-cx__f">
          <button type="button" className="as-btn" disabled={busy} onClick={onClose}>Huỷ</button>
          <button type="button" className="as-btn as-btn--pri" disabled={!ok || busy} onClick={() => void go()}>{busy ? <span className="as-spin" /> : <AsIcon n="sparkle" />}{busy ? "Đang tải…" : "Phân tích mẫu"}</button>
        </div>
      </div>
    </div>
  );
}
