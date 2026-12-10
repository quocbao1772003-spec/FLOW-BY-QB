/* Clawzy tray renderer (Flowboard "Thẻ mới" mode 2, Owner 10/12/2026).
 *
 * Headless port of the Clawzy (nail-studio) renderer: nail outlines + Handora 2x5 tip alignment from
 * @nailstudio/nail-engine (vendor/nail-engine, copied as is) and the composable SkSL gel finishes +
 * pattern shaders from @nailstudio/nail-finish (vendor/nail-finish/shaders, copied as is), drawn with
 * canvaskit-wasm in Node exactly like packages/nail-finish/scripts/render.ts does.
 *
 * Input: one JSON spec on stdin (or a file path as argv[2]); output: PNG written to spec.out.
 * White background, no shadow under the nails (Owner rule for white flat-lays), cuticle at the top,
 * pointed free edge at the bottom, thumb left -> pinky right in both rows.
 */
import * as fs from 'fs';
import * as path from 'path';
import { generateHand, tenSet, frenchTipPath, type ShapeName, type LengthName, type NailGeometry } from '../vendor/nail-engine';
import { composeFinish, type FinishSpec, type BaseId, type EffectName, type SurfaceId, BASES, EFFECT_NAMES, SURFACES } from '../vendor/nail-finish/shaders/compose';
import { SHADERS, packUniforms, hexToRgba } from '../vendor/nail-finish/shaders';
import { patternUniforms } from '../vendor/nail-finish/shaders/patterns';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CanvasKitInit = require('canvaskit-wasm');

export interface Layer { hex: string; finish?: BaseId; effects?: EffectName[]; surface?: SurfaceId }
export interface NailSpec {
  base: Layer;
  /** colour fades from base (cuticle) into this colour toward the free edge ("tip") or the reverse */
  ombre?: Layer & { dir?: 'tip' | 'cuticle'; start?: number; end?: number };
  /** French tip band: classic | deep | slanted | vTip, t = where the smile line meets the sides (0.3..0.95) */
  french?: Layer & { style?: 'classic' | 'deep' | 'slanted' | 'vTip'; t?: number };
  /** staggered dot grid (Owner: regular grid, never random) */
  dots?: { hex: string; size?: number; gap?: number; from?: number; to?: number };
  /** flat art pattern shader */
  pattern?: { id: 'leopard' | 'cow' | 'stripe' | 'lace'; hex: string; hex2: string; scale?: number; seed?: number; area?: 'all' | 'tip' | 'cuticle' };
  /** straight lines across the nail (gold / silver / colour), y = 0 cuticle .. 1 tip */
  lines?: { hex: string; y: number; angle?: number; width?: number; metal?: boolean }[];
}
export interface TraySpec {
  shape?: string; length?: string; size?: number; seed?: number; out: string;
  top: NailSpec[]; bottom: NailSpec[];
}

const SHAPE_MAP: Record<string, ShapeName> = {
  almond: 'Almond', square: 'Square', coffin: 'Coffin', stiletto: 'Stiletto', oval: 'Round', round: 'Round',
};
const TAPER: Record<string, number> = { Almond: 1, AlmondSlim: 1, Stiletto: 1, Round: 0.8, Coffin: 0.4, Square: 0 };
const LENGTH_MAP: Record<string, LengthName> = { short: 'Short', medium: 'Medium', long: 'Long', xl: 'XL', 'extra long': 'XL' };

function hexOk(h: string | undefined, dflt = '#f2d4cf'): string {
  return typeof h === 'string' && /^#?[0-9a-fA-F]{6}$/.test(h.trim()) ? '#' + h.trim().replace('#', '') : dflt;
}
function finishOf(l: Layer): FinishSpec {
  const base = BASES.includes(l.finish as BaseId) ? (l.finish as BaseId) : 'cream';
  const effects = (l.effects ?? []).filter((e) => EFFECT_NAMES.includes(e) || e === 'glitter:fine');
  const surface = SURFACES.includes(l.surface as SurfaceId) ? (l.surface as SurfaceId) : 'glossy';
  return { base, effects, surface };
}

/** The v5.2 tonal body darkens mid-tones (~20%) for the in-app dome look; a white-background product
 * tray must read as the palette hex (Owner: clean bright colours), so lift the input toward white. */
function lift(c: [number, number, number, number], l: Layer): [number, number, number, number] {
  const fx = l.effects ?? [];
  const k = fx.some((e) => e.startsWith('chrome') || e === 'metallic') ? 0.08 : fx.some((e) => e.startsWith('cateye')) ? 0.4 : 0.26;
  return [c[0] + (1 - c[0]) * k, c[1] + (1 - c[1]) * k, c[2] + (1 - c[2]) * k, c[3]];
}

export async function render(spec: TraySpec): Promise<{ out: string; width: number; height: number }> {
  const wasmDir = path.dirname(require.resolve('canvaskit-wasm/bin/canvaskit.wasm'));
  const CK: any = await CanvasKitInit({ locateFile: (f: string) => path.join(wasmDir, f) });
  const size = Math.max(512, Math.min(4096, Math.round(spec.size ?? 2048)));
  const shape = SHAPE_MAP[String(spec.shape ?? 'almond').toLowerCase()] ?? 'Almond';
  const length = LENGTH_MAP[String(spec.length ?? 'medium').toLowerCase()] ?? 'Medium';
  const taper = TAPER[shape] ?? 1;
  const set = tenSet({ shape, length, hand: 'Left', canvas: size, designs: ['A', 'B', 'C', 'D', 'E'], seed: spec.seed ?? 1 });
  // tenSet keeps the tips on the Handora 514/838 baselines of a 1080 canvas: centre the block vertically
  const all = [...set.top, ...set.bottom];
  const minY = Math.min(...all.map((p) => p.bounds.minY)), maxY = Math.max(...all.map((p) => p.bounds.maxY));
  const minX = Math.min(...all.map((p) => p.bounds.minX)), maxX = Math.max(...all.map((p) => p.bounds.maxX));
  // fill the square like the Handora white flat-lays: block ~88% wide, centred
  const fit = Math.min((0.88 * size) / (maxX - minX), (0.8 * size) / (maxY - minY));
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const at = (x: number, y: number) => [(x - cx) * fit + size / 2, (y - cy) * fit + size / 2];
  const geoms: NailGeometry[] = generateHand(shape, length, 'Left');

  const surface = CK.MakeSurface(size, size);
  if (!surface) throw new Error('canvaskit surface failed');
  const canvas = surface.getCanvas();
  canvas.clear(CK.Color(255, 255, 255, 1));
  const effects: any[] = [];
  const effectFor = (sksl: string) => {
    const fx = CK.RuntimeEffect.Make(sksl);
    if (!fx) throw new Error('shader compile failed');
    effects.push(fx);
    return fx;
  };
  const fxCache = new Map<string, any>();
  const finishShader = (l: Layer, w: number, h: number, seed: number) => {
    const def = composeFinish(finishOf(l));
    let fx = fxCache.get(def.id);
    if (!fx) { fx = effectFor(def.sksl); fxCache.set(def.id, fx); }
    return fx.makeShader(packUniforms(def, {
      size: [w, h], color: lift(hexToRgba(hexOk(l.hex)), l), taper, seed, gloss: 0.8, edge: 0.55,
    }));
  };

  const drawNail = (n: NailSpec, geom: NailGeometry, px: number, py: number, s: number, seed: number) => {
    const w = geom.width * s, h = geom.height * s;
    const nailPath = CK.Path.MakeFromSVGString(geom.path);
    nailPath.transform(CK.Matrix.scaled(s, s));
    const paint = new CK.Paint(); paint.setAntiAlias(true);
    canvas.save();
    canvas.translate(px, py);
    canvas.clipPath(nailPath, CK.ClipOp.Intersect, true);
    const rect = CK.LTRBRect(-2, -2, w + 2, h + 2);
    // 1. base gel
    let sh = finishShader(n.base, w, h, seed); paint.setShader(sh); canvas.drawRect(rect, paint); sh.delete();
    // 2. ombre: second gel faded in with a vertical alpha ramp (same lighting as the base)
    if (n.ombre) {
      const toTip = (n.ombre.dir ?? 'tip') === 'tip';
      const a = Math.max(0, Math.min(1, n.ombre.start ?? 0.25)), b = Math.max(a + 0.05, Math.min(1, n.ombre.end ?? 0.9));
      canvas.saveLayer(null, rect);
      sh = finishShader(n.ombre, w, h, seed + 3); paint.setShader(sh); canvas.drawRect(rect, paint); sh.delete();
      const ramp = CK.Shader.MakeLinearGradient([0, a * h], [0, b * h],
        toTip ? [CK.Color(0, 0, 0, 0), CK.Color(0, 0, 0, 1)] : [CK.Color(0, 0, 0, 1), CK.Color(0, 0, 0, 0)], null, CK.TileMode.Clamp);
      const mp = new CK.Paint(); mp.setShader(ramp); mp.setBlendMode(CK.BlendMode.DstIn); canvas.drawRect(rect, mp);
      mp.delete(); ramp.delete();
      canvas.restore();
    }
    // 3. pattern (flat art): whole nail, or only the tip / cuticle half
    if (n.pattern && (SHADERS as any)[n.pattern.id]) {
      const def = (SHADERS as any)[n.pattern.id];
      const fx = fxCache.get(def.id) ?? effectFor(def.sksl); fxCache.set(def.id, fx);
      const vals = { size: [w, h], ...patternUniforms(n.pattern.id, { base: hexOk(n.pattern.hex), ink: hexOk(n.pattern.hex2, '#2b1a14'), scale: (n.pattern.scale ?? 0.32) * w, seed: n.pattern.seed ?? seed }) };
      const ps = fx.makeShader(packUniforms(def, vals));
      const pp = new CK.Paint(); pp.setAntiAlias(true); pp.setShader(ps);
      canvas.save();
      if (n.pattern.area === 'tip') canvas.clipRect(CK.LTRBRect(-2, h * 0.55, w + 2, h + 2), CK.ClipOp.Intersect, true);
      if (n.pattern.area === 'cuticle') canvas.clipRect(CK.LTRBRect(-2, -2, w + 2, h * 0.45), CK.ClipOp.Intersect, true);
      canvas.drawRect(rect, pp); canvas.restore(); pp.delete(); ps.delete();
    }
    // 4. French tip: smile line curving down along the free edge (nail-engine frenchTipPath)
    if (n.french) {
      const tip = frenchTipPath(geom, { style: n.french.style ?? 'classic', t: n.french.t ?? 0.74 });
      const tp = CK.Path.MakeFromSVGString(tip.path); tp.transform(CK.Matrix.scaled(s, s));
      canvas.save(); canvas.clipPath(tp, CK.ClipOp.Intersect, true);
      sh = finishShader(n.french, w, h, seed + 7); paint.setShader(sh); canvas.drawRect(rect, paint); sh.delete();
      canvas.restore(); tp.delete();
    }
    // 5. straight lines (metal = gold/silver highlight along the line)
    for (const ln of n.lines ?? []) {
      const lp = new CK.Paint(); lp.setAntiAlias(true); lp.setStyle(CK.PaintStyle.Stroke);
      lp.setStrokeWidth(Math.max(1.5, (ln.width ?? 0.04) * w)); lp.setStrokeCap(CK.StrokeCap.Round);
      const c = hexToRgba(hexOk(ln.hex, '#c9a24a'));
      if (ln.metal) {
        const g = CK.Shader.MakeLinearGradient([0, 0], [w, 0], [CK.Color4f(c[0] * 0.7, c[1] * 0.7, c[2] * 0.7, 1), CK.Color4f(Math.min(1, c[0] * 1.35), Math.min(1, c[1] * 1.35), Math.min(1, c[2] * 1.35), 1), CK.Color4f(c[0] * 0.8, c[1] * 0.8, c[2] * 0.8, 1)], [0, 0.45, 1], CK.TileMode.Clamp);
        lp.setShader(g);
      } else lp.setColor(CK.Color4f(c[0], c[1], c[2], 1));
      const y = Math.max(0, Math.min(1, ln.y)) * h, t = Math.tan(((ln.angle ?? 0) * Math.PI) / 180) * w / 2;
      canvas.drawLine(-4, y - t, w + 4, y + t, lp); lp.delete();
    }
    // 6. dots: staggered regular grid (Owner 04/12: rows/columns straight, offset every other row)
    if (n.dots) {
      const dp = new CK.Paint(); dp.setAntiAlias(true);
      const c = hexToRgba(hexOk(n.dots.hex, '#ffffff')); dp.setColor(CK.Color4f(c[0], c[1], c[2], 1));
      const r = Math.max(1.5, (n.dots.size ?? 0.06) * w), gap = Math.max(r * 2.6, (n.dots.gap ?? 0.24) * w);
      const y0 = (n.dots.from ?? 0.12) * h, y1 = (n.dots.to ?? 0.95) * h;
      let row = 0;
      for (let y = y0; y <= y1; y += gap * 0.866, row++) {
        for (let x = (row % 2 ? gap / 2 : 0) + (w % gap) / 2; x <= w; x += gap) canvas.drawCircle(x, y, r, dp);
      }
      // soft highlight on each dot so it takes the same light as the gel
      dp.setColor(CK.Color(255, 255, 255, 0.35)); row = 0;
      for (let y = y0; y <= y1; y += gap * 0.866, row++) {
        for (let x = (row % 2 ? gap / 2 : 0) + (w % gap) / 2; x <= w; x += gap) canvas.drawCircle(x - r * 0.3, y - r * 0.35, r * 0.28, dp);
      }
      dp.delete();
    }
    canvas.restore();
    // hairline rim so a white nail still reads on the white background (no drop shadow)
    const rim = new CK.Paint(); rim.setAntiAlias(true); rim.setStyle(CK.PaintStyle.Stroke); rim.setStrokeWidth(Math.max(1, size / 1400));
    rim.setColor(CK.Color(0, 0, 0, 0.10));
    canvas.save(); canvas.translate(px, py); canvas.drawPath(nailPath, rim); canvas.restore();
    rim.delete(); paint.delete(); nailPath.delete();
  };

  const rows: [typeof set.top, NailSpec[]][] = [[set.top, spec.top], [set.bottom, spec.bottom]];
  rows.forEach(([placed, nails], ri) => {
    placed.forEach((p, i) => {
      const n = nails[i] ?? nails[nails.length - 1] ?? { base: { hex: '#f2d4cf' } };
      const [x, y] = at(p.x, p.y);
      drawNail(n, geoms[i], x, y, p.scale * fit, (spec.seed ?? 1) * 10 + ri * 5 + i);
    });
  });

  const img = surface.makeImageSnapshot();
  const bytes = img.encodeToBytes();
  fs.mkdirSync(path.dirname(path.resolve(spec.out)), { recursive: true });
  fs.writeFileSync(spec.out, Buffer.from(bytes));
  img.delete(); surface.delete(); effects.forEach((e) => e.delete());
  return { out: spec.out, width: size, height: size };
}

async function main() {
  const raw = process.argv[2] ? fs.readFileSync(process.argv[2], 'utf8') : fs.readFileSync(0, 'utf8');
  const spec = JSON.parse(raw) as TraySpec;
  if (!spec.out) throw new Error('spec.out missing');
  if (!Array.isArray(spec.top) || !Array.isArray(spec.bottom)) throw new Error('spec.top / spec.bottom must be arrays of 5 nails');
  const r = await render(spec);
  process.stdout.write(JSON.stringify({ ok: true, ...r }) + '\n');
}
if (require.main === module) main().catch((e) => { process.stdout.write(JSON.stringify({ ok: false, error: String(e && e.message || e) }) + '\n'); process.exit(1); });
