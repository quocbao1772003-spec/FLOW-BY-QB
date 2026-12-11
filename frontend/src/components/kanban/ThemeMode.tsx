import { useEffect, useRef, useState } from "react";
import { ModelPicker, modelParam } from "./ModelPicker";
import { IconClose, IconUpload } from "../../canvas/icons";
import { mediaUrl, thumbUrl, uploadImageLocal } from "../../api/client";
import { IMAGE_ACCEPT, browserCanPreview, clipboardImages, imageFiles } from "../../lib/imageFiles";
import { TECHNIQUES, theme as api, type NailTemplate, type TForm, type TJob, type TNail, type TVariant } from "./designApi";
import { RegionEditor, type DesignChoice } from "./DesignMode";
import "./design.css";

// Tạo ảnh mẫu · chế độ B "Redesign theo chủ đề" (Owner 11/12/2026): 1 ảnh 5 móng đã design (nền gì cũng được)
// + chủ đề/màu + form móng Handora → AI đọc từng móng, giữ bố cục, đổi màu + thay nhẹ hoạ tiết → vẽ lên khuôn
// nền trắng đúng dáng → code đặt chuẩn Handora + hàng dưới đối xứng gương → 2 bản (ChatGPT · Nano Banana 3).

const FINGERS = ["Cái", "Trỏ", "Giữa", "Áp út", "Út"];
type V = "gpt" | "nb3";
const CARDS: { v: V; t: string; sub: string }[] = [
  { v: "gpt", t: "ChatGPT", sub: "GPT Image · hàng đợi Codex (gói ChatGPT)" },
  { v: "nb3", t: "Nano Banana 3", sub: "Google Flow · tự đổi tài khoản khi hết lượt" },
];

export function ThemeMode({ collection, disabled, onChoice }: {
  collection: { key: string; name: string };
  disabled: boolean;
  onChoice(c: DesignChoice | null): void;
}) {
  const [photo, setPhoto] = useState<{ preview: string; mediaId: string; busy: boolean; err: string } | null>(null);
  const [over, setOver] = useState(false);
  // Owner 11/12: chủ đề không bắt gõ — suy ra từ collection; người dùng chỉ
  // sửa khi muốn, và ghi yêu cầu riêng ở ô "Mô tả thêm" (tuỳ chọn).
  const autoTheme = themeFromCollection(collection.name || collection.key);
  const [themeEdit, setThemeEdit] = useState<string | null>(null);
  const [extra, setExtra] = useState("");
  const themeTxt = (themeEdit ?? autoTheme).trim();
  const text = (themeTxt + (extra.trim() ? `. Yêu cầu thêm: ${extra.trim()}` : "")).slice(0, 600);
  const [tpls, setTpls] = useState<NailTemplate[]>([]);
  const [tpl, setTpl] = useState("");
  const [job, setJob] = useState<TJob | null>(null);
  const [form, setForm] = useState<TForm | null>(null);
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [pick, setPick] = useState<V | null>(null);
  const [editing, setEditing] = useState<V | null>(null);
  const [raw, setRaw] = useState<Record<string, boolean>>({});
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.templates().then((r) => setTpls(r.templates)).catch((e) => setErr(`Không tải được khuôn móng: ${e?.message || e}`));
  }, []);

  function addFile(files: FileList | File[] | null | undefined) {
    const f = imageFiles(files)[0];
    if (!f) { setErr("File không phải ảnh"); return; }
    setErr("");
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

  const same = !!job && !!photo && job.inputs[0] === photo.mediaId;
  async function analyze() {
    if (!photo?.mediaId || !tpl || text.trim().length < 2) return;
    setErr(""); setBusy("analyze"); setDirty(false); setForm(null); setPick(null); onChoice(null);
    try {
      setJob(same && job ? await api.reanalyze(job.id, text.trim(), tpl)
        : await api.create(photo.mediaId, text.trim(), tpl, collection.key, collection.name));
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy("");
  }

  const running = !!job && (job.analysis?.status === "running" || Object.values(job.variants).some((v) => v?.status === "running"));
  useEffect(() => {
    if (!job || !running) return;
    const t = window.setInterval(() => { api.get(job.id).then(setJob).catch(() => {}); }, 3000);
    return () => window.clearInterval(t);
  }, [job?.id, running]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (job?.form && !dirty) setForm(job.form); }, [job?.form]); // eslint-disable-line react-hooks/exhaustive-deps

  const shape = tpls.find((t) => t.key === (job?.template || tpl))?.shape || "almond";
  useEffect(() => {
    const v = pick && job?.variants[pick];
    if (pick && job && v?.media_id && form) onChoice({ mediaId: v.media_id, variant: pick, jobId: job.id, palette: form.palette, shape });
    else onChoice(null);
  }, [pick, job?.variants, form?.palette, shape]); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (fn: (f: TForm) => TForm) => { setForm((f) => (f ? fn(structuredClone(f)) : f)); setDirty(true); };
  const setNail = (i: number, patch: Partial<TNail>) => edit((f) => { f.nails[i] = { ...f.nails[i], ...patch }; return f; });

  async function gen(vs: V[]) {
    if (!job || !form) return;
    setErr(""); setBusy("gen");
    try { setJob(await api.generate(job.id, vs, form, tpl || undefined, modelParam())); setDirty(false); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy("");
  }

  const lock = disabled || !!busy;
  const anyResult = !!job && Object.keys(job.variants).length > 0;
  const groups = Array.from(new Set(tpls.map((t) => t.shape)));

  return (
    <div className="kd">
      {/* 1 · ảnh + yêu cầu + form móng */}
      <section className="kd-sec">
        <div className="kd-sec__h">
          <b>1 · Ảnh 5 móng + yêu cầu</b>
          <small>1 ảnh có 5 móng đã design (ảnh tay, khay… nền gì cũng được). AI giữ nguyên bố cục từng móng, chỉ đổi màu và thay nhẹ hoạ tiết theo chủ đề.</small>
        </div>
        <div className="kt-top">
          <div className={`kd-slot kd-slot--main kt-photo${over ? " kd-slot--over" : ""}${photo ? "" : " kd-slot--add"}`}
            role="button" tabIndex={0} aria-label="Ảnh 5 móng"
            onClick={() => !lock && fileRef.current?.click()}
            onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !lock) fileRef.current?.click(); }}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); addFile(e.dataTransfer.files); }}>
            {photo ? <>
              {photo.preview && <img src={photo.preview} alt="Ảnh 5 móng" />}
              <span className="kd-slot__tag">Ảnh gốc · 5 móng</span>
              {photo.busy && <span className="kd-slot__busy"><span className="kb-spin" aria-hidden="true" /> Đang tải…</span>}
              {photo.err && <span className="kd-slot__err">Lỗi tải: {photo.err}</span>}
              <div className="kd-slot__acts">
                <button type="button" aria-label="Bỏ ảnh" disabled={lock} onClick={(e) => { e.stopPropagation(); setPhoto(null); }}><IconClose size={12} /></button>
              </div>
            </> : <>
              <IconUpload size={20} />
              <b>Kéo thả ảnh 5 móng</b>
              <small>hoặc bấm chọn · Ctrl+V dán ảnh</small>
            </>}
          </div>
          <div className="kt-req">
            <div className="kt-theme">
              Chủ đề:{" "}
              {themeEdit === null ? <>
                <b>{autoTheme}</b> <small>(AI suy ra từ collection, bảng màu theo mùa)</small>{" "}
                <button type="button" className="kt-theme__edit" disabled={lock} onClick={() => setThemeEdit(autoTheme)}>Sửa</button>
              </> : <>
                <input className="kb-input kt-theme__in" value={themeEdit} maxLength={80} autoFocus disabled={lock}
                  aria-label="Chủ đề" onChange={(e) => setThemeEdit(e.target.value)} />
                <button type="button" className="kt-theme__edit" disabled={lock} onClick={() => setThemeEdit(null)}>Theo collection</button>
              </>}
            </div>
            <label className="kb-field"><span className="kb-field__l">Mô tả thêm <small>(tuỳ chọn)</small></span>
              <textarea className="kb-input" rows={2} value={extra} maxLength={400}
                placeholder="Để trống vẫn chạy. Vd: muốn tông đỏ rượu, không dùng hoạ tiết tim"
                onChange={(e) => setExtra(e.target.value)} disabled={lock} /></label>
            <div className="kb-field">
              <span className="kb-field__l">Form móng <small>(khuôn móng trơn nền trắng Handora)</small></span>
              <div className="kt-tpls">
                {groups.map((g) => (
                  <div key={g} className="kt-tplg">
                    <span>{g[0].toUpperCase() + g.slice(1)}</span>
                    <div>
                      {tpls.filter((t) => t.shape === g).map((t) => (
                        <button key={t.key} type="button" className={`kt-tpl${tpl === t.key ? " on" : ""}`} aria-pressed={tpl === t.key}
                          disabled={lock} onClick={() => setTpl(t.key)} title={t.label}>
                          <img src={thumbUrl(t.media_id, 240)} alt="" />
                          <small>{t.length[0].toUpperCase() + t.length.slice(1)}</small>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
                {!tpls.length && <span className="kb-new__hint">Đang tải khuôn…</span>}
              </div>
            </div>
          </div>
        </div>
        <input ref={fileRef} type="file" accept={IMAGE_ACCEPT} hidden onChange={(e) => { addFile(e.target.files); e.target.value = ""; }} />
        <div className="kd-row">
          <button type="button" className="page__cta kd-btn" onClick={() => void analyze()}
            disabled={lock || !photo?.mediaId || photo.busy || !tpl || text.trim().length < 2 || job?.analysis?.status === "running"}>
            {job?.analysis?.status === "running" ? <><span className="kb-spin" aria-hidden="true" />AI đang đọc ảnh mẫu…</>
              : job?.form ? "Đọc lại & viết lại thiết kế" : "AI đọc móng & viết thiết kế mới"}
          </button>
          {job?.analysis?.status === "failed" && <span className="kb-new__err">{job.analysis.step}</span>}
          {!job && <span className="kb-new__hint">{!photo ? "Thả ảnh" : !themeTxt ? "Nhập chủ đề" : !tpl ? "Chọn form móng" : "Sẵn sàng"} · AI đọc bố cục + kỹ thuật từng móng (chấm bi, cat-eye, french, hoạ tiết…).</span>}
        </div>
      </section>

      {/* 2 · thiết kế mới */}
      {form && (
        <section className="kd-sec">
          <div className="kd-sec__h">
            <b>2 · Thiết kế mới (AI viết — sửa tuỳ ý)</b>
            {form.summary_vi && <small>{form.summary_vi}</small>}
            {job?.analysis?.status === "done" && job.analysis.step && <small className="kt-orig">{job.analysis.step}</small>}
          </div>
          {(job?.options?.length ?? 0) > 1 && (
            <div className="kb-field">
              <span className="kb-field__l">Chọn 1 phương án (bảng màu + thiết kế) — sau đó vẫn sửa tay được từng màu, từng móng</span>
              <div className="kt-opts" role="radiogroup" aria-label="Phương án thiết kế">
                {job!.options!.map((o, k) => {
                  const on = (form.option_name_vi || "") === (o.option_name_vi || "") &&
                    form.palette.map((p) => p.hex).join() === o.palette.map((p) => p.hex).join();
                  return (
                    <button key={k} type="button" role="radio" aria-checked={on} className={`kt-opt${on ? " on" : ""}`}
                      disabled={lock} onClick={() => { setForm(structuredClone(o)); setDirty(true); setPick(null); onChoice(null); }}>
                      <span className="kt-opt__sw">{o.palette.map((p) => <i key={p.hex} style={{ background: p.hex }} title={`${p.name} ${p.hex}`} />)}</span>
                      <b>{k + 1}. {o.option_name_vi || o.theme_vi || `Phương án ${k + 1}`}{o.main_element_vi ? ` · ${o.main_element_vi}` : ""}</b>
                      {o.mood_vi && <small>{o.mood_vi}</small>}
                      {o.summary_vi && <small className="kt-opt__sum">{o.summary_vi}</small>}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {!!form.element_map?.length && (
            <div className="kb-field">
              <span className="kb-field__l">Bộ element: cũ → mới theo collection (AI phân tích cả bộ — sửa tuỳ ý)</span>
              {(form.story_old_vi || form.story_new_vi) && (
                <small className="kt-orig">{form.story_old_vi}{form.story_old_vi && form.story_new_vi ? " → " : ""}<b className="kt-new">{form.story_new_vi}</b></small>
              )}
              <div className="kt-map">
                {form.element_map.map((e, i) => (
                  <div key={i} className="kt-map__row">
                    <span className="kt-map__old" title={e.old}>{e.old_vi || e.old}<small>{e.role}</small></span>
                    <span aria-hidden="true">→</span>
                    <input className="kb-input" value={e.new_vi || e.new} aria-label={`Element mới thay cho ${e.old_vi}`}
                      onChange={(ev) => edit((f) => { f.element_map![i] = { ...f.element_map![i], new_vi: ev.target.value, new: ev.target.value }; return f; })} />
                    <small className="kt-orig">{e.why_vi}</small>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="kb-field">
            <span className="kb-field__l">Bảng màu chủ đề (hex — lưu trên thẻ)</span>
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
              {form.palette.length < 5 && (
                <button type="button" className="kd-sw kd-sw--add" onClick={() => edit((f) => { f.palette.push({ hex: "#E8324A", name: "" }); return f; })}>+ Màu</button>
              )}
            </div>
          </div>
          <div className="kd-nails">
            <span className="kb-field__l">Hàng trên · trái → phải — giữ 80–90% bố cục gốc, không thêm element (hàng dưới = 5 mẫu này xáo vị trí {(form.bottom_order ?? [2, 4, 0, 1, 3]).map((k) => "ABCDE"[k]).join(",")}, code tự đặt)</span>
            <div className="kd-nails__grid">
              {form.nails.map((n, i) => (
                <div key={i} className="kd-nail">
                  <div className="kd-nail__h"><b>{"ABCDE"[i]} · {FINGERS[i]}</b>{n.hero && <span className="kt-hero" title="Móng chính: hàng dưới không đặt 2 móng chính cạnh nhau">móng chính</span>}</div>
                  {n.orig_vi && <small className="kt-orig" title={n.orig}>Gốc: {n.orig_vi}</small>}
                  <div className="kt-els">
                    {n.base_vi && <small className="kt-el"><i className="kt-el__a kt-el__a--base">nền</i>{n.base_vi}</small>}
                    {!n.elements?.length && <small className="kt-el"><i className="kt-el__a kt-el__a--plain">trơn</i>không element → chỉ đổi màu</small>}
                    {n.elements?.map((e, k) => (
                      <small key={k} className="kt-el" title={`${e.old} → ${e.new}`}>
                        <i className={`kt-el__a kt-el__a--${e.action}`}>{e.action === "swap" ? "đổi element" : "đổi màu"}</i>
                        {e.count}× {e.old_vi || e.old}{e.place ? ` (${e.place})` : ""}{e.action === "swap" ? <> → <b>{e.new_vi || e.new}</b></> : null}
                      </small>
                    ))}
                  </div>
                  <select className="kb-input kb-select" value={n.technique} aria-label="Kỹ thuật"
                    onChange={(e) => setNail(i, { technique: e.target.value as TNail["technique"] })}>
                    {TECHNIQUES.map((t) => <option key={t.v} value={t.v}>{t.t}</option>)}
                  </select>
                  <div className="kd-nail__cols">
                    {n.colors.map((c, k) => (
                      <input key={k} type="color" value={c} title={c} aria-label={`Màu ${k + 1}`}
                        onChange={(e) => setNail(i, { colors: n.colors.map((x, j) => (j === k ? e.target.value.toUpperCase() : x)) })} />
                    ))}
                    {n.colors.length < 4 && <button type="button" aria-label="Thêm màu"
                      onClick={() => setNail(i, { colors: [...n.colors, form.palette[0]?.hex ?? "#FFFFFF"] })}>+</button>}
                    {n.colors.length > 1 && <button type="button" aria-label="Bớt màu" onClick={() => setNail(i, { colors: n.colors.slice(0, -1) })}>−</button>}
                  </div>
                  {n.new_vi && <small className="kt-new">Mới: {n.new_vi}</small>}
                  <textarea className="kb-input kd-nail__d" rows={4} value={n.new} aria-label="Mô tả móng mới (gửi AI vẽ)"
                    onChange={(e) => setNail(i, { new: e.target.value })} />
                </div>
              ))}
            </div>
          </div>
          <div className="kd-row">
            <button type="button" className="page__cta kd-btn" onClick={() => void gen(["gpt", "nb3"])} disabled={lock}>
              {busy === "gen" ? <><span className="kb-spin" aria-hidden="true" />Đang gửi…</> : anyResult ? "Tạo lại cả 2 bản" : "Tạo 2 bản"}
            </button>
            <ModelPicker />
            <span className="kb-new__hint">Vẽ lên khuôn {tpls.find((t) => t.key === (tpl || job?.template))?.label || ""} → chuẩn ảnh nền trắng Handora (1080, chóp 514/838, khe 6px).</span>
          </div>
        </section>
      )}

      {/* 3 · kết quả */}
      {job && anyResult && (
        <section className="kd-sec">
          <div className="kd-sec__h"><b>3 · Kết quả — chọn 1 ảnh làm ảnh nền trắng</b></div>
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


/** "Valentine Nails" -> "Valentine"; "Fall Collection 2026" -> "Fall 2026". */
export function themeFromCollection(name: string): string {
  const drop = new Set(["nail", "nails", "collection", "bst", "bộ", "sưu", "tập"]);
  const t = name.split(/\s+/).filter((w) => w && !drop.has(w.toLowerCase())).join(" ");
  return t || name.trim();
}
