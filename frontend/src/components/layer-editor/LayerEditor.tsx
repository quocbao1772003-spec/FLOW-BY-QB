import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Moveable from "moveable";
import { AsIcon } from "../ads-scale/AsIcon";
import { uploadImageLocal, mediaUrl } from "../../api/client";
import { dlApi, dlImg, type DlCard } from "../design-library/api";
import { fileUrl, leApi, urlToBase64, blobToDataUrl, type LayerAspect, type LayerJob } from "./api";
import {
  BRAND_FONTS, PALETTES, addImage, addPriceTag, addShape, addText, applyPalette, autoLockBackgrounds, docColors,
  ensureFont, fontsInDoc, getXf, inlineUses, layerEls, layerInfos, parseSvg, refreshBox, renderPng, replaceColor,
  rewriteAssets, setXf, standaloneSvg, viewBox, wrapLayers, ungroup, canUngroup, type LayerInfo,
} from "./svgdoc";
import "./layer-editor.css";
import { IMAGE_ACCEPT } from "../../lib/imageFiles";

export interface LayerEditorOpen { src?: string; title?: string; jobId?: string; boardId?: number }
const EVT = "fb:layer-editor";

/** Open the editor from anywhere (Ads clone / Ads scale result images). */
export function openLayerEditor(o: LayerEditorOpen) {
  window.dispatchEvent(new CustomEvent<LayerEditorOpen>(EVT, { detail: o }));
}

/** Mounted once in App: listens for openLayerEditor() calls. */
export function LayerEditorHost() {
  const [o, setO] = useState<LayerEditorOpen | null>(null);
  useEffect(() => {
    const h = (e: Event) => setO((e as CustomEvent<LayerEditorOpen>).detail || {});
    window.addEventListener(EVT, h);
    return () => window.removeEventListener(EVT, h);
  }, []);
  if (!o) return null;
  return createPortal(<LayerEditor {...o} onClose={() => { setO(null); window.dispatchEvent(new Event("fb:layer-editor-closed")); }} />, document.body);
}

/** Small "Chỉnh sửa" button for result images. */
export function EditLayersButton({ src, title, className, compact }: { src: string; title?: string; className?: string; compact?: boolean }) {
  return (
    <button type="button" className={className || "as-btn"} onClick={(e) => { e.stopPropagation(); openLayerEditor({ src, title }); }}
      aria-label="Chỉnh sửa theo lớp" title="Tách lớp + sửa như Canva">
      <AsIcon n="layers" />{!compact && <span className="as-lbx__lbl">Chỉnh sửa</span>}
    </button>
  );
}

type Tab = "edit" | "tpl" | "el" | "text" | "up" | "layers";
const TABS: { k: Tab; label: string; icon: string }[] = [
  { k: "tpl", label: "Mẫu", icon: "palette" },
  { k: "el", label: "Thành phần", icon: "grid" },
  { k: "text", label: "Văn bản", icon: "edit" },
  { k: "up", label: "Tải lên", icon: "upload" },
  { k: "layers", label: "Lớp", icon: "layers" },
];
const SIZES = [
  { k: "4:5", w: 1080, h: 1350, label: "Feed 1080×1350" },
  { k: "1:1", w: 1080, h: 1080, label: "Vuông 1080×1080" },
] as const;

const elapsed = (t?: number) => (t ? Math.max(0, Math.round(Date.now() / 1000 - t)) : 0);

function LayerEditor({ src, title, jobId: initialJob, boardId, onClose }: LayerEditorOpen & { onClose(): void }) {
  const [job, setJob] = useState<LayerJob | null>(null);
  const [aspect, setAspect] = useState<LayerAspect>("4:5");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [recent, setRecent] = useState<LayerJob[]>([]);
  const [ready, setReady] = useState(false);
  const [, tick] = useState(0);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !ready) onClose(); };
    window.addEventListener("keydown", k);
    const ov = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = ov; };
  }, [onClose, ready]);

  useEffect(() => { leApi.list(12).then((r) => setRecent(r.items)).catch(() => {}); }, []);
  useEffect(() => { if (initialJob) leApi.get(initialJob).then(setJob).catch((e) => setErr(String(e.message || e))); }, [initialJob]);

  // poll while running
  useEffect(() => {
    if (!job || job.status === "done" || job.status === "failed") return;
    const t = setInterval(() => { leApi.get(job.id).then(setJob).catch(() => {}); tick((x) => x + 1); }, 3000);
    return () => clearInterval(t);
  }, [job]);

  const start = async (asp: LayerAspect = aspect) => {
    setErr(""); setBusy("Đang gửi ảnh…");
    try {
      if (!src) throw new Error("Chưa có ảnh nguồn");
      const b64 = await urlToBase64(src);
      const j = await leApi.create({ aspect: asp, image_b64: b64, title: title || "", board_id: boardId });
      setJob(j);
    } catch (e: any) { setErr(String(e?.message || e)); }
    setBusy("");
  };

  if (job?.status === "done") {
    return <Editor job={job} src={src} onClose={onClose} onReady={() => setReady(true)}
      onRegenerate={async (asp) => { setJob(null); setReady(false); setAspect(asp); await start(asp); }} />;
  }

  const running = job && (job.status === "queued" || job.status === "running");
  return (
    <div className="le-root le-setup" role="dialog" aria-modal="true" aria-label="Tách lớp ảnh quảng cáo">
      <div className="le-top">
        <button type="button" className="le-ibtn" onClick={onClose} aria-label="Đóng"><AsIcon n="x" /></button>
        <b className="le-top__t">Chỉnh sửa theo lớp{title ? ` · ${title}` : ""}</b>
      </div>
      <div className="le-setup__body">
        <div className="le-setup__img">{src ? <img src={src} alt="Ảnh gốc" /> : <p>Không có ảnh nguồn.</p>}</div>
        <div className="le-setup__side">
          <h3>Nano Banana 3 tách ảnh thành SVG nhiều lớp</h3>
          <p className="le-muted">Chữ thành chữ sửa được (font, cỡ, màu), hình/ảnh thành từng lớp kéo-thả. Mất ~1–2 phút và tốn credit Flow (ghi lại mỗi lần).</p>
          <div className="le-field">
            <span className="le-lbl">Tỉ lệ dựng</span>
            <div className="le-seg" role="radiogroup" aria-label="Tỉ lệ">
              {(["4:5", "1:1"] as LayerAspect[]).map((a) => (
                <button key={a} type="button" role="radio" aria-checked={aspect === a} className={aspect === a ? "is-on" : ""} onClick={() => setAspect(a)}>
                  {a === "4:5" ? "4:5 · 1080×1350" : "1:1 · 1080×1080"}
                </button>
              ))}
            </div>
          </div>
          {running ? (
            <div className="le-run" aria-live="polite">
              <span className="le-spin" aria-hidden="true" />
              <div><b>{job!.step}</b><span className="le-muted">{elapsed(job!.created_at)} giây</span></div>
            </div>
          ) : (
            <button type="button" className="le-btn le-btn--pri le-btn--blk" disabled={!!busy || !src} onClick={() => start()}>
              <AsIcon n="layers" />{busy || "Tách lớp + SVG"}
            </button>
          )}
          {job?.status === "failed" && <div className="le-err">{job.error || job.step}</div>}
          {err && <div className="le-err">{err}</div>}
          {recent.filter((r) => r.status === "done").length > 0 && (
            <div className="le-field">
              <span className="le-lbl">Bản đã tách gần đây</span>
              <div className="le-recent">
                {recent.filter((r) => r.status === "done").map((r) => (
                  <button key={r.id} type="button" className="le-recent__i" onClick={() => setJob(r)} title={r.title || r.id}>
                    <img src={fileUrl(r.id, "preview.png")} alt="" loading="lazy" onError={(e) => { (e.target as HTMLImageElement).style.visibility = "hidden"; }} />
                    <span>{r.aspect}{r.credits_used != null ? ` · ${r.credits_used} cr` : ""}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
function Editor({ job, src, onClose, onReady, onRegenerate }: { job: LayerJob; src?: string; onClose(): void; onReady(): void; onRegenerate(a: LayerAspect): void }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const proxyRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const mvRef = useRef<Moveable | null>(null);
  const kRef = useRef(1);
  const selRef = useRef<string | null>(null);
  const undoRef = useRef<string[]>([]);
  const redoRef = useRef<string[]>([]);
  const commitT = useRef<number | undefined>(undefined);
  const [vb, setVb] = useState({ w: 1080, h: 1350 });
  const [k, setK] = useState(1);
  const [ver, setVer] = useState(0);
  const [sel, setSel] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("tpl");
  const [sheet, setSheet] = useState(true);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState("");
  const [size, setSize] = useState<"4:5" | "1:1">(job.aspect === "1:1" ? "1:1" : "4:5");
  const [showSrc, setShowSrc] = useState(false);
  const bump = () => setVer((v) => v + 1);

  // ── load ──
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const text = await leApi.svg(job.id);
        if (dead) return;
        const svg = parseSvg(text);
        rewriteAssets(svg, (n) => fileUrl(job.id, n));
        inlineUses(svg);
        svg.removeAttribute("width"); svg.removeAttribute("height");
        svg.setAttribute("class", "le-svg");
        svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
        wrapLayers(svg);
        fontsInDoc(svg).forEach((f) => ensureFont(null, f));
        const board = boardRef.current!;
        board.insertBefore(svg, board.firstChild);
        svgRef.current = svg;
        setVb(viewBox(svg));
        autoLockBackgrounds(svg);
        undoRef.current = [svg.innerHTML];
        setLoading(false); onReady(); bump();
      } catch (e: any) { setErr(String(e?.message || e)); setLoading(false); }
    })();
    return () => { dead = true; svgRef.current?.remove(); svgRef.current = null; };
  }, [job.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── fit to stage ──
  useLayoutEffect(() => {
    const st = stageRef.current;
    if (!st) return;
    const fit = () => {
      const pad = window.innerWidth < 768 ? 16 : 40;
      const nk = Math.max(0.05, Math.min((st.clientWidth - pad) / vb.w, (st.clientHeight - pad) / vb.h));
      kRef.current = nk; setK(nk);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(st);
    return () => ro.disconnect();
  }, [vb.w, vb.h]);

  const layerEl = useCallback((id: string | null) => (id && svgRef.current ? (svgRef.current.querySelector(`:scope > g[data-le="${id}"]`) as SVGGElement | null) : null), []);

  // ── proxy + moveable ──
  const placeProxy = useCallback(() => {
    const p = proxyRef.current, g = layerEl(selRef.current);
    if (!p) return;
    if (!g || g.getAttribute("display") === "none") { p.style.display = "none"; mvRef.current?.setState({ target: null }); return; }
    const xf = getXf(g), kk = kRef.current;
    const w = Math.max(8, xf.bw * Math.abs(xf.sx) * kk), h = Math.max(8, xf.bh * Math.abs(xf.sy) * kk);
    p.style.display = "block";
    p.style.width = `${w}px`; p.style.height = `${h}px`;
    p.style.left = `${(xf.cx + xf.x) * kk - w / 2}px`; p.style.top = `${(xf.cy + xf.y) * kk - h / 2}px`;
    p.style.transform = `rotate(${xf.r}deg)`;
    const mv = mvRef.current;
    if (mv) {
      const kind = layerInfos(svgRef.current!).find((l) => l.id === selRef.current)?.kind;
      mv.keepRatio = kind === "image" || kind === "text" || kind === "group";
      if (mv.target !== p) mv.target = p; else mv.updateRect();
    }
  }, [layerEl]);

  const commit = useCallback((now = false) => {
    window.clearTimeout(commitT.current);
    const run = () => {
      const s = svgRef.current?.innerHTML;
      if (s == null) return;
      const u = undoRef.current;
      if (u[u.length - 1] !== s) { u.push(s); if (u.length > 80) u.shift(); redoRef.current = []; }
      bump();
    };
    if (now) run(); else commitT.current = window.setTimeout(run, 500);
  }, []);

  const select = useCallback((id: string | null) => {
    selRef.current = id; setSel(id);
    if (id) { setTab("edit"); setSheet(true); }
    placeProxy();
  }, [placeProxy]);

  useEffect(() => {
    const board = boardRef.current, p = proxyRef.current;
    if (!board || !p || loading) return;
    const mv = new Moveable(board, {
      target: null, draggable: true, resizable: true, rotatable: true, keepRatio: true, origin: false,
      throttleDrag: 0, throttleResize: 0, throttleRotate: 0, renderDirections: ["nw", "ne", "sw", "se", "n", "s", "e", "w"],
      rotationPosition: "top", padding: { left: 0, right: 0, top: 0, bottom: 0 }, className: "le-mv",
    });
    mvRef.current = mv;
    const apply = () => {
      const g = layerEl(selRef.current);
      if (!g) return;
      const kk = kRef.current, xf = getXf(g);
      const w = p.offsetWidth, h = p.offsetHeight, l = parseFloat(p.style.left), t = parseFloat(p.style.top);
      const m = /rotate\(([-\d.e]+)deg\)/.exec(p.style.transform);
      setXf(g, {
        x: (l + w / 2) / kk - xf.cx, y: (t + h / 2) / kk - xf.cy,
        sx: Math.sign(xf.sx || 1) * (w / kk / xf.bw), sy: Math.sign(xf.sy || 1) * (h / kk / xf.bh),
        r: m ? Number(m[1]) : 0,
      });
    };
    mv.on("drag", (e) => { p.style.left = `${e.left}px`; p.style.top = `${e.top}px`; apply(); });
    mv.on("resize", (e) => {
      p.style.width = `${e.width}px`; p.style.height = `${e.height}px`;
      p.style.left = `${e.drag.left}px`; p.style.top = `${e.drag.top}px`; apply();
    });
    mv.on("rotate", (e) => { const m = /rotate\(([-\d.e]+)deg\)/.exec(e.transform); p.style.transform = `rotate(${m ? m[1] : 0}deg)`; apply(); });
    const end = () => { commit(true); };
    mv.on("dragEnd", end); mv.on("resizeEnd", end); mv.on("rotateEnd", end);
    return () => { mv.destroy(); mvRef.current = null; };
  }, [loading, layerEl, commit]);

  useEffect(() => { placeProxy(); }, [k, ver, placeProxy]);

  // ── pointer selection ──
  /** First press on an unselected layer: select it and drag it right away (own pointer tracking). */
  const startDrag = (e: React.PointerEvent, g: SVGGElement) => {
    const x0 = e.clientX, y0 = e.clientY, xf0 = getXf(g);
    let moved = false;
    const mvh = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / kRef.current, dy = (ev.clientY - y0) / kRef.current;
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return;
      moved = true;
      setXf(g, { x: xf0.x + dx, y: xf0.y + dy });
      placeProxy();
    };
    const up = () => {
      window.removeEventListener("pointermove", mvh); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
      if (moved) commit(true);
    };
    window.addEventListener("pointermove", mvh); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
  };
  /** Unlocked layers under the pointer; the one whose hit shape is smallest wins (like Canva). */
  const hitsAt = (x: number, y: number) => {
    const out: { g: SVGGElement; area: number }[] = [];
    for (const el of document.elementsFromPoint(x, y)) {
      if (!svgRef.current?.contains(el) || el === svgRef.current) continue;
      const g = el.closest("g[data-le]") as SVGGElement | null;
      if (!g || g.getAttribute("data-lock") === "1") continue;
      const r = el.getBoundingClientRect();
      out.push({ g, area: Math.max(1, r.width * r.height) });
    }
    return out;
  };
  const layerAt = (x: number, y: number): SVGGElement | null => {
    const h = hitsAt(x, y);
    if (!h.length) return null;
    h.sort((a, b) => a.area - b.area);
    return h[0].g;
  };
  /** Click inside the selection box: keep dragging it when the point is on its own paint,
   *  otherwise pick the layer that is actually under the pointer. */
  const onPointerDownCapture = (e: React.PointerEvent) => {
    if (e.target !== proxyRef.current) return;
    const h = hitsAt(e.clientX, e.clientY);
    if (!h.length || h.some((x) => x.g.getAttribute("data-le") === selRef.current)) return;   // Moveable drags the selection
    h.sort((a, b) => a.area - b.area);
    const id = h[0].g.getAttribute("data-le");
    if (!id) return;
    e.stopPropagation(); e.preventDefault();
    select(id);
    startDrag(e, h[0].g);
  };
  const onPointerDown = (e: React.PointerEvent) => {
    const t = e.target as Element;
    if (t.closest(".le-mv") || t === proxyRef.current) return;
    // topmost unlocked layer under the pointer (full-frame locked plates above it don't block the click)
    const g = layerAt(e.clientX, e.clientY);
    if (!g) { select(null); return; }
    const id = g.getAttribute("data-le")!;
    select(id);
    startDrag(e, g);
  };
  const onDblClick = (e: React.MouseEvent) => {
    const hit = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.tagName.toLowerCase() === "text" || el.closest?.("text"));
    const t = hit ? (hit.closest("text") as Element) : null;
    if (t) { setTab("edit"); setSheet(true); setTimeout(() => (document.querySelector(".le-tx textarea") as HTMLTextAreaElement | null)?.focus(), 50); }
  };

  // ── history ──
  const restore = (s: string) => {
    if (!svgRef.current) return;
    svgRef.current.innerHTML = s;
    if (selRef.current && !layerEl(selRef.current)) select(null);
    bump();
  };
  const undo = () => { const u = undoRef.current; if (u.length < 2) return; redoRef.current.push(u.pop()!); restore(u[u.length - 1]); };
  const redo = () => { const r = redoRef.current; if (!r.length) return; const s = r.pop()!; undoRef.current.push(s); restore(s); };

  // ── layer ops ──
  const g = layerEl(sel);
  const infos: LayerInfo[] = useMemo(() => (svgRef.current ? layerInfos(svgRef.current) : []), [ver]); // eslint-disable-line react-hooks/exhaustive-deps
  const op = {
    del: (id = sel) => { const el = layerEl(id); if (!el) return; el.remove(); if (id === sel) select(null); commit(true); },
    dup: () => {
      if (!g) return;
      const c = g.cloneNode(true) as SVGGElement;
      c.setAttribute("data-le", `${g.getAttribute("data-le")}c${Date.now().toString(36)}`);
      c.setAttribute("data-name", `${g.getAttribute("data-name") || "Lớp"} (bản sao)`);
      g.after(c);
      const xf = getXf(c); setXf(c, { x: xf.x + 24, y: xf.y + 24 });
      select(c.getAttribute("data-le")); commit(true);
    },
    move: (id: string, d: 1 | -1 | "top" | "bottom") => {
      const el = layerEl(id); if (!el || !svgRef.current) return;
      if (d === "top") svgRef.current.appendChild(el);
      else if (d === "bottom") { const first = layerEls(svgRef.current)[0]; if (first && first !== el) first.before(el); }
      else if (d === 1) { const n = el.nextElementSibling; if (n?.hasAttribute("data-le")) n.after(el); }
      else { const p = el.previousElementSibling; if (p?.hasAttribute("data-le")) p.before(el); }
      commit(true); placeProxy();
    },
    toggle: (id: string, attr: "hide" | "lock") => {
      const el = layerEl(id); if (!el) return;
      if (attr === "hide") { if (el.getAttribute("display") === "none") el.removeAttribute("display"); else el.setAttribute("display", "none"); }
      else { if (el.getAttribute("data-lock") === "1") el.removeAttribute("data-lock"); else el.setAttribute("data-lock", "1"); }
      commit(true); placeProxy();
    },
    added: (w: SVGGElement) => { select(w.getAttribute("data-le")); commit(true); },
    ungroup: () => { if (!g) return; const parts = ungroup(g); if (parts.length) { select(null); commit(true); setTab("layers"); } },
  };

  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
      else if ((e.key === "Delete" || e.key === "Backspace") && selRef.current) { e.preventDefault(); op.del(selRef.current); }
      else if (e.key === "Escape") { if (selRef.current) select(null); }
      else if (selRef.current && e.key.startsWith("Arrow")) {
        const el = layerEl(selRef.current); if (!el) return;
        e.preventDefault();
        const st = e.shiftKey ? 10 : 1, xf = getXf(el);
        setXf(el, { x: xf.x + (e.key === "ArrowLeft" ? -st : e.key === "ArrowRight" ? st : 0), y: xf.y + (e.key === "ArrowUp" ? -st : e.key === "ArrowDown" ? st : 0) });
        placeProxy(); commit();
      }
    };
    window.addEventListener("keydown", kd);
    return () => window.removeEventListener("keydown", kd);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // ── export ──
  const doExport = async () => {
    const svg = svgRef.current; if (!svg) return;
    const s = SIZES.find((x) => x.k === size)!;
    setErr(""); setExporting("Đang nhúng font + ảnh…");
    try {
      const text = await standaloneSvg(svg);
      setExporting("Đang xuất PNG…");
      const blob = await renderPng(text, vb, s.w, s.h);
      const name = `handora-${job.id}-${s.w}x${s.h}`;
      const a = document.createElement("a");
      const url = URL.createObjectURL(blob);
      a.href = url; a.download = `${name}.png`; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      setExporting("Đang lưu lên Flowboard…");
      const b64 = (await blobToDataUrl(blob)).split(",", 2)[1];
      await leApi.saveExport(job.id, b64, name, svg.outerHTML);
      setExporting("Đã xuất ✓");
      setTimeout(() => setExporting(""), 2500);
    } catch (e: any) { setErr(String(e?.message || e)); setExporting(""); }
  };

  const aspectMismatch = Math.abs(vb.w / vb.h - (size === "1:1" ? 1 : 0.8)) > 0.01;

  return (
    <div className="le-root" role="dialog" aria-modal="true" aria-label="Trình sửa quảng cáo">
      <div className="le-top">
        <button type="button" className="le-ibtn" onClick={onClose} aria-label="Đóng"><AsIcon n="x" /></button>
        <b className="le-top__t">Sửa quảng cáo</b>
        <button type="button" className="le-ibtn" onClick={undo} disabled={undoRef.current.length < 2} aria-label="Hoàn tác (Ctrl+Z)" title="Hoàn tác (Ctrl+Z)"><AsIcon n="undo" /></button>
        <button type="button" className="le-ibtn le-flip" onClick={redo} disabled={!redoRef.current.length} aria-label="Làm lại (Ctrl+Y)" title="Làm lại (Ctrl+Y)"><AsIcon n="undo" /></button>
        {src && <button type="button" className={`le-ibtn${showSrc ? " is-on" : ""}`} onClick={() => setShowSrc((v) => !v)} aria-pressed={showSrc} aria-label="So với ảnh gốc" title="So với ảnh gốc"><AsIcon n="image" /></button>}
        <span className="le-sp" />
        <select className="le-sel" value={size} onChange={(e) => setSize(e.target.value as "4:5" | "1:1")} aria-label="Cỡ xuất">
          {SIZES.map((s) => <option key={s.k} value={s.k}>{s.label}</option>)}
        </select>
        <button type="button" className="le-btn le-btn--pri" onClick={doExport} disabled={!!exporting && exporting !== "Đã xuất ✓"}>
          <AsIcon n="download" /><span className="le-hide-sm">{exporting || "Xuất PNG"}</span>
        </button>
      </div>
      {aspectMismatch && !loading && (
        <div className="le-note">Bản này dựng tỉ lệ {job.aspect}. Xuất {size} sẽ <b>nới nền</b> (không kéo méo).
          <button type="button" className="le-link" onClick={() => onRegenerate(size)}>Dựng lại bằng AI đúng tỉ lệ {size}</button></div>
      )}
      {err && <div className="le-err le-err--bar">{err}</div>}
      <div className="le-main">
        <nav className="le-rail" aria-label="Công cụ">
          {TABS.map((t) => (
            <button key={t.k} type="button" className={`le-rail__b${tab === t.k && sheet ? " is-on" : ""}`} aria-pressed={tab === t.k && sheet}
              onClick={() => { if (tab === t.k) setSheet((s) => !s); else { setTab(t.k); setSheet(true); } }}>
              <AsIcon n={t.icon} /><span>{t.label}</span>
            </button>
          ))}
          {sel && (
            <button type="button" className={`le-rail__b${tab === "edit" && sheet ? " is-on" : ""}`} onClick={() => { setTab("edit"); setSheet(true); }}>
              <AsIcon n="sparkle" /><span>Sửa lớp</span>
            </button>
          )}
        </nav>
        {sheet && (
          <aside className="le-panel" aria-label="Bảng công cụ">
            <div className="le-panel__grab" onClick={() => setSheet(false)} aria-hidden="true" />
            {svgRef.current && (
              <PanelBody tab={tab} svg={svgRef.current} g={g} infos={infos} sel={sel} job={job} src={src} ver={ver}
                select={select} op={op} commit={commit} placeProxy={placeProxy} bump={bump} setErr={setErr} />
            )}
          </aside>
        )}
        <div className="le-stage" ref={stageRef} onPointerDown={(e) => { if (e.target === e.currentTarget) select(null); }}>
          <div className="le-board" ref={boardRef} style={{ width: vb.w * k, height: vb.h * k }} onPointerDownCapture={onPointerDownCapture} onPointerDown={onPointerDown} onDoubleClick={onDblClick}>
            <div className="le-proxy" ref={proxyRef} />
            {showSrc && src && <img className="le-srcov" src={src} alt="Ảnh gốc" />}
          </div>
          {loading && <div className="le-loading"><span className="le-spin" />Đang mở SVG…</div>}
        </div>
      </div>
      <div className="le-foot le-muted">
        {job.credits_used != null ? `Tách lớp tốn ${job.credits_used} credit Flow · ` : ""}{infos.length} lớp · Kéo để di chuyển, góc để đổi cỡ, nút tròn để xoay · Nhấp đúp vào chữ để sửa
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
interface PanelProps {
  tab: Tab; svg: SVGSVGElement; g: SVGGElement | null; infos: LayerInfo[]; sel: string | null; job: LayerJob; src?: string; ver: number;
  select(id: string | null): void;
  op: { del(id?: string | null): void; dup(): void; ungroup(): void; move(id: string, d: 1 | -1 | "top" | "bottom"): void; toggle(id: string, a: "hide" | "lock"): void; added(w: SVGGElement): void };
  commit(now?: boolean): void; placeProxy(): void; bump(): void; setErr(s: string): void;
}

function PanelBody(p: PanelProps) {
  if (p.tab === "edit") return p.g ? <EditPanel {...p} g={p.g} /> : <p className="le-muted le-pad">Chọn một lớp trên ảnh để sửa.</p>;
  if (p.tab === "tpl") return <TemplatePanel {...p} />;
  if (p.tab === "el") return <ElementsPanel {...p} />;
  if (p.tab === "text") return <TextAddPanel {...p} />;
  if (p.tab === "up") return <UploadPanel {...p} />;
  return <LayersPanel {...p} />;
}

const ICON_OF: Record<LayerInfo["kind"], string> = { text: "edit", image: "image", shape: "box", group: "layers" };

function LayersPanel({ infos, sel, select, op }: PanelProps) {
  const list = [...infos].reverse();
  return (
    <div className="le-pad">
      <h4 className="le-h">Lớp ({infos.length}) <span className="le-muted">— trên cùng ở đầu</span></h4>
      <ul className="le-layers">
        {list.map((l, i) => (
          <li key={l.id} className={`le-layer${sel === l.id ? " is-sel" : ""}${l.hidden ? " is-hid" : ""}`}>
            <button type="button" className="le-layer__n" onClick={() => select(l.locked ? null : l.id)} title={l.name}>
              <AsIcon n={ICON_OF[l.kind]} /><span>{l.name}</span>
            </button>
            <button type="button" className="le-mini" onClick={() => op.move(l.id, 1)} disabled={i === 0} aria-label="Đưa lên"><AsIcon n="left" /></button>
            <button type="button" className="le-mini" onClick={() => op.move(l.id, -1)} disabled={i === list.length - 1} aria-label="Đưa xuống"><AsIcon n="right" /></button>
            <button type="button" className={`le-mini${l.hidden ? " is-off" : ""}`} onClick={() => op.toggle(l.id, "hide")} aria-label={l.hidden ? "Hiện" : "Ẩn"} title={l.hidden ? "Hiện" : "Ẩn"}><svg className="as-i" viewBox="0 0 24 24" aria-hidden="true">{l.hidden ? <path d="M17.9 17.9A10 10 0 0112 20C5 20 1 12 1 12a18 18 0 015-5.9M9.9 4.2A9 9 0 0112 4c7 0 11 8 11 8a18 18 0 01-2.2 3.2M1 1l22 22" /> : <><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z" /><circle cx="12" cy="12" r="3" /></>}</svg></button>
            <button type="button" className={`le-mini${l.locked ? " is-on" : ""}`} onClick={() => op.toggle(l.id, "lock")} aria-label={l.locked ? "Mở khoá" : "Khoá"} title={l.locked ? "Đang khoá (không chọn bằng chuột)" : "Khoá"}><AsIcon n="lock" /></button>
            <button type="button" className="le-mini le-mini--bad" onClick={() => op.del(l.id)} aria-label="Xoá lớp"><AsIcon n="x" /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TemplatePanel({ svg, commit, bump, job, src, ver }: PanelProps) {
  const cols = useMemo(() => docColors(svg), [svg, ver]);
  return (
    <div className="le-pad">
      <h4 className="le-h">Đổi màu theo thương hiệu</h4>
      <div className="le-pals">
        {PALETTES.map((pl) => (
          <button key={pl.name} type="button" className="le-pal" onClick={() => { applyPalette(svg, pl.colors); commit(true); bump(); }}>
            <span className="le-pal__sw">{pl.colors.map((c) => <i key={c} style={{ background: c }} />)}</span>
            <span>{pl.name}</span>
          </button>
        ))}
      </div>
      <h4 className="le-h">Màu trong mẫu <span className="le-muted">— bấm để đổi</span></h4>
      <div className="le-cols">
        {cols.map((c) => (
          <label key={c.hex} className="le-col" title={c.hex}>
            <input type="color" value={c.hex} onChange={(e) => { replaceColor(svg, c.hex, e.target.value); bump(); commit(); }} aria-label={`Đổi màu ${c.hex}`} />
            <span style={{ background: c.hex }} />
          </label>
        ))}
      </div>
      {src && (<><h4 className="le-h">Ảnh gốc</h4><img className="le-thumb" src={src} alt="Ảnh gốc" /></>)}
      <p className="le-muted le-small">Job {job.id} · tỉ lệ {job.aspect}{job.credits_used != null ? ` · ${job.credits_used} credit` : ""}</p>
    </div>
  );
}

function ElementsPanel({ svg, op }: PanelProps) {
  const [price, setPrice] = useState("$19.99");
  const [old, setOld] = useState("$29.99");
  return (
    <div className="le-pad">
      <h4 className="le-h">Hình khối</h4>
      <div className="le-grid4">
        <button type="button" className="le-tile" onClick={() => op.added(addShape(svg, "rect"))} aria-label="Hình chữ nhật"><i className="le-shp le-shp--rect" /></button>
        <button type="button" className="le-tile" onClick={() => op.added(addShape(svg, "pill"))} aria-label="Nhãn bo tròn"><i className="le-shp le-shp--pill" /></button>
        <button type="button" className="le-tile" onClick={() => op.added(addShape(svg, "circle"))} aria-label="Hình tròn"><i className="le-shp le-shp--circle" /></button>
        <button type="button" className="le-tile" onClick={() => op.added(addShape(svg, "line"))} aria-label="Đường kẻ"><i className="le-shp le-shp--line" /></button>
      </div>
      <h4 className="le-h">Nhãn giá</h4>
      <div className="le-row2">
        <label className="le-field"><span className="le-lbl">Giá</span><input className="le-in" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
        <label className="le-field"><span className="le-lbl">Giá gạch</span><input className="le-in" value={old} onChange={(e) => setOld(e.target.value)} placeholder="bỏ trống nếu không" /></label>
      </div>
      <div className="le-grid3">
        <button type="button" className="le-tile le-tile--txt" onClick={() => op.added(addPriceTag(svg, "badge", price, old))}><b className="le-pt le-pt--badge">{price}</b><span>Huy hiệu</span></button>
        <button type="button" className="le-tile le-tile--txt" onClick={() => op.added(addPriceTag(svg, "pill", price, old))}><b className="le-pt le-pt--pill">{price}</b><span>Viên thuốc</span></button>
        <button type="button" className="le-tile le-tile--txt" onClick={() => op.added(addPriceTag(svg, "strike", price, old))}><b className="le-pt">{price}</b><span>Thanh</span></button>
      </div>
      <p className="le-muted le-small">Chỉ ghi giá/ưu đãi đang chạy thật trên Shopify.</p>
    </div>
  );
}

function TextAddPanel({ svg, op }: PanelProps) {
  const fonts = useMemo(() => Array.from(new Set([...fontsInDoc(svg), ...BRAND_FONTS])), [svg]);
  return (
    <div className="le-pad">
      <h4 className="le-h">Thêm chữ</h4>
      <button type="button" className="le-addtx le-addtx--h" onClick={() => op.added(addText(svg, "Tiêu đề", { size: 110, font: "Playfair Display" }))}>Thêm tiêu đề</button>
      <button type="button" className="le-addtx le-addtx--s" onClick={() => op.added(addText(svg, "Tiêu đề phụ", { size: 60, font: "Work Sans", weight: "600" }))}>Thêm tiêu đề phụ</button>
      <button type="button" className="le-addtx" onClick={() => op.added(addText(svg, "Thêm một đoạn chữ", { size: 38, font: "Work Sans" }))}>Thêm đoạn chữ</button>
      <h4 className="le-h">Kiểu chữ có sẵn</h4>
      <div className="le-fonts">
        {fonts.map((f) => (
          <button key={f} type="button" className="le-font" style={{ fontFamily: `'${f}'` }} onMouseEnter={() => ensureFont(null, f)}
            onClick={() => op.added(addText(svg, "Handora Nails", { size: 90, font: f }))}>{f}</button>
        ))}
      </div>
    </div>
  );
}

function UploadPanel({ svg, g, op, commit, placeProxy, bump, setErr }: PanelProps) {
  const [busy, setBusy] = useState(false);
  const [mine, setMine] = useState<{ url: string; w: number; h: number; name: string }[]>([]);
  const [q, setQ] = useState("");
  const [lib, setLib] = useState<DlCard[]>([]);
  const [libBusy, setLibBusy] = useState(false);
  const replaceTarget = g && g.querySelector("image") ? g : null;

  const loadLib = useCallback(async (qq: string) => {
    setLibBusy(true);
    try { const r = await dlApi.products({ q: qq, brand: ["handora"], analysed: false, sort: "pop" }, 1, 30); setLib(r.items); }
    catch { try { const r = await dlApi.products({ q: qq, analysed: false, sort: "pop" }, 1, 30); setLib(r.items); } catch { setLib([]); } }
    setLibBusy(false);
  }, []);
  useEffect(() => { loadLib(""); }, [loadLib]);

  const dims = (url: string) => new Promise<{ w: number; h: number }>((res) => { const i = new Image(); i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => res({ w: 800, h: 800 }); i.src = url; });

  const use = async (url: string, name: string, replace: boolean) => {
    const d = await dims(url);
    if (replace && replaceTarget) {
      const im = replaceTarget.querySelector("image")!;
      im.setAttribute("href", url);
      im.setAttribute("preserveAspectRatio", "xMidYMid meet");
      refreshBox(replaceTarget); placeProxy(); commit(true); bump();
    } else {
      op.added(addImage(svg, url, d.w, d.h, name));
    }
  };

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true); setErr("");
    try {
      for (const f of Array.from(files)) {
        const r = await uploadImageLocal(f);
        const url = mediaUrl(r.media_id);
        const d = await dims(url);
        setMine((m) => [{ url, w: d.w, h: d.h, name: f.name }, ...m]);
        await use(url, f.name.replace(/\.[^.]+$/, ""), false);
      }
    } catch (e: any) { setErr(String(e?.message || e)); }
    setBusy(false);
  };

  return (
    <div className="le-pad">
      <label className={`le-drop${busy ? " is-busy" : ""}`}>
        <input type="file" accept={IMAGE_ACCEPT} multiple onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
        <AsIcon n="upload" /><b>{busy ? "Đang tải lên…" : "Tải ảnh lên"}</b>
        <span className="le-muted le-small">Ảnh tay Handora: dùng PNG đã tách nền bằng Canva (giữ 100% ảnh thật).</span>
      </label>
      {replaceTarget && <p className="le-hint">Đang chọn 1 lớp ảnh — bấm <b>Thay</b> để đặt ảnh mới vào đúng khung đó.</p>}
      {mine.length > 0 && (
        <>
          <h4 className="le-h">Vừa tải</h4>
          <div className="le-imgs">
            {mine.map((m) => (
              <div key={m.url} className="le-imgc">
                <button type="button" className="le-imgc__b" onClick={() => use(m.url, m.name, false)} aria-label={`Thêm ${m.name}`}><img src={m.url} alt="" /></button>
                {replaceTarget && <button type="button" className="le-chip" onClick={() => use(m.url, m.name, true)}>Thay</button>}
              </div>
            ))}
          </div>
        </>
      )}
      <h4 className="le-h">Thư viện sản phẩm Handora</h4>
      <form className="le-search" onSubmit={(e) => { e.preventDefault(); loadLib(q); }}>
        <input className="le-in" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm mẫu móng…" aria-label="Tìm trong thư viện" />
        <button type="submit" className="le-ibtn" aria-label="Tìm"><AsIcon n="search" /></button>
      </form>
      {libBusy ? <p className="le-muted">Đang tải…</p> : (
        <div className="le-imgs">
          {lib.filter((c) => c.img).map((c) => {
            const url = dlImg(c.img_large || c.img);
            return (
              <div key={c.uid} className="le-imgc">
                <button type="button" className="le-imgc__b" onClick={() => use(url, c.title, false)} title={c.title} aria-label={`Thêm ${c.title}`}><img src={dlImg(c.img)} alt="" loading="lazy" /></button>
                {replaceTarget && <button type="button" className="le-chip" onClick={() => use(url, c.title, true)}>Thay</button>}
              </div>
            );
          })}
          {!lib.length && <p className="le-muted">Không có ảnh.</p>}
        </div>
      )}
    </div>
  );
}

function EditPanel({ svg, g, op, commit, placeProxy, bump, ver }: PanelProps & { g: SVGGElement }) {
  const texts = useMemo(() => Array.from(g.querySelectorAll("text")) as SVGTextElement[], [g, ver]);
  const fonts = useMemo(() => Array.from(new Set([...fontsInDoc(svg), ...BRAND_FONTS])), [svg, ver]);
  const imgs = Array.from(g.querySelectorAll("image"));
  const hasImg = imgs.length > 0;
  const opacity = Number(g.getAttribute("opacity") ?? 1);
  const changed = () => { refreshBox(g); placeProxy(); bump(); commit(); };

  const content = (t: SVGTextElement) => {
    const sp = t.querySelectorAll("tspan");
    return sp.length ? Array.from(sp).map((s) => s.textContent || "").join("\n") : t.textContent || "";
  };
  const setContent = (t: SVGTextElement, v: string) => {
    const lines = v.split("\n");
    const tsp = Array.from(t.querySelectorAll("tspan"));
    if (lines.length === 1 && !tsp.length) { t.textContent = v; return; }
    const x = t.getAttribute("x") || "0";
    const old = tsp.map((s) => ({ x: s.getAttribute("x"), y: s.getAttribute("y"), dy: s.getAttribute("dy") }));
    while (t.firstChild) t.removeChild(t.firstChild);
    lines.forEach((ln, i) => {
      const s = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
      const o = old[i];
      s.setAttribute("x", o?.x ?? x);
      if (o?.y) s.setAttribute("y", o.y);
      else if (i > 0) s.setAttribute("dy", o?.dy ?? "1.15em");
      s.textContent = ln;
      t.appendChild(s);
    });
  };
  const fam = (t: SVGTextElement) => (t.getAttribute("font-family") || getComputedStyle(t).fontFamily || "").split(",")[0].replace(/['"]/g, "").trim();
  const fill = (t: SVGTextElement) => {
    const f = t.getAttribute("fill") || (t.closest("[fill]")?.getAttribute("fill")) || "#000000";
    return /^#[0-9a-f]{6}$/i.test(f) ? f : "#000000";
  };

  return (
    <div className="le-pad">
      <div className="le-acts">
        <button type="button" className="le-btn" onClick={op.dup}><AsIcon n="copy" />Nhân bản</button>
        <button type="button" className="le-btn" onClick={() => op.move(g.getAttribute("data-le")!, "top")}>Lên trên cùng</button>
        <button type="button" className="le-btn" onClick={() => op.move(g.getAttribute("data-le")!, "bottom")}>Xuống dưới cùng</button>
        <button type="button" className="le-btn le-btn--bad" onClick={() => op.del()}><AsIcon n="x" />Xoá</button>
        {canUngroup(g) && <button type="button" className="le-btn le-acts__wide" onClick={op.ungroup}><AsIcon n="grid" />Tách nhóm thành từng lớp</button>}
      </div>
      <label className="le-field">
        <span className="le-lbl">Độ trong suốt {Math.round(opacity * 100)}%</span>
        <input type="range" min={0} max={1} step={0.01} value={opacity} onChange={(e) => { g.setAttribute("opacity", e.target.value); bump(); commit(); }} />
      </label>
      {hasImg && <p className="le-hint">Lớp ảnh: mở tab <b>Tải lên</b> để thay bằng ảnh tay Handora thật (bấm “Thay”).</p>}
      {imgs.length > 1 || (imgs.length === 1 && texts.length > 0) ? (
        <div className="le-field"><span className="le-lbl">Ảnh trong lớp</span>
          <div className="le-imgs">
            {imgs.map((im, i) => (
              <div key={i} className="le-imgc">
                <span className="le-imgc__b"><img src={im.getAttribute("href") || ""} alt="" /></span>
                <button type="button" className="le-chip le-chip--bad" onClick={() => { im.remove(); changed(); }}>Xoá</button>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {texts.map((t, i) => {
        const anchor = t.getAttribute("text-anchor") || "start";
        const bold = Number(t.getAttribute("font-weight") || 400) >= 600 || t.getAttribute("font-weight") === "bold";
        const italic = t.getAttribute("font-style") === "italic";
        return (
          <div key={i} className="le-tx">
            <div className="le-tx__h"><span className="le-lbl">Chữ {texts.length > 1 ? i + 1 : ""}</span>
              <button type="button" className="le-mini le-mini--bad" aria-label="Xoá dòng chữ này" title="Xoá dòng chữ này" onClick={() => { t.remove(); changed(); }}><AsIcon n="x" /></button></div>
            <textarea className="le-in le-ta" rows={Math.min(4, content(t).split("\n").length)} value={content(t)}
              onChange={(e) => { setContent(t, e.target.value); changed(); }} aria-label="Nội dung chữ" />
            <div className="le-row2">
              <select className="le-in" value={fam(t)} onChange={(e) => { ensureFont(svg, e.target.value); t.setAttribute("font-family", `'${e.target.value}', serif`); t.style.fontFamily = `'${e.target.value}', serif`; setTimeout(changed, 300); changed(); }} aria-label="Font chữ">
                {!fonts.includes(fam(t)) && <option value={fam(t)}>{fam(t)}</option>}
                {fonts.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
              <input className="le-in" type="number" min={6} max={600} value={Math.round(Number(t.getAttribute("font-size") || 16))}
                onChange={(e) => { t.setAttribute("font-size", e.target.value); changed(); }} aria-label="Cỡ chữ" />
            </div>
            <div className="le-tools">
              <label className="le-colorbtn" title="Màu chữ"><input type="color" value={fill(t)} onChange={(e) => { t.setAttribute("fill", e.target.value); bump(); commit(); }} aria-label="Màu chữ" /><span style={{ background: fill(t) }} /></label>
              <button type="button" className={`le-mini${bold ? " is-on" : ""}`} aria-pressed={bold} aria-label="Đậm" onClick={() => { t.setAttribute("font-weight", bold ? "400" : "700"); changed(); }}><b>B</b></button>
              <button type="button" className={`le-mini${italic ? " is-on" : ""}`} aria-pressed={italic} aria-label="Nghiêng" onClick={() => { if (italic) t.removeAttribute("font-style"); else t.setAttribute("font-style", "italic"); changed(); }}><i>I</i></button>
              {(["start", "middle", "end"] as const).map((a) => (
                <button key={a} type="button" className={`le-mini${anchor === a ? " is-on" : ""}`} aria-pressed={anchor === a} aria-label={a === "start" ? "Căn trái" : a === "middle" ? "Căn giữa" : "Căn phải"}
                  onClick={() => {
                    // keep the visual box in place: move x to the new anchor edge
                    let bb = { x: 0, width: 0 } as { x: number; width: number };
                    try { bb = t.getBBox(); } catch { /* */ }
                    const nx = a === "start" ? bb.x : a === "middle" ? bb.x + bb.width / 2 : bb.x + bb.width;
                    t.setAttribute("text-anchor", a); t.setAttribute("x", nx.toFixed(1));
                    t.querySelectorAll("tspan[x]").forEach((s) => s.setAttribute("x", nx.toFixed(1)));
                    changed();
                  }}>
                  <svg className="as-i" viewBox="0 0 24 24" aria-hidden="true"><path d={a === "start" ? "M3 6h18M3 12h12M3 18h15" : a === "middle" ? "M3 6h18M6 12h12M4 18h16" : "M3 6h18M9 12h12M6 18h15"} /></svg>
                </button>
              ))}
              <input className="le-in le-in--sm" type="number" step={0.5} value={Number(t.getAttribute("letter-spacing") || 0)} title="Giãn chữ"
                onChange={(e) => { t.setAttribute("letter-spacing", e.target.value); changed(); }} aria-label="Giãn chữ" />
            </div>
          </div>
        );
      })}
      {!texts.length && !hasImg && (
        <ShapeColor g={g} onChange={() => { bump(); commit(); }} />
      )}
    </div>
  );
}

function ShapeColor({ g, onChange }: { g: SVGGElement; onChange(): void }) {
  const el = g.querySelector("[fill]:not([fill='none'])") as SVGElement | null;
  if (!el) return null;
  const v = el.getAttribute("fill") || "#000000";
  return (
    <label className="le-field"><span className="le-lbl">Màu hình</span>
      <span className="le-colorbtn le-colorbtn--wide"><input type="color" value={/^#[0-9a-f]{6}$/i.test(v) ? v : "#000000"} onChange={(e) => { g.querySelectorAll("[fill]:not([fill='none'])").forEach((x) => x.setAttribute("fill", e.target.value)); onChange(); }} aria-label="Màu hình" /><span style={{ background: v }} /></span>
    </label>
  );
}
