/** SVG document helpers for the layer editor.
 *
 *  The Nano Banana 3 SVG keeps reusable groups in <defs> and draws them with
 *  <use>. To edit them directly we inline every <use> as a real group, then
 *  wrap each top-level drawable in <g data-le> carrying our own transform
 *  (translate · rotate · scale around the layer's untransformed centre).
 */

const NS = "http://www.w3.org/2000/svg";
const DRAW_TAGS = new Set(["g", "image", "text", "path", "rect", "circle", "ellipse", "polygon", "polyline", "line", "use"]);

export interface LayerInfo {
  id: string;
  name: string;
  kind: "text" | "image" | "shape" | "group";
  hidden: boolean;
  locked: boolean;
}

export interface LayerXf { x: number; y: number; sx: number; sy: number; r: number; cx: number; cy: number; bw: number; bh: number }

export const BRAND_FONTS = [
  "Playfair Display", "Instrument Serif", "Bodoni Moda", "Cormorant Garamond", "DM Serif Display",
  "Work Sans", "Montserrat", "Poppins", "Inter", "Caveat", "Dancing Script", "Great Vibes", "Pacifico",
];

export const PALETTES: { name: string; colors: string[] }[] = [
  { name: "Handora", colors: ["#4B384C", "#8E6BA8", "#C9A9D6", "#F9F4F6", "#FFFFFF"] },
  { name: "Handora đậm", colors: ["#2E2130", "#4B384C", "#8E6BA8", "#E9DDEE", "#F9F4F6"] },
  { name: "Christmas", colors: ["#6E1218", "#9E1B24", "#1F4A33", "#C9A45C", "#F3E9DC"] },
];

let seq = 0;
const uid = () => `le${Date.now().toString(36)}${(seq++).toString(36)}`;

export function parseSvg(text: string): SVGSVGElement {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const err = doc.querySelector("parsererror");
  if (err) throw new Error("SVG lỗi cú pháp");
  const svg = doc.documentElement as unknown as SVGSVGElement;
  return document.importNode(svg, true) as SVGSVGElement;
}

export function viewBox(svg: SVGSVGElement): { w: number; h: number } {
  const vb = (svg.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) return { w: vb[2], h: vb[3] };
  return { w: Number(svg.getAttribute("width")) || 1080, h: Number(svg.getAttribute("height")) || 1350 };
}

/** Point every relative <image href> at the job's file route. */
export function rewriteAssets(svg: SVGSVGElement, toUrl: (name: string) => string) {
  svg.querySelectorAll("image").forEach((im) => {
    const h = im.getAttribute("href") || im.getAttribute("xlink:href") || "";
    if (h && !/^(data:|https?:|\/)/.test(h)) {
      im.setAttribute("href", toUrl(h));
      im.removeAttribute("xlink:href");
    }
  });
}

/** Replace every <use href="#g"> by an inline copy of g (so it can be edited). */
export function inlineUses(svg: SVGSVGElement) {
  const used = new Set<Element>();
  for (let pass = 0; pass < 4; pass++) {
    const uses = Array.from(svg.querySelectorAll("use"));
    if (!uses.length) break;
    for (const u of uses) {
      const ref = (u.getAttribute("href") || u.getAttribute("xlink:href") || "").replace(/^#/, "");
      const src = ref ? svg.querySelector(`[id="${CSS.escape(ref)}"]`) : null;
      if (!src) continue;
      used.add(src);
      const g = document.createElementNS(NS, "g");
      for (const a of Array.from(u.attributes)) {
        if (["href", "xlink:href", "x", "y", "width", "height"].includes(a.name)) continue;
        g.setAttribute(a.name, a.value);
      }
      const ux = Number(u.getAttribute("x") || 0), uy = Number(u.getAttribute("y") || 0);
      if (ux || uy) g.setAttribute("transform", `${g.getAttribute("transform") || ""} translate(${ux} ${uy})`.trim());
      const c = src.cloneNode(true) as Element;
      c.setAttribute("data-src-id", ref);
      c.removeAttribute("id");
      g.appendChild(c);
      if (!g.getAttribute("id")) g.setAttribute("data-name", ref);
      u.replaceWith(g);
    }
  }
  used.forEach((el) => {
    if (el.closest("defs") && DRAW_TAGS.has(el.tagName.toLowerCase())) el.remove();
  });
}

function humanName(el: Element, i: number): string {
  const raw = el.getAttribute("data-name") || el.getAttribute("id") || el.querySelector("[data-src-id]")?.getAttribute("data-src-id") || "";
  if (raw) return raw.replace(/^(layer|subject|title|card)[-_]/, "").replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  const t = (el.tagName.toLowerCase() === "text" ? el : el.querySelector("text"))?.textContent?.trim();
  if (t) return `“${t.slice(0, 24)}”`;
  return `Lớp ${i + 1}`;
}

function kindOf(el: Element): LayerInfo["kind"] {
  const t = el.tagName.toLowerCase();
  if (t === "text" || (el.querySelector("text") && !el.querySelector("image"))) return "text";
  if (t === "image" || el.querySelector("image")) return "image";
  if (t === "g" && el.children.length > 1) return "group";
  return "shape";
}

/** Wrap every top-level drawable in <g data-le>; returns nothing, mutates svg. */
export function wrapLayers(svg: SVGSVGElement) {
  const kids = Array.from(svg.children).filter((c) => DRAW_TAGS.has(c.tagName.toLowerCase()) && !c.hasAttribute("data-le"));
  kids.forEach((c, i) => {
    const w = document.createElementNS(NS, "g");
    w.setAttribute("data-le", uid());
    w.setAttribute("data-name", humanName(c, i));
    c.replaceWith(w);
    w.appendChild(c);
  });
}

/** Split a group layer into one layer per child (keeps every child where it is). */
export function ungroup(w: SVGGElement): SVGGElement[] {
  let inner: Element = w;
  // descend through single-child wrappers
  while (inner.children.length === 1 && inner.firstElementChild!.tagName.toLowerCase() === "g") inner = inner.firstElementChild!;
  const kids = Array.from(inner.children).filter((c) => DRAW_TAGS.has(c.tagName.toLowerCase()));
  if (kids.length < 2) return [];
  // collect inherited attributes / transforms on the path w → inner
  const chain: Element[] = [];
  for (let e: Element | null = inner; e && e !== w; e = e.parentElement) chain.unshift(e);
  const out: SVGGElement[] = [];
  kids.forEach((c, i) => {
    const nw = document.createElementNS(NS, "g") as SVGGElement;
    nw.setAttribute("data-le", uid());
    nw.setAttribute("data-name", humanName(c, i));
    let host: Element = nw;
    const wt = w.getAttribute("transform");
    if (wt) { const t = document.createElementNS(NS, "g"); t.setAttribute("transform", wt); host.appendChild(t); host = t; }
    for (const a of chain) {
      const cp = document.createElementNS(NS, "g");
      for (const at of Array.from(a.attributes)) if (at.name !== "id" && !at.name.startsWith("data-")) cp.setAttribute(at.name, at.value);
      host.appendChild(cp); host = cp;
    }
    host.appendChild(c);
    w.before(nw);
    out.push(nw);
  });
  w.remove();
  return out;
}

export function canUngroup(w: SVGGElement): boolean {
  let inner: Element = w;
  while (inner.children.length === 1 && inner.firstElementChild!.tagName.toLowerCase() === "g") inner = inner.firstElementChild!;
  return Array.from(inner.children).filter((c) => DRAW_TAGS.has(c.tagName.toLowerCase())).length > 1;
}

export function layerEls(svg: SVGSVGElement): SVGGElement[] {
  return Array.from(svg.querySelectorAll(":scope > g[data-le]")) as SVGGElement[];
}

export function layerInfos(svg: SVGSVGElement): LayerInfo[] {
  return layerEls(svg).map((g, i) => ({
    id: g.getAttribute("data-le")!,
    name: g.getAttribute("data-name") || `Lớp ${i + 1}`,
    kind: kindOf(g.firstElementChild || g),
    hidden: g.getAttribute("display") === "none",
    locked: g.getAttribute("data-lock") === "1",
  }));
}

/** Lock layers that cover (almost) the whole canvas so clicks reach what is on top. */
export function autoLockBackgrounds(svg: SVGSVGElement) {
  const { w, h } = viewBox(svg);
  for (const g of layerEls(svg)) {
    try {
      const b = g.getBBox();
      if (b.width >= w * 0.92 && b.height >= h * 0.92 && !g.querySelector("text")) g.setAttribute("data-lock", "1");
    } catch { /* not rendered */ }
  }
}

export function getXf(g: SVGGElement): LayerXf {
  let cx = Number(g.getAttribute("data-cx")), cy = Number(g.getAttribute("data-cy"));
  let bw = Number(g.getAttribute("data-bw")), bh = Number(g.getAttribute("data-bh"));
  if (!g.hasAttribute("data-cx")) {
    let b = { x: 0, y: 0, width: 0, height: 0 };
    try { b = g.getBBox(); } catch { /* keep 0 */ }
    cx = b.x + b.width / 2; cy = b.y + b.height / 2; bw = Math.max(1, b.width); bh = Math.max(1, b.height);
    g.setAttribute("data-cx", String(cx)); g.setAttribute("data-cy", String(cy));
    g.setAttribute("data-bw", String(bw)); g.setAttribute("data-bh", String(bh));
  }
  const n = (k: string, d: number) => (g.hasAttribute(k) ? Number(g.getAttribute(k)) : d);
  return { x: n("data-x", 0), y: n("data-y", 0), sx: n("data-sx", 1), sy: n("data-sy", 1), r: n("data-r", 0), cx, cy, bw, bh };
}

export function setXf(g: SVGGElement, xf: Partial<LayerXf>) {
  const cur = getXf(g);
  const v = { ...cur, ...xf };
  g.setAttribute("data-x", v.x.toFixed(2)); g.setAttribute("data-y", v.y.toFixed(2));
  g.setAttribute("data-sx", v.sx.toFixed(4)); g.setAttribute("data-sy", v.sy.toFixed(4));
  g.setAttribute("data-r", v.r.toFixed(2));
  const ident = Math.abs(v.x) < 0.01 && Math.abs(v.y) < 0.01 && Math.abs(v.sx - 1) < 1e-4 && Math.abs(v.sy - 1) < 1e-4 && Math.abs(v.r) < 0.01;
  if (ident) g.removeAttribute("transform");
  else g.setAttribute("transform", `translate(${(v.x + v.cx).toFixed(2)} ${(v.y + v.cy).toFixed(2)}) rotate(${v.r.toFixed(2)}) scale(${v.sx.toFixed(4)} ${v.sy.toFixed(4)}) translate(${(-v.cx).toFixed(2)} ${(-v.cy).toFixed(2)})`);
}

/** Forget the cached centre after content changed (text edit, image swap). Keeps the visual position of the centre. */
export function refreshBox(g: SVGGElement) {
  const xf = getXf(g);
  const t = g.getAttribute("transform");
  g.removeAttribute("transform");
  let b = { x: 0, y: 0, width: 0, height: 0 };
  try { b = g.getBBox(); } catch { /* keep */ }
  if (t) g.setAttribute("transform", t);
  const ncx = b.x + b.width / 2, ncy = b.y + b.height / 2;
  // keep the content where it is: new translation compensates for the centre shift
  // (exact for sx=sy=1, r=0; close enough otherwise).
  const dx = ncx - xf.cx, dy = ncy - xf.cy;
  const rad = (xf.r * Math.PI) / 180;
  const ox = dx * xf.sx * Math.cos(rad) - dy * xf.sy * Math.sin(rad) - dx;
  const oy = dx * xf.sx * Math.sin(rad) + dy * xf.sy * Math.cos(rad) - dy;
  g.setAttribute("data-cx", String(ncx)); g.setAttribute("data-cy", String(ncy));
  g.setAttribute("data-bw", String(Math.max(1, b.width))); g.setAttribute("data-bh", String(Math.max(1, b.height)));
  setXf(g, { x: xf.x + ox, y: xf.y + oy });
}

// ── fonts ────────────────────────────────────────────────────────────────────
export function fontsInDoc(svg: SVGSVGElement): string[] {
  const set = new Set<string>();
  svg.querySelectorAll("[font-family]").forEach((el) => {
    const f = (el.getAttribute("font-family") || "").split(",")[0].replace(/['"]/g, "").trim();
    if (f) set.add(f);
  });
  return Array.from(set);
}

const GENERIC = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui"]);

export function gfUrl(family: string) {
  return `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:ital,wght@0,400;0,700;1,400&display=swap`;
}

/** Make sure the page can render the family (link in <head>) and the SVG carries an @import for it. */
export function ensureFont(svg: SVGSVGElement | null, family: string) {
  if (!family || GENERIC.has(family.toLowerCase())) return;
  const id = `le-font-${family.replace(/\W+/g, "-")}`;
  if (!document.getElementById(id)) {
    const l = document.createElement("link");
    l.id = id; l.rel = "stylesheet"; l.href = gfUrl(family);
    document.head.appendChild(l);
  }
  if (!svg) return;
  let st: Element | null = svg.querySelector("style");
  if (!st) {
    let defs = svg.querySelector("defs");
    if (!defs) { defs = document.createElementNS(NS, "defs"); svg.insertBefore(defs, svg.firstChild); }
    st = document.createElementNS(NS, "style");
    defs.appendChild(st);
  }
  const key = family.replace(/ /g, "+");
  if (!(st.textContent || "").includes(`family=${key}`)) st.textContent = `@import url('${gfUrl(family)}');` + (st.textContent || "");
}

// ── colours ──────────────────────────────────────────────────────────────────
const COLOR_ATTRS = ["fill", "stroke", "stop-color", "flood-color"];

function toHex(c: string): string | null {
  const s = c.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return "#" + s.slice(1).split("").map((x) => x + x).join("");
  const m = /^rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(s);
  if (m) return "#" + [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, "0")).join("");
  if (s === "white") return "#ffffff";
  if (s === "black") return "#000000";
  return null;
}

export function lum(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
}

/** Distinct colours painted by the design (ignores masks, which must stay black/white). */
export function docColors(svg: SVGSVGElement): { hex: string; n: number }[] {
  const m = new Map<string, number>();
  svg.querySelectorAll("*").forEach((el) => {
    if (el.closest("mask")) return;
    for (const a of COLOR_ATTRS) {
      const v = el.getAttribute(a);
      const h = v && toHex(v);
      if (h) m.set(h, (m.get(h) || 0) + 1);
    }
  });
  return Array.from(m.entries()).map(([hex, n]) => ({ hex, n })).sort((a, b) => lum(a.hex) - lum(b.hex));
}

export function replaceColor(svg: SVGSVGElement, from: string, to: string) {
  svg.querySelectorAll("*").forEach((el) => {
    if (el.closest("mask")) return;
    for (const a of COLOR_ATTRS) {
      const v = el.getAttribute(a);
      if (v && toHex(v) === from.toLowerCase()) el.setAttribute(a, to);
    }
  });
}

/** Recolour by luminance rank: darkest design colour → darkest palette colour, etc. */
export function applyPalette(svg: SVGSVGElement, palette: string[]) {
  const cols = docColors(svg).filter((c) => c.hex !== "#000000" || c.n > 2);
  const pal = [...palette].sort((a, b) => lum(a) - lum(b));
  if (!cols.length || !pal.length) return;
  const map = cols.map((c, i) => [c.hex, pal[Math.min(pal.length - 1, Math.round((i / Math.max(1, cols.length - 1)) * (pal.length - 1)))]] as const);
  // two passes through temp tokens so a→b, b→c chains don't collapse
  map.forEach(([f], i) => replaceColor(svg, f, `#0000${(i + 16).toString(16).padStart(2, "0")}`));
  map.forEach(([, t], i) => replaceColor(svg, `#0000${(i + 16).toString(16).padStart(2, "0")}`, t));
}

// ── new elements ─────────────────────────────────────────────────────────────
function wrapNew(svg: SVGSVGElement, child: Element, name: string): SVGGElement {
  const w = document.createElementNS(NS, "g") as SVGGElement;
  w.setAttribute("data-le", uid());
  w.setAttribute("data-name", name);
  w.appendChild(child);
  svg.appendChild(w);
  return w;
}

export function addText(svg: SVGSVGElement, text: string, opt: { size?: number; font?: string; fill?: string; weight?: string } = {}) {
  const { w, h } = viewBox(svg);
  const t = document.createElementNS(NS, "text");
  t.setAttribute("x", String(w / 2)); t.setAttribute("y", String(h / 2));
  t.setAttribute("text-anchor", "middle");
  t.setAttribute("font-family", `'${opt.font || "Playfair Display"}', serif`);
  t.setAttribute("font-size", String(opt.size || Math.round(w / 12)));
  if (opt.weight) t.setAttribute("font-weight", opt.weight);
  t.setAttribute("fill", opt.fill || "#4B384C");
  t.textContent = text;
  ensureFont(svg, opt.font || "Playfair Display");
  return wrapNew(svg, t, `“${text.slice(0, 20)}”`);
}

export function addImage(svg: SVGSVGElement, href: string, iw: number, ih: number, name = "Ảnh") {
  const { w, h } = viewBox(svg);
  const k = Math.min((w * 0.6) / iw, (h * 0.6) / ih);
  const im = document.createElementNS(NS, "image");
  im.setAttribute("href", href);
  im.setAttribute("width", String(Math.round(iw * k))); im.setAttribute("height", String(Math.round(ih * k)));
  im.setAttribute("x", String(Math.round((w - iw * k) / 2))); im.setAttribute("y", String(Math.round((h - ih * k) / 2)));
  im.setAttribute("preserveAspectRatio", "xMidYMid meet");
  return wrapNew(svg, im, name);
}

export function addShape(svg: SVGSVGElement, kind: "rect" | "pill" | "circle" | "line", fill = "#8E6BA8") {
  const { w, h } = viewBox(svg);
  let el: Element;
  if (kind === "circle") {
    el = document.createElementNS(NS, "circle");
    el.setAttribute("cx", String(w / 2)); el.setAttribute("cy", String(h / 2)); el.setAttribute("r", String(w / 8));
    el.setAttribute("fill", fill);
  } else if (kind === "line") {
    el = document.createElementNS(NS, "rect");
    el.setAttribute("x", String(w * 0.3)); el.setAttribute("y", String(h / 2)); el.setAttribute("width", String(w * 0.4)); el.setAttribute("height", String(Math.max(3, w / 200)));
    el.setAttribute("fill", fill);
  } else {
    el = document.createElementNS(NS, "rect");
    const bw = w * 0.5, bh = kind === "pill" ? w * 0.1 : w * 0.3;
    el.setAttribute("x", String((w - bw) / 2)); el.setAttribute("y", String((h - bh) / 2));
    el.setAttribute("width", String(bw)); el.setAttribute("height", String(bh));
    el.setAttribute("rx", String(kind === "pill" ? bh / 2 : w / 60));
    el.setAttribute("fill", fill);
  }
  return wrapNew(svg, el, kind === "circle" ? "Hình tròn" : kind === "pill" ? "Nhãn bo tròn" : kind === "line" ? "Đường kẻ" : "Hình chữ nhật");
}

export function addPriceTag(svg: SVGSVGElement, style: "badge" | "pill" | "strike", price: string, old = "", font = "Work Sans", bg = "#4B384C", fg = "#F9F4F6") {
  const { w, h } = viewBox(svg);
  const g = document.createElementNS(NS, "g");
  ensureFont(svg, font);
  const fam = `'${font}', sans-serif`;
  if (style === "badge") {
    const r = w * 0.11;
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", String(w * 0.78)); c.setAttribute("cy", String(h * 0.2)); c.setAttribute("r", String(r)); c.setAttribute("fill", bg);
    g.appendChild(c);
    if (old) {
      const o = document.createElementNS(NS, "text");
      o.setAttribute("x", String(w * 0.78)); o.setAttribute("y", String(h * 0.2 - r * 0.35)); o.setAttribute("text-anchor", "middle");
      o.setAttribute("font-family", fam); o.setAttribute("font-size", String(r * 0.3)); o.setAttribute("fill", fg);
      o.setAttribute("text-decoration", "line-through"); o.setAttribute("opacity", "0.75");
      o.textContent = old; g.appendChild(o);
    }
    const t = document.createElementNS(NS, "text");
    t.setAttribute("x", String(w * 0.78)); t.setAttribute("y", String(h * 0.2 + r * 0.22)); t.setAttribute("text-anchor", "middle");
    t.setAttribute("font-family", fam); t.setAttribute("font-weight", "700"); t.setAttribute("font-size", String(r * 0.55)); t.setAttribute("fill", fg);
    t.textContent = price; g.appendChild(t);
  } else {
    const bw = w * 0.36, bh = w * 0.1, x = (w - bw) / 2, y = h * 0.78;
    const rc = document.createElementNS(NS, "rect");
    rc.setAttribute("x", String(x)); rc.setAttribute("y", String(y)); rc.setAttribute("width", String(bw)); rc.setAttribute("height", String(bh));
    rc.setAttribute("rx", String(style === "pill" ? bh / 2 : w / 80)); rc.setAttribute("fill", bg);
    g.appendChild(rc);
    const t = document.createElementNS(NS, "text");
    t.setAttribute("x", String(w / 2 + (old ? bw * 0.12 : 0))); t.setAttribute("y", String(y + bh * 0.68)); t.setAttribute("text-anchor", "middle");
    t.setAttribute("font-family", fam); t.setAttribute("font-weight", "700"); t.setAttribute("font-size", String(bh * 0.5)); t.setAttribute("fill", fg);
    t.textContent = price; g.appendChild(t);
    if (old) {
      const o = document.createElementNS(NS, "text");
      o.setAttribute("x", String(x + bw * 0.22)); o.setAttribute("y", String(y + bh * 0.66)); o.setAttribute("text-anchor", "middle");
      o.setAttribute("font-family", fam); o.setAttribute("font-size", String(bh * 0.36)); o.setAttribute("fill", fg);
      o.setAttribute("text-decoration", "line-through"); o.setAttribute("opacity", "0.7");
      o.textContent = old; g.appendChild(o);
    }
  }
  return wrapNew(svg, g, `Giá ${price}`);
}

// ── export ───────────────────────────────────────────────────────────────────
async function toDataUrl(url: string): Promise<string> {
  const same = new URL(url, location.href).origin === location.origin;
  const r = await fetch(url, same ? { credentials: "include" } : { mode: "cors", credentials: "omit" });
  if (!r.ok) throw new Error(`tải ${url.slice(0, 60)} lỗi ${r.status}`);
  const b = await r.blob();
  return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error); fr.readAsDataURL(b); });
}

/** Inline Google Fonts (@import → @font-face with data: URLs) so the SVG renders the same inside <img>. */
async function embedFonts(svg: SVGSVGElement) {
  const families = new Set(fontsInDoc(svg).filter((f) => !GENERIC.has(f.toLowerCase())));
  const st = svg.querySelector("style");
  const urls = new Set<string>();
  (st?.textContent || "").replace(/@import url\(['"]?([^'")]+)['"]?\);?/g, (_m, u) => { urls.add(u); return ""; });
  families.forEach((f) => { if (![...urls].some((u) => u.includes(`family=${f.replace(/ /g, "+")}`))) urls.add(gfUrl(f)); });
  let css = "";
  for (const u of urls) {
    try {
      const r = await fetch(u);
      if (!r.ok) continue;
      let t = await r.text();
      // keep only latin / latin-ext / vietnamese subsets (each block is preceded by a /* subset */ comment)
      const blocks = t.split(/(?=\/\*\s*[\w-]+\s*\*\/)/);
      if (blocks.length > 1) t = blocks.filter((bk) => /^\/\*\s*(latin|latin-ext|vietnamese)\s*\*\//.test(bk.trim())).join("\n");
      const files = Array.from(new Set(t.match(/https:\/\/fonts\.gstatic\.com\/[^)'"]+/g) || []));
      // only latin + latin-ext subsets keep the size sane
      for (const f of files) {
        try { t = t.split(f).join(await toDataUrl(f)); } catch { /* leave remote */ }
      }
      css += t;
    } catch { /* skip font */ }
  }
  const rest = (st?.textContent || "").replace(/@import url\([^)]*\);?/g, "");
  const ns = document.createElementNS(NS, "style");
  ns.textContent = css + rest;
  if (st) st.replaceWith(ns);
  else svg.insertBefore(ns, svg.firstChild);
}

/** Self-contained SVG string (images + fonts inlined, editor attributes dropped). */
export async function standaloneSvg(live: SVGSVGElement): Promise<string> {
  const svg = live.cloneNode(true) as SVGSVGElement;
  svg.querySelectorAll("[display='none']").forEach((e) => e.remove());
  const cache = new Map<string, string>();
  for (const im of Array.from(svg.querySelectorAll("image"))) {
    const h = im.getAttribute("href") || im.getAttribute("xlink:href") || "";
    if (!h || h.startsWith("data:")) continue;
    const abs = new URL(h, location.href).href;
    if (!cache.has(abs)) cache.set(abs, await toDataUrl(abs));
    im.setAttribute("href", cache.get(abs)!);
  }
  await embedFonts(svg);
  svg.removeAttribute("style"); svg.removeAttribute("class");
  svg.setAttribute("xmlns", NS);
  const { w, h } = viewBox(live);
  svg.setAttribute("width", String(w)); svg.setAttribute("height", String(h));
  return new XMLSerializer().serializeToString(svg);
}

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("render SVG lỗi")); i.src = src; });
}

/** Render to PNG at outW×outH. Same aspect → straight draw. Different aspect →
 *  design is drawn whole (never stretched) and the extra margin is filled by
 *  extending the background (mirrored edge strip, softly blurred). */
export async function renderPng(svgText: string, vb: { w: number; h: number }, outW: number, outH: number): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
  try {
    const img = await loadImg(url);
    await new Promise((r) => setTimeout(r, 60));
    const cv = document.createElement("canvas");
    cv.width = outW; cv.height = outH;
    const ctx = cv.getContext("2d")!;
    const k = Math.min(outW / vb.w, outH / vb.h);
    const dw = vb.w * k, dh = vb.h * k, dx = (outW - dw) / 2, dy = (outH - dh) / 2;
    if (Math.abs(dw - outW) > 1 || Math.abs(dh - outH) > 1) {
      // background extension (never stretch the design): average edge colour, then the
      // outermost 4% strip stretched + blurred, drawn with overscan so the blur has no clear edge.
      const side = dw < outW;
      const probe = document.createElement("canvas");
      probe.width = side ? 4 : 64; probe.height = side ? 64 : 4;
      const pc = probe.getContext("2d")!;
      const avg = (sx: number, sy: number, sw: number, sh: number) => {
        pc.clearRect(0, 0, probe.width, probe.height);
        pc.drawImage(img, sx, sy, sw, sh, 0, 0, probe.width, probe.height);
        const d = pc.getImageData(0, 0, probe.width, probe.height).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
        return `rgb(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)})`;
      };
      const strip = 0.04, ov = 80;
      if (side) {
        ctx.fillStyle = avg(0, 0, vb.w * strip, vb.h); ctx.fillRect(0, 0, dx + 2, outH);
        ctx.fillStyle = avg(vb.w * (1 - strip), 0, vb.w * strip, vb.h); ctx.fillRect(dx + dw - 2, 0, outW - dx - dw + 2, outH);
        ctx.filter = "blur(14px)";
        ctx.drawImage(img, 0, 0, vb.w * strip, vb.h, -ov, dy, dx + ov + 4, dh);
        ctx.drawImage(img, vb.w * (1 - strip), 0, vb.w * strip, vb.h, dx + dw - 4, dy, outW - dx - dw + ov + 4, dh);
      } else {
        ctx.fillStyle = avg(0, 0, vb.w, vb.h * strip); ctx.fillRect(0, 0, outW, dy + 2);
        ctx.fillStyle = avg(0, vb.h * (1 - strip), vb.w, vb.h * strip); ctx.fillRect(0, dy + dh - 2, outW, outH - dy - dh + 2);
        ctx.filter = "blur(14px)";
        ctx.drawImage(img, 0, 0, vb.w, vb.h * strip, dx, -ov, dw, dy + ov + 4);
        ctx.drawImage(img, 0, vb.h * (1 - strip), vb.w, vb.h * strip, dx, dy + dh - 4, dw, outH - dy - dh + ov + 4);
      }
      ctx.filter = "none";
    }
    ctx.drawImage(img, dx, dy, dw, dh);
    return await new Promise<Blob>((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error("xuất PNG lỗi"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}
