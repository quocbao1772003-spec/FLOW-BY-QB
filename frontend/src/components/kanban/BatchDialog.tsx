// Redesign hàng loạt (Owner 11/12, msg_a4f0f2993213 phần B).
// Bước 1: tải nhiều ảnh mẫu → mỗi ảnh 1 SKU (tự đánh mã kế tiếp, sửa được). Bước 2: thẻ phân tích từng SKU
// (ảnh nhỏ, SKU, trạng thái, 3 phương án màu, Dừng). Bước 3: mỗi SKU 1 hàng [ảnh gốc] | PA1 | PA2 | PA3,
// mỗi PA 2 ảnh (ChatGPT + Nano Banana) → bấm để xem lớn → Duyệt / Tạo lại / Sửa vùng. Chạy trên server.
import { useEffect, useMemo, useRef, useState } from "react";
import { IconClose, IconUpload } from "../../canvas/icons";
import { mediaUrl, thumbUrl, uploadImageLocal } from "../../api/client";
import { IMAGE_ACCEPT, browserCanPreview, clipboardImages, imageFiles } from "../../lib/imageFiles";
import { kb, type KbCard, type KbCollection } from "./api";
import { theme as themeApi, type NailTemplate, type Box } from "./designApi";
import { RegionEditor } from "./DesignMode";
import { ModelPicker, modelParam } from "./ModelPicker";
import "./design.css";

type VStatus = { status?: string; step?: string; media_id?: string; model?: string; error?: string; qa?: { score?: number; pass?: boolean } };
interface BOption { name_vi: string; mood_vi: string; palette: { hex: string; name: string }[]; summary_vi: string; main_vi?: string }
interface BItem {
  sku: string; media_id: string; collection: { key: string; name: string }; state: string; step: string;
  job_id: string | null; error: string | null; plan: string[]; approved: { variant: string; card_id: number | null } | null;
  job: { id: string; analysis?: { status?: string; step?: string; error?: string }; template: string; options: BOption[]; variants: Record<string, VStatus> } | null;
}
interface Batch { id: string; created_at: string; collection: { key: string; name: string; prefix: string }; template: string; model: string; extra: string; items: BItem[] }
interface BatchSummary { id: string; created_at: string; collection: { key: string; name: string }; n: number; done: number }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/kanban/batch${path}`, {
    method, headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try { const j = await res.json(); if (typeof j.detail === "string") msg = j.detail; } catch { /* keep */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}
const api = {
  list: () => call<BatchSummary[]>("GET", ""),
  get: (id: string) => call<Batch>("GET", `/${id}`),
  create: (body: unknown) => call<Batch>("POST", "", body),
  nextSkus: (prefix: string, coll: string, n: number) =>
    call<{ codes: string[] }>("GET", `/next-skus?prefix=${encodeURIComponent(prefix)}&collection=${encodeURIComponent(coll)}&n=${n}`),
  stop: (id: string, i: number) => call<Batch>("POST", `/${id}/items/${i}/stop`),
  retry: (id: string, i: number) => call<Batch>("POST", `/${id}/items/${i}/retry`),
  approved: (id: string, i: number, variant: string, card_id: number | null) =>
    call<Batch>("POST", `/${id}/items/${i}/approved`, { variant, card_id }),
};

const STATE_VI: Record<string, string> = {
  queued: "Chờ phân tích", analyzing: "Đang phân tích", generating: "Đang tạo ảnh", done: "Xong",
  stopped: "Đã dừng", failed: "Lỗi", approved: "Đã duyệt",
};
const vLabel = (v: string) => `PA${Number(v.split("_")[1]) + 1} · ${v.startsWith("gpt") ? "ChatGPT" : "Nano Banana"}`;

interface Row { key: string; preview: string; mediaId: string; busy: boolean; err: string; sku: string; skuTouched: boolean; coll: string }

export function BatchDialog({ boardId, onClose, onCreated }: { boardId: number; onClose(): void; onCreated(c: KbCard): void }) {
  const [colls, setColls] = useState<KbCollection[]>([]);
  const [tpls, setTpls] = useState<NailTemplate[]>([]);
  const [coll, setColl] = useState("");
  const [tpl, setTpl] = useState("almond-medium");
  const [extra, setExtra] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [past, setPast] = useState<BatchSummary[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [view, setView] = useState<{ i: number; v: string } | null>(null);
  const [editing, setEditing] = useState<{ i: number; v: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    kb.collections().then((r) => setColls(r.collections)).catch((e) => setErr(String(e?.message || e)));
    themeApi.templates().then((r) => setTpls(r.templates)).catch(() => {});
    api.list().then(setPast).catch(() => {});
  }, []);
  const cur = colls.find((c) => c.key === coll);

  // SKU tự động: mã kế tiếp của collection cho các dòng chưa sửa tay
  const need = rows.map((r) => `${r.coll || coll}:${r.skuTouched}`).join("|");
  useEffect(() => {
    if (!coll || !rows.length) return;
    const groups: Record<string, number[]> = {};
    rows.forEach((r, k) => { if (!r.skuTouched) (groups[r.coll || coll] ||= []).push(k); });
    Object.entries(groups).forEach(([ck, idx]) => {
      const c = colls.find((x) => x.key === ck);
      api.nextSkus(c?.prefix || "QB", ck, idx.length).then(({ codes }) => setRows((rs) => rs.map((r, k) => {
        const j = idx.indexOf(k);
        return j >= 0 && !r.skuTouched ? { ...r, sku: codes[j] || r.sku } : r;
      }))).catch(() => {});
    });
  }, [coll, need]); // eslint-disable-line react-hooks/exhaustive-deps

  function addFiles(files: FileList | File[] | null | undefined) {
    const fs = imageFiles(files);
    if (!fs.length) return;
    setErr("");
    const fresh: Row[] = fs.map((f, k) => ({ key: `${Date.now()}-${k}-${f.name}`, preview: browserCanPreview(f) ? URL.createObjectURL(f) : "",
      mediaId: "", busy: true, err: "", sku: "", skuTouched: false, coll: "" }));
    setRows((rs) => [...rs, ...fresh]);
    fresh.forEach((row, k) => {
      uploadImageLocal(fs[k])
        .then((up) => setRows((rs) => rs.map((r) => r.key === row.key ? { ...r, mediaId: up.media_id, busy: false, preview: r.preview || mediaUrl(up.media_id) } : r)))
        .catch((e) => setRows((rs) => rs.map((r) => r.key === row.key ? { ...r, busy: false, err: String(e?.message || e) } : r)));
    });
  }
  const addRef = useRef(addFiles);
  addRef.current = addFiles;
  useEffect(() => {
    if (batch) return;
    const onPaste = (e: ClipboardEvent) => { const f = e.clipboardData ? clipboardImages(e.clipboardData) : []; if (f.length) { e.preventDefault(); addRef.current(f); } };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [batch]);

  const ready = !!coll && rows.length > 0 && rows.every((r) => r.mediaId && r.sku.trim());
  async function start() {
    if (!ready || busy) return;
    setBusy("Đang tạo lô…"); setErr("");
    try {
      const b = await api.create({
        collection: { key: coll, name: cur?.name || coll, prefix: cur?.prefix || "QB" }, template: tpl, extra,
        model: modelParam(),
        items: rows.map((r) => {
          const c = r.coll ? colls.find((x) => x.key === r.coll) : null;
          return { media_id: r.mediaId, sku: r.sku.trim().toUpperCase(), collection: c ? { key: c.key, name: c.name } : null };
        }),
      });
      setBatch(b); setRows([]);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy("");
  }

  const running = !!batch && batch.items.some((it) => !["done", "stopped", "failed", "approved"].includes(it.state)
    || Object.values(it.job?.variants || {}).some((v) => v.status === "running"));
  useEffect(() => {
    if (!batch) return;
    const t = window.setInterval(() => { api.get(batch.id).then(setBatch).catch(() => {}); }, running ? 4000 : 15000);
    return () => window.clearInterval(t);
  }, [batch?.id, running]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(fn: () => Promise<Batch>) {
    setErr("");
    try { setBatch(await fn()); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }
  async function regen(i: number, v: string) {
    const it = batch!.items[i];
    setErr("");
    try {
      await themeApi.generate(it.job_id!, [v as "gpt"], undefined, undefined, modelParam());
      setBatch(await api.get(batch!.id));
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }
  async function approve(i: number, v: string) {
    const it = batch!.items[i];
    const vs = it.job?.variants[v];
    const opt = it.job?.options[Number(v.split("_")[1])];
    if (!vs?.media_id) return;
    setBusy("Đang tạo thẻ…"); setErr("");
    try {
      const card = await kb.createPhotoset({
        board_id: boardId, name: "", code: it.sku, collection_key: it.collection.key, collection_name: it.collection.name,
        shape: tpls.find((t) => t.key === (it.job?.template || batch!.template))?.shape || "almond",
        white_media_id: vs.media_id, ai_guessed: [], palette: opt?.palette || [], design_job: it.job_id!, design_variant: v,
      });
      setBatch(await api.approved(batch!.id, i, v, card.id));
      setView(null);
      onCreated(card);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy("");
  }

  const viewed = view && batch ? { it: batch.items[view.i], vs: batch.items[view.i].job?.variants[view.v] } : null;
  const totals = useMemo(() => batch ? {
    done: batch.items.filter((i) => ["done", "approved"].includes(i.state)).length, n: batch.items.length,
  } : null, [batch]);

  return (
    <div className="tpl-dialog__backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="tpl-dialog kb-new kb-new--wide kbb" role="dialog" aria-modal="true" aria-labelledby="kbb-t">
        <div className="kb-new__head">
          <div>
            <h2 id="kbb-t" className="tpl-dialog__title">Redesign hàng loạt{batch ? ` · ${batch.collection.name} · ${totals!.done}/${totals!.n} SKU xong` : ""}</h2>
            <p className="kb-new__sub">Nhiều ảnh mẫu → mỗi ảnh 1 SKU → AI viết 3 phương án → mỗi phương án 2 ảnh (ChatGPT + Nano Banana). Chạy trên server, đóng trình duyệt vẫn chạy.</p>
          </div>
          <button type="button" className="kb-x" aria-label="Đóng" onClick={onClose} disabled={!!busy}><IconClose size={14} /></button>
        </div>

        <div className="kb-new__body">
          {!batch && (
            <>
              <div className="kbb-step"><b>1 · Ảnh mẫu &amp; SKU</b></div>
              <div className="kbb-cfg">
                <label className="kb-field"><span className="kb-field__l">Collection<span className="kb-req">*</span></span>
                  <select className="kb-input kb-select" value={coll} onChange={(e) => setColl(e.target.value)}>
                    <option value="">— Chọn collection —</option>
                    {colls.map((c) => <option key={c.key} value={c.key}>{c.name} · {c.key}</option>)}
                  </select>
                </label>
                <label className="kb-field"><span className="kb-field__l">Khuôn móng</span>
                  <select className="kb-input kb-select" value={tpl} onChange={(e) => setTpl(e.target.value)}>
                    {(tpls.length ? tpls : [{ key: "almond-medium", label: "Almond · Medium" } as NailTemplate]).map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                  </select>
                </label>
                <label className="kb-field kbb-cfg__wide"><span className="kb-field__l">Mô tả thêm (tuỳ chọn, áp cho cả lô)</span>
                  <input className="kb-input" value={extra} maxLength={400} placeholder="vd: 1 phương án tông xanh mint" onChange={(e) => setExtra(e.target.value)} />
                </label>
                <ModelPicker />
              </div>
              <div className="kbb-drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); addFiles(e.dataTransfer.files); }}
                onClick={() => fileRef.current?.click()} role="button" tabIndex={0}>
                <IconUpload size={16} /> Kéo thả / dán / bấm để chọn ảnh mẫu (không giới hạn số ảnh, mỗi ảnh 1 SKU)
                <input ref={fileRef} type="file" accept={IMAGE_ACCEPT} multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
              </div>
              {rows.length > 0 && (
                <div className="kbb-rows">
                  {rows.map((r, k) => (
                    <div key={r.key} className="kbb-row1">
                      <span className="kbb-n">{k + 1}</span>
                      {r.preview ? <img src={r.preview} alt="" className="kbb-th" /> : <span className="kbb-th" />}
                      <input className="kb-input kbb-sku" value={r.sku} aria-label="SKU" placeholder={coll ? "Đang lấy mã…" : "Chọn collection"}
                        onChange={(e) => setRows((rs) => rs.map((x) => x.key === r.key ? { ...x, sku: e.target.value.toUpperCase(), skuTouched: true } : x))} />
                      <select className="kb-input kb-select kbb-coll" value={r.coll} aria-label="Collection riêng"
                        onChange={(e) => setRows((rs) => rs.map((x) => x.key === r.key ? { ...x, coll: e.target.value, skuTouched: false } : x))}>
                        <option value="">Theo lô</option>
                        {colls.map((c) => <option key={c.key} value={c.key}>{c.key}</option>)}
                      </select>
                      <span className="kbb-st">{r.busy ? <><span className="kb-spin" />Đang tải</> : r.err ? <span style={{ color: "#f66950" }}>{r.err}</span> : "Sẵn sàng"}</span>
                      <button type="button" className="kb-x" aria-label="Bỏ ảnh" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}><IconClose size={12} /></button>
                    </div>
                  ))}
                </div>
              )}
              {past.length > 0 && (
                <div className="kbb-past">
                  <span className="kb-new__hint">Lô gần đây:</span>
                  {past.slice(0, 8).map((p) => (
                    <button key={p.id} type="button" className="accounts-btn" onClick={() => void api.get(p.id).then(setBatch).catch((e) => setErr(String(e?.message || e)))}>
                      {p.collection.key} · {p.done}/{p.n} · {p.created_at.slice(5, 16).replace("T", " ")}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}

          {batch && (
            <>
              <div className="kbb-step"><b>2 · Phân tích</b><span className="kb-new__hint">Mỗi SKU chạy độc lập, có thể dừng riêng.</span></div>
              <div className="kbb-cards">
                {batch.items.map((it, i) => (
                  <div key={it.sku} className={`kbb-card kbb-card--${it.state}`}>
                    <img src={thumbUrl(it.media_id, 160)} alt="" className="kbb-card__img" />
                    <div className="kbb-card__body">
                      <b>{it.sku}</b>
                      <span className={`kbb-pill kbb-pill--${it.state}`}>{STATE_VI[it.state] || it.state}</span>
                      <small className="kbb-card__step">{it.error || it.step}</small>
                      <div className="kbb-sw">{(it.job?.options || []).map((o, k) => (
                        <span key={k} className="kbb-sw__o" title={`PA${k + 1} · ${o.name_vi}`}>
                          {o.palette.slice(0, 5).map((p, j) => <i key={j} style={{ background: p.hex }} />)}
                        </span>
                      ))}</div>
                    </div>
                    {["queued", "analyzing", "generating"].includes(it.state)
                      ? <button type="button" className="accounts-btn kbb-card__btn" onClick={() => void act(() => api.stop(batch.id, i))}>Dừng</button>
                      : ["stopped", "failed"].includes(it.state)
                        ? <button type="button" className="accounts-btn kbb-card__btn" onClick={() => void act(() => api.retry(batch.id, i))}>Chạy lại</button> : null}
                  </div>
                ))}
              </div>

              <div className="kbb-step"><b>3 · Kết quả</b><span className="kb-new__hint">Bấm ảnh để xem lớn → Duyệt / Tạo lại / Sửa vùng.</span><ModelPicker compact /></div>
              <div className="kbb-grid">
                {batch.items.map((it, i) => (
                  <div key={it.sku} className="kbb-line">
                    <div className="kbb-orig">
                      <img src={thumbUrl(it.media_id, 240)} alt={`Ảnh gốc ${it.sku}`} />
                      <small>{it.sku}{it.approved ? " · đã duyệt" : ""}</small>
                    </div>
                    {[0, 1, 2].map((k) => {
                      const o = it.job?.options[k];
                      return (
                        <div key={k} className="kbb-pa">
                          <div className="kbb-pa__h" title={o?.mood_vi || ""}>
                            <b>PA{k + 1}</b> <span>{o?.name_vi || "…"}{o?.main_vi ? ` · ${o.main_vi}` : ""}</span>
                            <span className="kbb-sw__o">{(o?.palette || []).slice(0, 5).map((p, j) => <i key={j} style={{ background: p.hex }} />)}</span>
                          </div>
                          <div className="kbb-pa__imgs">
                            {["gpt", "nb3"].map((base) => {
                              const v = `${base}_${k}`;
                              const vs = it.job?.variants[v];
                              const planned = it.plan.includes(v);
                              const picked = it.approved?.variant === v;
                              return (
                                <button key={v} type="button" className={`kbb-img${picked ? " kbb-img--ok" : ""}`} disabled={!vs?.media_id}
                                  onClick={() => setView({ i, v })} title={vLabel(v)}>
                                  {vs?.media_id ? <img src={thumbUrl(vs.media_id, 320)} alt={vLabel(v)} /> : null}
                                  <span className="kbb-img__tag">{base === "gpt" ? "GPT" : "NB"}{vs?.qa?.score ? ` ${vs.qa.score}/10` : ""}</span>
                                  {vs?.status === "running" && <span className="kbb-img__run"><span className="kb-spin" />{(vs.step || "Đang tạo").slice(0, 40)}</span>}
                                  {!vs && <span className="kbb-img__run">{planned ? "Chờ lượt" : "Không tạo"}</span>}
                                  {vs?.status === "failed" && !vs.media_id && <span className="kbb-img__run kbb-img__err">{(vs.error || "Lỗi").slice(0, 60)}</span>}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
              <div className="kbb-past"><button type="button" className="accounts-btn" onClick={() => { setBatch(null); void api.list().then(setPast); }}>+ Lô mới</button></div>
            </>
          )}
        </div>

        {err && <div className="kb-new__err kb-new__err--box" role="alert">{err}</div>}
        {!batch && (
          <div className="kb-new__foot">
            <span className="kb-new__steps">{rows.length ? `${rows.length} ảnh → ${rows.length} SKU × 6 ảnh` : "Thêm ảnh mẫu để bắt đầu"}</span>
            <div className="kb-btnrow">
              <button type="button" className="accounts-btn" onClick={onClose} disabled={!!busy}>Đóng</button>
              <button type="button" className="page__cta kb-new__go" disabled={!ready || !!busy} onClick={() => void start()}>
                {busy ? <><span className="kb-spin" />{busy}</> : `Bắt đầu phân tích ${rows.length || ""} SKU`}
              </button>
            </div>
          </div>
        )}
      </div>

      {viewed && viewed.vs?.media_id && (
        <div className="kd-ed__bg" onMouseDown={(e) => e.target === e.currentTarget && setView(null)}>
          <div className="kd-ed kbb-view" role="dialog" aria-modal="true" aria-label={`${viewed.it.sku} ${vLabel(view!.v)}`}>
            <div className="kd-ed__h"><b>{viewed.it.sku} · {vLabel(view!.v)}</b>
              <small>{viewed.vs.model}{viewed.vs.qa?.score ? ` · tự chấm ${viewed.vs.qa.score}/10` : ""}</small>
              <button type="button" className="kb-x" aria-label="Đóng" onClick={() => setView(null)}><IconClose size={14} /></button></div>
            <img src={mediaUrl(viewed.vs.media_id)} alt="" className="kbb-view__img" />
            <div className="kb-btnrow">
              <ModelPicker compact />
              <button type="button" className="accounts-btn" disabled={viewed.vs.status === "running"} onClick={() => { void regen(view!.i, view!.v); setView(null); }}>Tạo lại</button>
              <button type="button" className="accounts-btn" disabled={viewed.vs.status === "running"} onClick={() => { setEditing(view); setView(null); }}>Sửa vùng</button>
              <button type="button" className="page__cta kd-btn" disabled={!!busy || !!viewed.it.approved} onClick={() => void approve(view!.i, view!.v)}>
                {viewed.it.approved ? "Đã duyệt" : busy || "Duyệt · tạo thẻ"}
              </button>
            </div>
          </div>
        </div>
      )}
      {editing && batch?.items[editing.i]?.job?.variants[editing.v]?.media_id && (
        <RegionEditor mediaId={batch.items[editing.i].job!.variants[editing.v].media_id!}
          title={`${batch.items[editing.i].sku} · ${vLabel(editing.v)}`} onClose={() => setEditing(null)}
          onSubmit={async (box: Box, req: string) => {
            await themeApi.edit(batch.items[editing.i].job_id!, editing.v as "gpt", box, req, modelParam());
            setBatch(await api.get(batch.id)); setEditing(null);
          }} />
      )}
    </div>
  );
}
