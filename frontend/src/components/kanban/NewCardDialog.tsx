import { useEffect, useMemo, useRef, useState } from "react";
import { IconClose, IconUpload } from "../../canvas/icons";
import { mediaUrl, uploadImageLocal } from "../../api/client";
import { IMAGE_ACCEPT, browserCanPreview, clipboardImages, isImageFile } from "../../lib/imageFiles";
import { kb, type KbCard, type KbCollection, type KbSuggest } from "./api";
import { DesignMode, type DesignChoice } from "./DesignMode";
import { ThemeMode } from "./ThemeMode";
import { ToeMode } from "./ToeMode";

// Popup "Thẻ mới" (Owner 09/12/2026): 1 ảnh móng nền trắng + thông tin SP →
// tạo thẻ và chạy nguyên luồng bộ ảnh SP (3 tay → tay da đen → hộp, bộ ref
// chính thức, Nano Banana 3, xoá ✦). Thẻ tự đi Đang tạo ảnh → Chờ duyệt.
// Owner 09/12: chỉ bắt buộc ảnh. Thả ảnh là AI gợi ý ngay tên / collection /
// mã / dáng vào ô trống (nhãn "AI đoán", sửa tay thì mất nhãn); ô vẫn trống lúc
// bấm Bắt đầu thì server cho AI đoán. Thẻ ghi rõ ô nào do AI đoán.
// Owner 10/12: popup gần full màn; BẮT BUỘC chọn Collection trước (AI dùng collection chọn thiết kế +
// bảng màu), rồi chọn 1 trong 2 mode: "Có sẵn ảnh mẫu" (luồng cũ) / "Tạo ảnh mẫu" (DesignMode.tsx).

const SHAPES: { v: string; t: string }[] = [
  { v: "almond", t: "Almond" }, { v: "square", t: "Square" }, { v: "coffin", t: "Coffin" },
  { v: "stiletto", t: "Stiletto" }, { v: "oval", t: "Oval" }, { v: "round", t: "Round" },
];
const NEW = "__new__";

type AiField = "name" | "collection" | "code" | "shape";
type Mode = "" | "sample" | "design";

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
  const [mode, setMode] = useState<Mode>("");
  // Tạo ảnh mẫu có 2 chế độ (Owner 11/12): A = từ ≤5 ảnh mẫu (cũ), B = redesign theo chủ đề (ThemeMode.tsx)
  const [sub, setSub] = useState<"A" | "B" | "C">("A");
  const [choice, setChoice] = useState<DesignChoice | null>(null);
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

  useEffect(() => () => { if (preview.startsWith("blob:")) URL.revokeObjectURL(preview); }, [preview]);

  // Ctrl+V ảnh vào ô "Ảnh móng nền trắng" (chế độ Có sẵn ảnh mẫu; chế độ Tạo ảnh mẫu tự bắt paste).
  const pickRef = useRef<(f: File | undefined | null) => void>(() => {});
  useEffect(() => {
    if (mode !== "sample") return;
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const f = clipboardImages(e.clipboardData)[0];
      if (!f) return;
      e.preventDefault();
      pickRef.current(f);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [mode]);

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
    // Owner 10/12: the collection is chosen by the user first (required) — the AI never changes it.
    const { name, shape } = live.current;
    const got = new Set<AiField>();
    if (!name.trim() && s.name) { setName(s.name); got.add("name"); }
    if (!shape && s.shape) { setShape(s.shape); got.add("shape"); }
    setAi((old) => new Set([...old, ...got]));
    setAiWhy(s.why);
  }

  pickRef.current = (f) => { void pick(f); };
  async function pick(f: File | undefined | null) {
    if (!f) return;
    if (!isImageFile(f)) { setErr("File không phải ảnh"); return; }
    setErr("");
    setFile(f);
    // HEIC/TIFF: trình duyệt không xem được -> chờ server chuyển JPG rồi hiện.
    setPreview(browserCanPreview(f) ? URL.createObjectURL(f) : "");
    setMediaId("");
    const seq = ++pickSeq.current;
    try {
      setAiBusy(true);
      const up = await uploadImageLocal(f);
      if (seq !== pickSeq.current) return;
      setMediaId(up.media_id);
      if (!browserCanPreview(f)) setPreview(mediaUrl(up.media_id));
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
    file: mode === "design" ? (choice ? "" : "Chọn 1 ảnh kết quả") : file ? "" : "Thêm ảnh móng nền trắng",
    name: nameError(name),
    coll: !coll ? "Chọn collection trước" : coll === NEW ? (!/^[A-Z0-9]{2,10}$/.test(collKey) ? "Mã collection 2–10 ký tự, vd SPR27" : !collName ? "Nhập tên collection" : "") : "",
    code: !code.trim() ? "" : !CODE_RE.test(code.trim().toUpperCase()) ? "Mã dạng XX_COLL_01"
      : codeChecked && codeState && !codeState.ok ? codeState.msg : "",
  }), [mode, choice, file, name, coll, collKey, collName, code, codeChecked, codeState]);
  const valid = Object.values(errors).every((e) => !e);
  const show = (k: keyof typeof errors) => (touched[k] || touched.submit) && errors[k];

  async function start() {
    setTouched((t) => ({ ...t, submit: true }));
    if (!valid || busy) return;
    if (mode === "design") {
      if (!choice) return;
      setErr("");
      try {
        setBusy(!name.trim() || !code.trim() ? "AI đang xem ảnh để điền ô trống…" : "Đang tạo thẻ…");
        const card = await kb.createPhotoset({
          board_id: boardId, name: name.trim(), code: code.trim().toUpperCase(),
          collection_key: collKey, collection_name: collName, shape: choice.shape, white_media_id: choice.mediaId,
          ai_guessed: [], palette: choice.palette, design_job: choice.jobId, design_variant: choice.variant,
          ...(choice.kind === "toe" ? { kind: "toe" as const } : {}),
        });
        onCreated(card);
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
        setBusy("");
      }
      return;
    }
    if (!file) return;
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

  const collOk = !errors.coll;
  const steps = mode === "design" && sub === "C" ? "Nền trắng móng chân → Chờ duyệt"
    : "Nền trắng → Tay nhẫn bạc → Tay nhẫn vàng → Tay cận → Tay da đen → Hộp";
  return (
    <div className="tpl-dialog__backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="tpl-dialog kb-new kb-new--wide" role="dialog" aria-modal="true" aria-labelledby="kb-new-t">
        <div className="kb-new__head">
          <div>
            <h2 id="kb-new-t" className="tpl-dialog__title">Thẻ mới · bộ ảnh sản phẩm</h2>
            <p className="kb-new__sub">Chọn collection → chọn cách làm. Ảnh nền trắng → thumbnail Canva + 3 ảnh tay + tay da đen + hộp, tự chuyển sang Chờ duyệt.</p>
          </div>
          <button type="button" className="kb-x" aria-label="Đóng" onClick={onClose} disabled={!!busy}><IconClose size={14} /></button>
        </div>

        <div className="kb-new__body">
        <div className="kb-new__top">
          <div className="kb-new__form">
            <label className="kb-field">
              <span className="kb-field__l">Collection<span className="kb-req" aria-hidden="true">*</span> <small>(bắt buộc — AI chọn thiết kế + bảng màu theo collection)</small></span>
              <select className="kb-input kb-select" value={coll} aria-invalid={!!show("coll")} disabled={!!busy} onChange={(e) => { setColl(e.target.value); setCodeTouched(false); unAi("collection"); unAi("code"); }}>
                <option value="">— Chọn collection —</option>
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

          </div>
          <div className="kb-mode" role="group" aria-label="Cách làm">
            <button type="button" aria-pressed={mode === "sample"} disabled={!collOk || !!busy} onClick={() => setMode("sample")}>
              <b>Có sẵn ảnh mẫu</b><small>1 ảnh khay nền trắng 2 hàng × 5 móng → chạy bộ ảnh SP</small>
            </button>
            <button type="button" aria-pressed={mode === "design"} disabled={!collOk || !!busy} onClick={() => setMode("design")}>
              <b>Tạo ảnh mẫu</b><small>3 chế độ: A · từ ≤5 ảnh móng (3 bản) · B · redesign theo chủ đề (2 bản) · C · móng chân matching (2 bản)</small>
            </button>
          </div>
        </div>

        {!collOk || !mode ? (
          <div className="kb-new__gate">{!collOk ? "Chọn collection trước — AI dựa vào collection để chọn thiết kế và bảng màu." : "Chọn 1 trong 2 cách: Có sẵn ảnh mẫu hoặc Tạo ảnh mẫu."}</div>
        ) : mode === "sample" ? (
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
            <input ref={fileRef} type="file" accept={IMAGE_ACCEPT} hidden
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
        ) : (
          <>
            <div className="kb-mode kd-submode" role="group" aria-label="Chế độ tạo ảnh mẫu">
              <button type="button" aria-pressed={sub === "A"} disabled={!!busy} onClick={() => { setSub("A"); setChoice(null); }}>
                <b>A · Từ ảnh mẫu</b><small>≤5 ảnh móng → AI điền form → 3 bản nền trắng (Nano Banana 3 · ChatGPT · Clawzy)</small>
              </button>
              <button type="button" aria-pressed={sub === "B"} disabled={!!busy} onClick={() => { setSub("B"); setChoice(null); }}>
                <b>B · Redesign theo chủ đề</b><small>1 ảnh 5 móng + chủ đề/màu + form móng → giữ bố cục, đổi màu &amp; hoạ tiết → 2 bản (ChatGPT · Nano Banana 3)</small>
              </button>
              <button type="button" aria-pressed={sub === "C"} disabled={!!busy} onClick={() => { setSub("C"); setChoice(null); }}>
                <b>C · Móng chân matching</b><small>Ảnh tay nền trắng → bộ móng chân matching (ngón cái chép đúng móng cái tay, 4 ngón trơn) → 1 bản ChatGPT</small>
              </button>
            </div>
            {sub === "A"
              ? <DesignMode key="A" collection={{ key: collKey, name: collName }} disabled={!!busy} onChoice={setChoice} />
              : sub === "B"
                ? <ThemeMode key="B" collection={{ key: collKey, name: collName }} disabled={!!busy} onChoice={setChoice} />
                : <ToeMode key="C" collection={{ key: collKey, name: collName }} disabled={!!busy} onChoice={setChoice} />}
            <div className="kb-new__grid kb-new__grid--d">
              <div className="kb-new__form">
            <label className="kb-field">
              <span className="kb-field__l">Tên sản phẩm <small>(tối đa 2 từ tiếng Anh)</small>{ai.has("name") && <AiTag />}</span>
              <input className="kb-input" value={name} placeholder="Để trống: AI đặt tên" autoComplete="off"
                onChange={(e) => { setName(e.target.value); unAi("name"); }} onBlur={() => setTouched((t) => ({ ...t, name: true }))}
                aria-invalid={!!show("name")} />
              {show("name") && <span className="kb-new__err">{errors.name}</span>}
            </label>

              </div>
              <div className="kb-new__form">
                <label className="kb-field">
                  <span className="kb-field__l">Mã SP <small>(mã kế tiếp)</small></span>
                  <input className="kb-input kb-new__code" value={code} placeholder="Để trống: mã kế tiếp"
                    onChange={(e) => { setCode(e.target.value.toUpperCase()); setCodeTouched(true); }}
                    onBlur={() => setTouched((t) => ({ ...t, code: true }))} aria-invalid={!!show("code")} />
                  {errors.code ? <span className="kb-new__err" role="alert">{errors.code}</span>
                    : codeChecked && codeState?.msg ? <span className="kb-new__hint">{codeState.msg}</span> : null}
                </label>
              </div>
            </div>
          </>
        )}
        </div>

        {err && <div className="kb-new__err kb-new__err--box" role="alert">{err}</div>}

        <div className="kb-new__foot">
          <span className="kb-new__steps">{mode === "design"
            ? (choice ? `Đã chọn ảnh ${choice.variant === "nb3" ? "Nano Banana 3" : choice.variant === "gpt" ? "ChatGPT" : choice.variant === "clawzy" ? "Clawzy" : "Clawzy làm thật hơn"} → ${steps}` : "Chọn 1 ảnh kết quả để làm ảnh nền trắng")
            : steps}</span>
          <div className="kb-btnrow">
            <button type="button" className="accounts-btn" onClick={onClose} disabled={!!busy}>Huỷ</button>
            <button type="button" className="page__cta kb-new__go" onClick={() => void start()}
              disabled={!!busy || !collOk || !mode || (mode === "sample" ? !file : !choice) || (CODE_RE.test(code.trim().toUpperCase()) && !codeChecked) || (codeChecked && codeState?.ok === false)}>
              {busy ? <><span className="kb-spin" aria-hidden="true" />{busy}</> : mode === "design" ? "Tạo thẻ" : "Bắt đầu"}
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
