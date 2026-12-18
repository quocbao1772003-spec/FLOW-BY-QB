import { useEffect, useRef, useState } from "react";
import { ModelPicker, modelParam } from "./ModelPicker";
import { IconClose, IconUpload } from "../../canvas/icons";
import { mediaUrl, thumbUrl, uploadImageLocal } from "../../api/client";
import { IMAGE_ACCEPT, browserCanPreview, clipboardImages, imageFiles } from "../../lib/imageFiles";
import { toe as api, type ToeJob, type TVariant } from "./designApi";
import { RegionEditor, type DesignChoice } from "./DesignMode";
import "./design.css";

// Tạo ảnh mẫu · chế độ C "Móng chân matching" (Owner 18/12/2026): 1 ảnh nền trắng bộ MÓNG TAY gốc → AI vẽ bộ
// MÓNG CHÂN matching lên ảnh base móng chân cố định (ngón cái = motif 2D đơn giản hoá, 4 ngón nhỏ trơn)
// → 1 bản ChatGPT → chọn 1 → thẻ "Móng chân".

type V = "gpt";  // Owner 18/12 v2: móng chân CHỈ tạo bằng ChatGPT (Nano Banana vẽ sai màu/hoạ tiết)
const CARDS: { v: V; t: string; sub: string }[] = [
  { v: "gpt", t: "ChatGPT", sub: "GPT Image · hàng đợi Codex (gói ChatGPT)" },
];

export function ToeMode({ collection, disabled, onChoice }: {
  collection: { key: string; name: string };
  disabled: boolean;
  onChoice(c: DesignChoice | null): void;
}) {
  const [photo, setPhoto] = useState<{ preview: string; mediaId: string; busy: boolean; err: string } | null>(null);
  const [over, setOver] = useState(false);
  const [note, setNote] = useState("");
  const [baseId, setBaseId] = useState("");
  const [job, setJob] = useState<ToeJob | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [pick, setPick] = useState<V | null>(null);
  const [editing, setEditing] = useState<V | null>(null);
  const [raw, setRaw] = useState<Record<string, boolean>>({});
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.base().then((r) => setBaseId(r.media_id)).catch((e) => setErr(`Không tải được base móng chân: ${e?.message || e}`));
  }, []);

  function addFile(files: FileList | File[] | null | undefined) {
    const f = imageFiles(files)[0];
    if (!f) { setErr("File không phải ảnh"); return; }
    setErr(""); setJob(null); setPick(null);
    setPhoto({ preview: browserCanPreview(f) ? URL.createObjectURL(f) : "", mediaId: "", busy: true, err: "" });
    uploadImageLocal(f)
      .then((up) => setPhoto((p) => p && { ...p, mediaId: up.media_id, busy: false, preview: p.preview || mediaUrl(up.media_id) }))
      .catch((e) => setPhoto((p) => p && { ...p, busy: false, err: String(e?.message || e) }));
  }
  const addRef = useRef(addFile);
  addRef.current = addFile;
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const files = clipboardImages(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      addRef.current(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  const running = !!job && Object.values(job.variants).some((v) => v?.status === "running");
  useEffect(() => {
    if (!job || !running) return;
    const t = window.setInterval(() => { api.get(job.id).then(setJob).catch(() => {}); }, 3000);
    return () => window.clearInterval(t);
  }, [job?.id, running]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = pick && job?.variants[pick];
    if (pick && job && v?.media_id) onChoice({ mediaId: v.media_id, variant: pick, jobId: job.id, palette: [], shape: "square", kind: "toe" });
    else onChoice(null);
  }, [pick, job?.variants]); // eslint-disable-line react-hooks/exhaustive-deps

  async function gen(vs: V[]) {
    if (!photo?.mediaId) return;
    setErr(""); setBusy("gen");
    try {
      // ảnh tay đổi / mô tả đổi → job mới; còn lại tạo lại trên job cũ
      let j = job;
      if (!j || j.inputs[0] !== photo.mediaId || (j.note || "") !== note.trim()) {
        j = await api.create(photo.mediaId, collection.key, collection.name, note.trim());
        setPick(null);
      }
      setJob(await api.generate(j.id, vs, modelParam()));
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy("");
  }

  const lock = disabled || !!busy;
  const anyResult = !!job && Object.keys(job.variants).length > 0;

  return (
    <div className="kd">
      <section className="kd-sec">
        <div className="kd-sec__h">
          <b>1 · Ảnh bộ móng tay gốc (nền trắng)</b>
          <small>AI vẽ bộ móng chân matching lên base cố định: ngón cái = motif 2D đơn giản hoá của bộ tay, 4 ngón nhỏ trơn theo màu bộ tay.</small>
        </div>
        <div className="ktoe-top">
          <div className={`kd-slot kd-slot--main kt-photo${over ? " kd-slot--over" : ""}${photo ? "" : " kd-slot--add"}`}
            role="button" tabIndex={0} aria-label="Ảnh bộ móng tay nền trắng"
            onClick={() => !lock && fileRef.current?.click()}
            onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !lock) fileRef.current?.click(); }}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); addFile(e.dataTransfer.files); }}>
            {photo ? <>
              {photo.preview && <img src={photo.preview} alt="Ảnh bộ móng tay" />}
              <span className="kd-slot__tag">Bộ móng tay gốc</span>
              {photo.busy && <span className="kd-slot__busy"><span className="kb-spin" aria-hidden="true" /> Đang tải…</span>}
              {photo.err && <span className="kd-slot__err">Lỗi tải: {photo.err}</span>}
              <div className="kd-slot__acts">
                <button type="button" aria-label="Bỏ ảnh" disabled={lock} onClick={(e) => { e.stopPropagation(); setPhoto(null); setJob(null); setPick(null); }}><IconClose size={12} /></button>
              </div>
            </> : <>
              <IconUpload size={20} />
              <b>Kéo thả ảnh bộ móng tay</b>
              <small>nền trắng · hoặc bấm chọn · Ctrl+V dán ảnh</small>
            </>}
          </div>
          <div className="kd-slot ktoe-base" aria-label="Base móng chân cố định">
            {baseId ? <img src={thumbUrl(baseId, 600)} alt="Base móng chân" /> : <span className="kb-spin" aria-hidden="true" />}
            <span className="kd-slot__tag">Base móng chân cố định</span>
          </div>
        </div>
        <label className="kb-field"><span className="kb-field__l">Mô tả thêm <small>(tuỳ chọn)</small></span>
          <textarea className="kb-input" rows={2} value={note} maxLength={400}
            placeholder="Để trống vẫn chạy. Vd: ngón cái vẽ tuần lộc, 4 ngón nhỏ xanh/đỏ xen kẽ"
            onChange={(e) => setNote(e.target.value)} disabled={lock} /></label>
        <input ref={fileRef} type="file" accept={IMAGE_ACCEPT} hidden onChange={(e) => { addFile(e.target.files); e.target.value = ""; }} />
        <div className="kd-row">
          <button type="button" className="page__cta kd-btn" onClick={() => void gen(["gpt"])}
            disabled={lock || !photo?.mediaId || photo.busy || running}>
            {busy === "gen" ? <><span className="kb-spin" aria-hidden="true" />Đang gửi…</> : anyResult ? "Tạo lại bản ChatGPT" : "Tạo bản ChatGPT"}
          </button>
          <ModelPicker />
          <span className="kb-new__hint">{!photo ? "Thả ảnh bộ móng tay" : "Sẵn sàng"} · vẽ lên base móng chân, giữ nguyên bố cục 2 hàng (1 móng cái + 4 móng nhỏ), AI chép đúng màu + hoạ tiết móng cái tay, tự chấm (kể cả ΔE màu) tối đa 2 lần tạo lại.</span>
        </div>
      </section>

      {job && anyResult && (
        <section className="kd-sec">
          <div className="kd-sec__h"><b>2 · Kết quả ChatGPT — chọn ảnh làm ảnh nền trắng móng chân</b></div>
          <div className="kd-res kt-res">
            {CARDS.map((c) => {
              const v: TVariant = job.variants[c.v] || {};
              const run = v.status === "running";
              const img = raw[c.v] && v.raw_media_id ? v.raw_media_id : v.media_id;
              return (
                <div key={c.v} className={`kd-card${pick === c.v ? " kd-card--on" : ""}`}>
                  <div className="kd-card__h"><b>{c.t}</b>
                    <small>{v.model || c.sub}{v.qa && !v.qa.skipped && !run ? ` · AI chấm ${v.qa.score ?? "?"}/10` : ""}</small></div>
                  <button type="button" className="kd-card__img" disabled={!v.media_id || run}
                    onClick={() => v.media_id && setPick(c.v)} aria-pressed={pick === c.v}>
                    {img ? <img src={thumbUrl(img, 900)} alt={c.t} /> : <span className="kd-card__ph">{run ? "" : v.status === "failed" ? "Lỗi" : "Chưa có ảnh"}</span>}
                    {run && <span className="kd-card__run"><span className="kb-spin" aria-hidden="true" />{v.step || "Đang chạy…"}</span>}
                    {pick === c.v && <span className="kd-card__chk">Đã chọn</span>}
                    {raw[c.v] && v.raw_media_id && <span className="kd-card__ba">Ảnh thô AI</span>}
                  </button>
                  {!run && v.step && v.status === "done" && <small className="kt-orig">{v.step}</small>}
                  {v.error && <span className="kb-new__err">{v.error}</span>}
                  {v.qa?.issues && v.qa.issues.length > 0 && !run && <small className="kt-orig">AI chấm: {v.qa.issues.slice(0, 2).join(" · ")}</small>}
                  {v.history && v.history.length > 1 && (
                    <div className="kd-hist" aria-label="Các bản trước">
                      {v.history.map((h, i) => (
                        <button key={i} type="button" title={`${h.note} · ${h.model}`} className={h.media_id === v.media_id ? "on" : ""}
                          disabled={run || lock} onClick={() => api.pick(job.id, c.v, i).then(setJob).catch((e) => setErr(String(e?.message || e)))}>
                          <img src={thumbUrl(h.media_id, 120)} alt="" />
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="kd-card__acts">
                    <button type="button" className="accounts-btn" disabled={run || lock} onClick={() => void gen([c.v])}>Tạo lại</button>
                    <button type="button" className="accounts-btn" disabled={run || lock || !v.media_id} onClick={() => setEditing(c.v)}>Sửa vùng</button>
                    {v.raw_media_id && <button type="button" className="accounts-btn" onClick={() => setRaw((x) => ({ ...x, [c.v]: !x[c.v] }))}>
                      {raw[c.v] ? "Xem bản chuẩn" : "Xem ảnh thô"}</button>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {err && <div className="kb-new__err kb-new__err--box" role="alert">{err}</div>}

      {editing && job && job.variants[editing]?.media_id && (
        <RegionEditor mediaId={job.variants[editing]!.media_id!} title={CARDS.find((c) => c.v === editing)!.t}
          onClose={() => setEditing(null)}
          onSubmit={async (box, req) => { setJob(await api.edit(job.id, editing, box, req, modelParam())); setEditing(null); }} />
      )}
    </div>
  );
}
