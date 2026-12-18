import { useEffect, useMemo, useRef, useState } from "react";
import { ModelPicker, modelParam } from "./ModelPicker";
import { IconClose, IconUpload } from "../../canvas/icons";
import { mediaUrl, thumbUrl, uploadImageLocal } from "../../api/client";
import { IMAGE_ACCEPT, browserCanPreview, clipboardImages, imageFiles } from "../../lib/imageFiles";
import {
  design, LENGTHS, TECHNIQUES,
  type Box, type DForm, type DJob, type DNail, type DVariant, type VariantKey,
} from "./designApi";
import "./design.css";

// Mode 2 "Tạo ảnh mẫu" (Owner 10/12/2026): ≤5 ảnh móng (ảnh 1 = bố cục chính, 2–5 = cảm hứng) →
// AI điền form (dáng, độ dài, bảng màu hex, kỹ thuật từng ngón, ngón lấy từ ảnh nào) → Gen 3 bản nền
// trắng (Nano Banana 3 / ChatGPT qua Codex / đồ hoạ Clawzy) → Làm thật hơn, Tạo lại, Sửa vùng →
// chọn 1 ảnh → thẻ chạy quy trình bộ ảnh SP như mode 1.

const MAX = 5;
const SHAPES = ["almond", "square", "coffin", "stiletto", "oval", "round"];
const FINGERS = ["Cái", "Trỏ", "Giữa", "Áp út", "Út"];
const CARDS: { v: VariantKey; t: string; sub: string }[] = [
  { v: "nb3", t: "Nano Banana 3", sub: "Google Flow · tự đổi tài khoản khi hết lượt" },
  { v: "gpt", t: "ChatGPT", sub: "Hàng đợi Codex (gói ChatGPT)" },
  { v: "clawzy", t: "Đồ hoạ Clawzy", sub: "Clawzy dựng khung → Nano Banana 3 làm thật" },
  { v: "real", t: "Clawzy · Làm thật hơn", sub: "Ảnh Clawzy làm tham chiếu cho Nano Banana 3" },
];

interface Slot { key: number; preview: string; mediaId: string; busy: boolean; err: string }
export interface DesignChoice { mediaId: string; variant: VariantKey; jobId: string; palette: DForm["palette"]; shape: string; kind?: "toe" }

export function DesignMode({ collection, disabled, onChoice }: {
  collection: { key: string; name: string };
  disabled: boolean;
  onChoice(c: DesignChoice | null): void;
}) {
  const [slots, setSlots] = useState<Slot[]>([]);
  const [over, setOver] = useState(-1);
  const [job, setJob] = useState<DJob | null>(null);
  const [form, setForm] = useState<DForm | null>(null);
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [pick, setPick] = useState<VariantKey | null>(null);
  const [editing, setEditing] = useState<VariantKey | null>(null);
  const [compare, setCompare] = useState<Record<string, boolean>>({});
  const fileRef = useRef<HTMLInputElement>(null);
  const target = useRef(0);
  const seq = useRef(0);

  const inputs = slots.filter((s) => s.mediaId).map((s) => s.mediaId);
  const uploading = slots.some((s) => s.busy);
  const sameInputs = !!job && job.inputs.join() === inputs.join() && job.collection.key === collection.key;

  // ── ảnh vào ──
  async function addFiles(files: FileList | File[] | null | undefined, at: number) {
    const list = imageFiles(files);
    if (!list.length) { setErr("File không phải ảnh"); return; }
    setErr("");
    const room = MAX - (at < slots.length ? at : slots.length);
    for (const [i, f] of list.slice(0, Math.max(1, room)).entries()) {
      const key = ++seq.current;
      const pos = Math.min(at + i, MAX - 1);
      // HEIC/TIFF: trình duyệt không xem được -> hiện ảnh server đã chuyển JPG/PNG.
      const s: Slot = { key, preview: browserCanPreview(f) ? URL.createObjectURL(f) : "", mediaId: "", busy: true, err: "" };
      setSlots((old) => {
        const n = [...old];
        if (pos < n.length) n[pos] = s; else n.push(s);
        return n.slice(0, MAX);
      });
      uploadImageLocal(f)
        .then((up) => setSlots((old) => old.map((x) => (x.key === key ? { ...x, mediaId: up.media_id, busy: false, preview: x.preview || mediaUrl(up.media_id) } : x))))
        .catch((e) => setSlots((old) => old.map((x) => (x.key === key ? { ...x, busy: false, err: String(e?.message || e) } : x))));
    }
  }
  function removeSlot(i: number) {
    setSlots((old) => old.filter((_, j) => j !== i));
  }
  function makeMain(i: number) {
    setSlots((old) => { const n = [...old]; const [x] = n.splice(i, 1); n.unshift(x); return n; });
  }

  // ── phân tích ──
  async function analyze() {
    if (!inputs.length || uploading) return;
    setErr(""); setBusy("analyze"); setDirty(false); setForm(null); setPick(null); onChoice(null);
    try {
      const j = sameInputs && job ? await design.reanalyze(job.id) : await design.create(inputs, collection.key, collection.name);
      setJob(j);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy("");
  }

  // Ctrl+V ảnh (chụp màn hình / copy từ web) -> thêm vào ô trống tiếp theo
  const addRef = useRef(addFiles);
  addRef.current = addFiles;
  const countRef = useRef(0);
  countRef.current = slots.length;
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const files = clipboardImages(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      void addRef.current(files, Math.min(countRef.current, MAX - 1));
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  // poll while something runs
  const running = !!job && (job.analysis?.status === "running" || Object.values(job.variants).some((v) => v?.status === "running"));
  useEffect(() => {
    if (!job || !running) return;
    const t = window.setInterval(() => {
      design.get(job.id).then(setJob).catch(() => {});
    }, 3000);
    return () => window.clearInterval(t);
  }, [job?.id, running]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (job?.form && !dirty) setForm(job.form);
  }, [job?.form]); // eslint-disable-line react-hooks/exhaustive-deps

  // tell the parent which image will become the white photo
  useEffect(() => {
    const v = pick && job?.variants[pick];
    if (pick && job && v?.media_id && form) {
      onChoice({ mediaId: v.media_id, variant: pick, jobId: job.id, palette: form.palette, shape: form.shape });
    } else onChoice(null);
  }, [pick, job?.variants, form?.palette, form?.shape]); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (fn: (f: DForm) => DForm) => { setForm((f) => (f ? fn(structuredClone(f)) : f)); setDirty(true); };
  const setNail = (row: "top" | "bottom", i: number, patch: Partial<DNail>) =>
    edit((f) => { f[row][i] = { ...f[row][i], ...patch }; return f; });

  async function gen(vs: VariantKey[]) {
    if (!job || !form) return;
    setErr(""); setBusy("gen");
    try {
      const j = await design.generate(job.id, vs, form, modelParam());
      setJob(j); setDirty(false);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy("");
  }

  const nImgs = job?.inputs.length ?? inputs.length;
  const anyResult = !!job && (Object.keys(job.variants).length > 0);
  const lock = disabled || !!busy;

  return (
    <div className="kd">
      {/* 1 · ảnh mẫu */}
      <section className="kd-sec">
        <div className="kd-sec__h">
          <b>1 · Ảnh móng</b>
          <small>Tối đa 5 ảnh. Ô đầu = <b>ảnh chính</b> (giữ bố cục thiết kế); các ô sau = ảnh lấy cảm hứng (lấy ngón / chi tiết ghép vào bố cục ảnh chính).</small>
        </div>
        <div className="kd-slots">
          {slots.map((s, i) => (
            <div key={s.key} className={`kd-slot${i === 0 ? " kd-slot--main" : ""}${over === i ? " kd-slot--over" : ""}`}
              onDragOver={(e) => { e.preventDefault(); setOver(i); }} onDragLeave={() => setOver(-1)}
              onDrop={(e) => { e.preventDefault(); setOver(-1); void addFiles(e.dataTransfer.files, i); }}>
              <img src={s.preview} alt={i === 0 ? "Ảnh chính" : `Ảnh cảm hứng ${i + 1}`} />
              <span className="kd-slot__tag">{i === 0 ? "Ảnh chính" : `Cảm hứng · ảnh ${i + 1}`}</span>
              {s.busy && <span className="kd-slot__busy"><span className="kb-spin" aria-hidden="true" /> Đang tải…</span>}
              {s.err && <span className="kd-slot__err">Lỗi tải: {s.err}</span>}
              <div className="kd-slot__acts">
                {i > 0 && <button type="button" onClick={() => makeMain(i)} disabled={lock}>Làm ảnh chính</button>}
                <button type="button" aria-label="Bỏ ảnh" onClick={() => removeSlot(i)} disabled={lock}><IconClose size={12} /></button>
              </div>
            </div>
          ))}
          {slots.length < MAX && (
            <button type="button" className={`kd-slot kd-slot--add${slots.length === 0 ? " kd-slot--main" : ""}${over === slots.length ? " kd-slot--over" : ""}`}
              onClick={() => { target.current = slots.length; fileRef.current?.click(); }}
              onDragOver={(e) => { e.preventDefault(); setOver(slots.length); }} onDragLeave={() => setOver(-1)}
              onDrop={(e) => { e.preventDefault(); setOver(-1); void addFiles(e.dataTransfer.files, slots.length); }}
              disabled={lock}>
              <IconUpload size={20} />
              <b>{slots.length === 0 ? "Kéo thả ảnh chính" : "Thêm ảnh cảm hứng"}</b>
              <small>{slots.length === 0 ? "bố cục thiết kế cố định · có thể thả nhiều ảnh cùng lúc" : `còn ${MAX - slots.length} ô`}</small>
            </button>
          )}
        </div>
        <input ref={fileRef} type="file" accept={IMAGE_ACCEPT} multiple hidden
          onChange={(e) => { void addFiles(e.target.files, target.current); e.target.value = ""; }} />
        <div className="kd-row">
          <button type="button" className="page__cta kd-btn" onClick={() => void analyze()}
            disabled={lock || !inputs.length || uploading || job?.analysis?.status === "running"}>
            {job?.analysis?.status === "running" ? <><span className="kb-spin" aria-hidden="true" />AI đang phân tích {nImgs} ảnh…</>
              : job?.form ? "Phân tích lại" : "AI phân tích ảnh"}
          </button>
          {job?.analysis?.status === "failed" && <span className="kb-new__err">{job.analysis.step}</span>}
          {!job && <span className="kb-new__hint">AI đọc kỹ từng ngón (sơn trơn / french / ombre / kỹ thuật, vị trí) + collection rồi điền form bên dưới.</span>}
        </div>
      </section>

      {/* 2 · form */}
      {form && (
        <section className="kd-sec">
          <div className="kd-sec__h">
            <b>2 · Thiết kế (AI điền — sửa tuỳ ý)</b>
            {form.summary_vi && <small>{form.summary_vi}</small>}
          </div>
          <div className="kd-form">
            <label className="kb-field"><span className="kb-field__l">Dáng móng</span>
              <select className="kb-input kb-select" value={form.shape} onChange={(e) => edit((f) => ({ ...f, shape: e.target.value }))}>
                {SHAPES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
              </select></label>
            <label className="kb-field"><span className="kb-field__l">Độ dài</span>
              <select className="kb-input kb-select" value={form.length} onChange={(e) => edit((f) => ({ ...f, length: e.target.value }))}>
                {LENGTHS.map((s) => <option key={s.v} value={s.v}>{s.t}</option>)}
              </select></label>
            <label className="kb-field kd-form__wide"><span className="kb-field__l">Style</span>
              <input className="kb-input" value={form.style_vi} onChange={(e) => edit((f) => ({ ...f, style_vi: e.target.value }))} /></label>
          </div>

          <div className="kb-field">
            <span className="kb-field__l">Bảng màu (hex — lưu trên thẻ)</span>
            <div className="kd-pal">
              {form.palette.map((p, i) => (
                <div key={i} className="kd-sw">
                  <input type="color" value={p.hex} aria-label={`Màu ${i + 1}`}
                    onChange={(e) => edit((f) => { f.palette[i].hex = e.target.value.toUpperCase(); return f; })} />
                  <input className="kd-sw__hex" value={p.hex} maxLength={7}
                    onChange={(e) => edit((f) => { f.palette[i].hex = e.target.value.toUpperCase(); return f; })} />
                  <input className="kd-sw__name" value={p.name} placeholder="tên màu"
                    onChange={(e) => edit((f) => { f.palette[i].name = e.target.value; return f; })} />
                  <button type="button" aria-label="Bỏ màu" onClick={() => edit((f) => { f.palette.splice(i, 1); return f; })}><IconClose size={11} /></button>
                </div>
              ))}
              {form.palette.length < 8 && (
                <button type="button" className="kd-sw kd-sw--add" onClick={() => edit((f) => { f.palette.push({ hex: "#F2D4CF", name: "" }); return f; })}>+ Màu</button>
              )}
            </div>
          </div>

          {form.sources.length > 0 && (
            <ul className="kd-srcs">
              {form.sources.map((s, i) => (
                <li key={i}><b>Ảnh {s.photo}{s.photo === 1 ? " (chính)" : ""}:</b>
                  <input className="kb-input" value={s.take_vi} onChange={(e) => edit((f) => { f.sources[i].take_vi = e.target.value; return f; })} /></li>
              ))}
            </ul>
          )}

          {(["top", "bottom"] as const).map((row) => (
            <div key={row} className="kd-nails">
              <span className="kb-field__l">{row === "top" ? "Hàng trên" : "Hàng dưới"} · trái → phải</span>
              <div className="kd-nails__grid">
                {form[row].map((n, i) => (
                  <div key={i} className="kd-nail">
                    <div className="kd-nail__h"><b>{FINGERS[i]}</b>
                      <select value={n.source} aria-label="Lấy từ ảnh" onChange={(e) => setNail(row, i, { source: Number(e.target.value) })}>
                        {Array.from({ length: Math.max(1, nImgs) }, (_, k) => <option key={k} value={k + 1}>Ảnh {k + 1}</option>)}
                      </select>
                    </div>
                    <select className="kb-input kb-select" value={n.technique} aria-label="Kỹ thuật"
                      onChange={(e) => setNail(row, i, { technique: e.target.value as DNail["technique"] })}>
                      {TECHNIQUES.map((t) => <option key={t.v} value={t.v}>{t.t}</option>)}
                    </select>
                    <div className="kd-nail__cols">
                      {n.colors.map((c, k) => (
                        <input key={k} type="color" value={c} title={c} aria-label={`Màu ${k + 1}`}
                          onChange={(e) => setNail(row, i, { colors: n.colors.map((x, j) => (j === k ? e.target.value.toUpperCase() : x)) })} />
                      ))}
                      {n.colors.length < 4 && <button type="button" aria-label="Thêm màu"
                        onClick={() => setNail(row, i, { colors: [...n.colors, form.palette[0]?.hex ?? "#FFFFFF"] })}>+</button>}
                      {n.colors.length > 1 && <button type="button" aria-label="Bớt màu"
                        onClick={() => setNail(row, i, { colors: n.colors.slice(0, -1) })}>−</button>}
                    </div>
                    <textarea className="kb-input kd-nail__d" rows={3} value={n.desc}
                      onChange={(e) => setNail(row, i, { desc: e.target.value })} />
                  </div>
                ))}
              </div>
            </div>
          ))}

          <div className="kd-row">
            <button type="button" className="page__cta kd-btn" onClick={() => void gen(["nb3", "gpt", "clawzy"])} disabled={lock}>
              {busy === "gen" ? <><span className="kb-spin" aria-hidden="true" />Đang gửi…</> : anyResult ? "Gen lại cả 3 bản" : "Gen 3 bản"}
            </button>
            <ModelPicker />
            <span className="kb-new__hint">Cả 3 bản: nền trắng, khay 2 hàng × 5 móng, đầu nhọn hướng xuống.</span>
          </div>
        </section>
      )}

      {/* 3 · kết quả */}
      {job && anyResult && (
        <section className="kd-sec">
          <div className="kd-sec__h"><b>3 · Kết quả — chọn 1 ảnh làm ảnh nền trắng</b></div>
          <div className="kd-res">
            {CARDS.filter((c) => c.v !== "real" || job.variants.real || job.variants.clawzy?.media_id).map((c) => {
              const v: DVariant = job.variants[c.v] || {};
              const showBefore = compare[c.v] && v.last_edit && v.last_edit.after === v.media_id;
              const img = showBefore ? v.last_edit!.before : v.media_id;
              const run = v.status === "running";
              return (
                <div key={c.v} className={`kd-card${pick === c.v ? " kd-card--on" : ""}`}>
                  <div className="kd-card__h"><b>{c.t}</b><small>{v.model || c.sub}{v.qa && !v.qa.skipped && v.status !== "running" ? ` · AI chấm ${v.qa.score ?? "?"}/10` : ""}</small></div>
                  <button type="button" className="kd-card__img" disabled={!v.media_id || run}
                    onClick={() => v.media_id && setPick(c.v)} aria-pressed={pick === c.v}>
                    {img ? <img src={thumbUrl(img, 900)} alt={c.t} /> : <span className="kd-card__ph">{run ? "" : v.status === "failed" ? "Lỗi" : "Chưa có ảnh"}</span>}
                    {run && <span className="kd-card__run"><span className="kb-spin" aria-hidden="true" />{v.step || "Đang chạy…"}</span>}
                    {pick === c.v && <span className="kd-card__chk">Đã chọn</span>}
                    {showBefore && <span className="kd-card__ba">Trước khi sửa</span>}
                  </button>
                  {v.error && <span className="kb-new__err">{v.error}</span>}
                  {v.history && v.history.length > 1 && (
                    <div className="kd-hist" aria-label="Các bản trước">
                      {v.history.map((h, i) => (
                        <button key={i} type="button" title={`${h.note} · ${h.model}`} className={h.media_id === v.media_id ? "on" : ""}
                          disabled={run || lock} onClick={() => design.pick(job.id, c.v, i).then(setJob).catch((e) => setErr(String(e?.message || e)))}>
                          <img src={thumbUrl(h.media_id, 120)} alt="" />
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="kd-card__acts">
                    {c.v !== "real" && <button type="button" className="accounts-btn" disabled={run || lock} onClick={() => void gen([c.v])}>Tạo lại</button>}
                    {c.v === "real" && <button type="button" className="accounts-btn" disabled={run || lock || !job.variants.clawzy?.media_id} onClick={() => void gen(["real"])}>Tạo lại</button>}
                    <button type="button" className="accounts-btn" disabled={run || lock || !v.media_id} onClick={() => setEditing(c.v)}>Sửa vùng</button>
                    {v.last_edit && v.last_edit.after === v.media_id && (
                      <button type="button" className="accounts-btn" onClick={() => setCompare((x) => ({ ...x, [c.v]: !x[c.v] }))}>
                        {showBefore ? "Xem sau" : "Xem trước"}</button>
                    )}
                    {c.v === "clawzy" && (
                      <button type="button" className="page__cta kd-real" disabled={run || lock || !v.media_id || job.variants.real?.status === "running"}
                        onClick={() => void gen(["real"])}>Làm thật hơn</button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {err && <div className="kb-new__err kb-new__err--box" role="alert">{err}</div>}

      {editing && job && job.variants[editing]?.media_id && (
        <RegionEditor
          mediaId={job.variants[editing]!.media_id!}
          title={CARDS.find((c) => c.v === editing)!.t}
          onClose={() => setEditing(null)}
          onSubmit={async (box, req) => {
            const j = await design.edit(job.id, editing, box, req, modelParam());
            setJob(j);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

// ── Sửa vùng: kéo khung trên ảnh + nhập yêu cầu → Nano Banana 3 chỉ sửa trong khung ──
export function RegionEditor({ mediaId, title, onClose, onSubmit }: {
  mediaId: string; title: string; onClose(): void; onSubmit(box: Box, req: string): Promise<void>;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [req, setReq] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const pt = (e: React.PointerEvent) => {
    const r = wrap.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const style = useMemo(() => box && ({ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }), [box]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [busy, onClose]);

  return (
    <div className="kd-ed__bg" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="kd-ed" role="dialog" aria-modal="true" aria-label={`Sửa vùng · ${title}`}>
        <div className="kd-ed__h"><b>Sửa vùng · {title}</b>
          <button type="button" className="kb-x" aria-label="Đóng" onClick={onClose} disabled={busy}><IconClose size={14} /></button></div>
        <p className="kb-new__hint">Kéo khung quanh móng / chi tiết cần sửa (Nano Banana 3 chỉ sửa trong khung, phần còn lại giữ nguyên từng pixel). Sửa xong có thể sửa tiếp nhiều lần.</p>
        <div ref={wrap} className="kd-ed__img"
          onPointerDown={(e) => { if (busy) return; (e.target as HTMLElement).setPointerCapture?.(e.pointerId); const p = pt(e); setDrag(p); setBox({ x: p.x, y: p.y, w: 0, h: 0 }); }}
          onPointerMove={(e) => { if (!drag) return; const p = pt(e); setBox({ x: Math.min(drag.x, p.x), y: Math.min(drag.y, p.y), w: Math.abs(p.x - drag.x), h: Math.abs(p.y - drag.y) }); }}
          onPointerUp={() => { setDrag(null); setBox((b) => (b && b.w > 0.015 && b.h > 0.015 ? b : null)); }}>
          <img src={thumbUrl(mediaId, 1400)} alt="" draggable={false} />
          {style && <span className="kd-ed__box" style={style} />}
        </div>
        <textarea className="kb-input kd-ed__req" rows={2} value={req} maxLength={500} placeholder="Vd: đổi móng này sang french trắng mảnh, giữ nền nude"
          onChange={(e) => setReq(e.target.value)} disabled={busy} />
        {err && <span className="kb-new__err">{err}</span>}
        <div className="kb-btnrow kd-ed__f">
          <ModelPicker compact />
          <button type="button" className="accounts-btn" onClick={onClose} disabled={busy}>Huỷ</button>
          <button type="button" className="page__cta kd-btn" disabled={busy || !box || req.trim().length < 2}
            onClick={async () => {
              if (!box) return;
              setBusy(true); setErr("");
              try { await onSubmit(box, req.trim()); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false); }
            }}>{busy ? <><span className="kb-spin" aria-hidden="true" />Đang gửi…</> : "Sửa vùng này"}</button>
        </div>
      </div>
    </div>
  );
}
