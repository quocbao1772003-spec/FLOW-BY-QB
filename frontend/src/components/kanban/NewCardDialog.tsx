import { useEffect, useMemo, useRef, useState } from "react";
import { IconClose, IconUpload } from "../../canvas/icons";
import { uploadImageLocal } from "../../api/client";
import { kb, type KbCard, type KbCollection, type KbSuggest } from "./api";

// Popup "Thẻ mới" (Owner 09/12/2026): 1 ảnh móng nền trắng + thông tin SP →
// tạo thẻ và chạy nguyên luồng bộ ảnh SP (3 tay → tay da đen → hộp, bộ ref
// chính thức, Nano Banana 3, xoá ✦). Thẻ tự đi Đang tạo ảnh → Chờ duyệt.
// Owner 09/12: chỉ bắt buộc ảnh. Thả ảnh là AI gợi ý ngay tên / collection /
// mã / dáng vào ô trống (nhãn "AI đoán", sửa tay thì mất nhãn); ô vẫn trống lúc
// bấm Bắt đầu thì server cho AI đoán. Thẻ ghi rõ ô nào do AI đoán.

const SHAPES: { v: string; t: string }[] = [
  { v: "almond", t: "Almond" }, { v: "square", t: "Square" }, { v: "coffin", t: "Coffin" },
  { v: "stiletto", t: "Stiletto" }, { v: "oval", t: "Oval" }, { v: "round", t: "Round" },
];
const NEW = "__new__";

type AiField = "name" | "collection" | "code" | "shape";

function nameError(n: string): string {
  const s = n.trim();
  if (!s) return "";
  if (s.split(/\s+/).length > 2) return "Tối đa 2 từ tiếng Anh";
  if (!/^[A-Za-z][A-Za-z' -]*$/.test(s)) return "Chỉ chữ cái tiếng Anh, không dấu";
  if (/\b(cat-?eye|polka|french|3d|chrome)\b/i.test(s)) return "Không dùng từ kỹ thuật (Cat-Eye/Polka/French/3D)";
  return "";
}
const CODE_RE = /^[A-Z]{2,4}_[A-Z0-9]{2,10}_\d{1,3}$/;

export function NewCardDialog({ boardId, boardName, onClose, onCreated }: {
  boardId: number; boardName: string; onClose(): void; onCreated(c: KbCard): void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [over, setOver] = useState(false);
  const [name, setName] = useState("");
  const [colls, setColls] = useState<KbCollection[]>([]);
  const [coll, setColl] = useState("");
  const [newKey, setNewKey] = useState("");
  const [newName, setNewName] = useState("");
  const [code, setCode] = useState("");
  const [codeTouched, setCodeTouched] = useState(false);
  const [shape, setShape] = useState("");
  const [mediaId, setMediaId] = useState("");
  const [ai, setAi] = useState<Set<AiField>>(new Set());
  const [aiBusy, setAiBusy] = useState(false);
  const [aiWhy, setAiWhy] = useState("");
  const pickSeq = useRef(0);
  const unAi = (f: AiField) => setAi((s) => { if (!s.has(f)) return s; const n = new Set(s); n.delete(f); return n; });
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    kb.collections().then((r) => {
      setColls(r.collections);
      // Default: the collection the current board's cards already use.
      // Empty by default (initial state): AI picks the collection unless the user chooses one.
      // Never reset coll here: this refetch can land after the AI already filled it.
    }).catch(() => {});
  }, [boardName]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [busy, onClose]);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const cur = colls.find((c) => c.key === coll);
  const prefix = cur?.prefix ?? colls[0]?.prefix ?? "QB";
  const collKey = coll === NEW ? newKey.trim().toUpperCase() : coll;
  const collName = coll === NEW ? newName.trim() : cur?.name ?? "";

  // Suggest the next code of the chosen collection unless the user typed one.
  useEffect(() => {
    if (codeTouched) return;
    if (cur) { setCode(cur.next_code); return; }
    if (coll === NEW && /^[A-Z0-9]{2,10}$/.test(collKey)) {
      const t = window.setTimeout(() => {
        kb.nextCode(prefix, collKey).then((r) => setCode(r.code)).catch(() => {});
      }, 250);
      return () => window.clearTimeout(t);
    }
    if (!ai.has("code")) setCode("");
  }, [cur, coll, collKey, prefix, codeTouched]); // eslint-disable-line react-hooks/exhaustive-deps

  // Live check: the code must not be a Kanban card or a live Shopify SKU.
  const [codeState, setCodeState] = useState<{ code: string; msg: string; ok: boolean } | null>(null);
  useEffect(() => {
    const c = code.trim().toUpperCase();
    setCodeState(null);
    if (!CODE_RE.test(c)) return;
    let live = true;
    const t = window.setTimeout(() => {
      kb.codeCheck(c).then((r) => {
        if (!live) return;
        if (r.used) setCodeState({ code: c, ok: false, msg: `Mã đã dùng: ${r.where.join("; ")}` });
        else if (r.shopify === null) setCodeState({ code: c, ok: true, msg: "Chưa kiểm được Shopify — kiểm lại khi bấm Bắt đầu" });
        else setCodeState({ code: c, ok: true, msg: "" });
      }).catch(() => { if (live) setCodeState({ code: c, ok: true, msg: "" }); });
    }, 300);
    return () => { live = false; window.clearTimeout(t); };
  }, [code]);
  const codeChecked = codeState?.code === code.trim().toUpperCase();

  // Latest values for the async AI fill (the user may type while the AI looks).
  const live = useRef({ name, coll, code, shape, colls });
  live.current = { name, coll, code, shape, colls };

  function applySuggest(s: KbSuggest) {
    const { name, coll, code, shape, colls } = live.current;
    const got = new Set<AiField>();
    if (!name.trim() && s.name) { setName(s.name); got.add("name"); }
    if (!coll && s.collection_key) {
      const known = colls.find((c) => c.key === s.collection_key);
      if (known) setColl(known.key);
      else { setColl(NEW); setNewKey(s.collection_key); setNewName(s.collection_name); }
      got.add("collection");
      if (!code.trim() && s.code) { setCode(s.code); setCodeTouched(true); got.add("code"); }
    }
    if (!shape && s.shape) { setShape(s.shape); got.add("shape"); }
    setAi((old) => new Set([...old, ...got]));
    setAiWhy(s.why);
  }

  async function pick(f: File | undefined | null) {
    if (!f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { setErr("Ảnh phải là JPG, PNG hoặc WEBP"); return; }
    setErr("");
    setFile(f);
    setPreview(URL.createObjectURL(f));
    setMediaId("");
    const seq = ++pickSeq.current;
    try {
      setAiBusy(true);
      const up = await uploadImageLocal(f);
      if (seq !== pickSeq.current) return;
      setMediaId(up.media_id);
      const s = await kb.suggest(up.media_id);
      if (seq !== pickSeq.current) return;
      applySuggest(s);
    } catch {
      /* gợi ý là phụ: lỗi thì vẫn cho nhập tay / để trống */
    } finally {
      if (seq === pickSeq.current) setAiBusy(false);
    }
  }

  const errors = useMemo(() => ({
    file: file ? "" : "Thêm ảnh móng nền trắng",
    name: nameError(name),
    coll: coll === NEW ? (!/^[A-Z0-9]{2,10}$/.test(collKey) ? "Mã collection 2–10 ký tự, vd SPR27" : !collName ? "Nhập tên collection" : "") : "",
    code: !code.trim() ? "" : !CODE_RE.test(code.trim().toUpperCase()) ? "Mã dạng XX_COLL_01"
      : codeChecked && codeState && !codeState.ok ? codeState.msg : "",
  }), [file, name, coll, collKey, collName, code, codeChecked, codeState]);
  const valid = Object.values(errors).every((e) => !e);
  const show = (k: keyof typeof errors) => (touched[k] || touched.submit) && errors[k];

  async function start() {
    setTouched((t) => ({ ...t, submit: true }));
    if (!valid || !file || busy) return;
    setErr("");
    try {
      let mid = mediaId;
      if (!mid) {
        setBusy("Đang tải ảnh lên…");
        mid = (await uploadImageLocal(file)).media_id;
      }
      const blanks = !name.trim() || !collKey || !code.trim() || !shape;
      setBusy(blanks ? "AI đang xem ảnh để điền ô trống…" : "Đang tạo thẻ…");
      const card = await kb.createPhotoset({
        board_id: boardId, name: name.trim(), code: code.trim().toUpperCase(),
        collection_key: collKey, collection_name: collName, shape, white_media_id: mid,
        ai_guessed: [...ai],
      });
      onCreated(card);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy("");
    }
  }

  return (
    <div className="tpl-dialog__backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="tpl-dialog kb-new" role="dialog" aria-modal="true" aria-labelledby="kb-new-t">
        <div className="kb-new__head">
          <div>
            <h2 id="kb-new-t" className="tpl-dialog__title">Thẻ mới · bộ ảnh sản phẩm</h2>
            <p className="kb-new__sub">Ảnh nền trắng → thumbnail Canva + 3 ảnh tay + tay da đen + hộp, tự chuyển sang Chờ duyệt. Chỉ bắt buộc ảnh — ô trống AI tự đoán.</p>
          </div>
          <button type="button" className="kb-x" aria-label="Đóng" onClick={onClose} disabled={!!busy}><IconClose size={14} /></button>
        </div>

        <div className="kb-new__grid">
          <div className="kb-new__left">
            <span className="kb-field__l" id="kb-new-img">Ảnh móng nền trắng</span>
            <button
              type="button"
              aria-labelledby="kb-new-img"
              className={`kb-drop${over ? " kb-drop--over" : ""}${preview ? " kb-drop--has" : ""}${show("file") ? " kb-drop--err" : ""}`}
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setOver(true); }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => { e.preventDefault(); setOver(false); void pick(e.dataTransfer.files?.[0]); }}
              disabled={!!busy}
            >
              {preview ? (
                <>
                  <img src={preview} alt="Ảnh móng đã chọn" />
                  <span className="kb-drop__chg">Đổi ảnh</span>
                </>
              ) : (
                <span className="kb-drop__empty">
                  <IconUpload size={22} />
                  <b>Kéo thả ảnh vào đây</b>
                  <small>hoặc bấm để chọn · 1 ảnh khay 2 hàng × 5 móng, đầu nhọn hướng xuống</small>
                </span>
              )}
            </button>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" hidden
              onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
            {show("file") && <span className="kb-new__err">{errors.file}</span>}
            {aiBusy && <span className="kb-new__hint"><span className="kb-spin" aria-hidden="true" /> AI đang xem ảnh để gợi ý…</span>}
            {!aiBusy && aiWhy && ai.size > 0 && <span className="kb-new__hint">AI: {aiWhy}</span>}
          </div>

          <div className="kb-new__form">
            <label className="kb-field">
              <span className="kb-field__l">Tên sản phẩm <small>(tối đa 2 từ tiếng Anh)</small>{ai.has("name") && <AiTag />}</span>
              <input className="kb-input" value={name} placeholder="Để trống: AI đặt tên" autoComplete="off"
                onChange={(e) => { setName(e.target.value); unAi("name"); }} onBlur={() => setTouched((t) => ({ ...t, name: true }))}
                aria-invalid={!!show("name")} />
              {show("name") && <span className="kb-new__err">{errors.name}</span>}
            </label>

            <label className="kb-field">
              <span className="kb-field__l">Collection{ai.has("collection") && <AiTag />}</span>
              <select className="kb-input kb-select" value={coll} onChange={(e) => { setColl(e.target.value); setCodeTouched(false); unAi("collection"); unAi("code"); }}>
                <option value="">— Để trống: AI chọn theo ảnh —</option>
                {colls.map((c) => (
                  <option key={c.key} value={c.key}>{c.name ? `${c.name} · ${c.key}` : c.key}</option>
                ))}
                <option value={NEW}>+ Collection mới…</option>
              </select>
            </label>
            {coll === NEW && (
              <div className="kb-new__row">
                <label className="kb-field">
                  <span className="kb-field__l">Mã collection</span>
                  <input className="kb-input" value={newKey} placeholder="SPR27" maxLength={10}
                    onChange={(e) => { setNewKey(e.target.value.toUpperCase()); unAi("collection"); }} onBlur={() => setTouched((t) => ({ ...t, coll: true }))} />
                </label>
                <label className="kb-field">
                  <span className="kb-field__l">Tên collection</span>
                  <input className="kb-input" value={newName} placeholder="Spring 2027"
                    onChange={(e) => { setNewName(e.target.value); unAi("collection"); }} onBlur={() => setTouched((t) => ({ ...t, coll: true }))} />
                </label>
              </div>
            )}
            {show("coll") && <span className="kb-new__err">{errors.coll}</span>}

            <div className="kb-new__row">
              <label className="kb-field">
                <span className="kb-field__l">Mã SP <small>(mã kế tiếp)</small>{ai.has("code") && <AiTag />}</span>
                <input className="kb-input kb-new__code" value={code} placeholder="Để trống: mã kế tiếp"
                  onChange={(e) => { setCode(e.target.value.toUpperCase()); setCodeTouched(true); unAi("code"); }}
                  onBlur={() => setTouched((t) => ({ ...t, code: true }))} aria-invalid={!!show("code")} />
                {(show("code") || (codeChecked && codeState && !codeState.ok)) && errors.code
                  ? <span className="kb-new__err" role="alert">{errors.code}</span>
                  : codeChecked && codeState?.msg ? <span className="kb-new__hint">{codeState.msg}</span>
                  : CODE_RE.test(code.trim().toUpperCase()) && !codeChecked ? <span className="kb-new__hint">Đang kiểm mã trên Kanban + Shopify…</span>
                  : null}
              </label>
              <label className="kb-field">
                <span className="kb-field__l">Dáng móng{ai.has("shape") && <AiTag />}</span>
                <select className="kb-input kb-select" value={shape} onChange={(e) => { setShape(e.target.value); unAi("shape"); }}>
                  <option value="">— AI nhìn ảnh —</option>
                  {SHAPES.map((s) => <option key={s.v} value={s.v}>{s.t}</option>)}
                </select>
              </label>
            </div>
            {shape && shape !== "almond" && (
              <p className="kb-new__hint">Bộ ảnh tay tham chiếu chính thức là dáng Almond. Dáng {SHAPES.find((s) => s.v === shape)?.t}: AI đổi dáng trên ref, cần soi kỹ khi duyệt.</p>
            )}
            <p className="kb-new__hint">Mã SP cũng là SKU Shopify — gợi ý đã bỏ qua mã có trên Kanban và Shopify.</p>
          </div>
        </div>

        {err && <div className="kb-new__err kb-new__err--box" role="alert">{err}</div>}

        <div className="kb-new__foot">
          <span className="kb-new__steps">Nền trắng → Tay nhẫn bạc → Tay nhẫn vàng → Tay cận → Tay da đen → Hộp</span>
          <div className="kb-btnrow">
            <button type="button" className="accounts-btn" onClick={onClose} disabled={!!busy}>Huỷ</button>
            <button type="button" className="page__cta kb-new__go" onClick={() => void start()}
              disabled={!!busy || !file || (CODE_RE.test(code.trim().toUpperCase()) && !codeChecked) || (codeChecked && codeState?.ok === false)}>
              {busy ? <><span className="kb-spin" aria-hidden="true" />{busy}</> : "Bắt đầu"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function AiTag() {
  return <span className="kb-ai-tag" title="AI đoán từ ảnh — sửa tay thì mất nhãn">AI đoán</span>;
}
