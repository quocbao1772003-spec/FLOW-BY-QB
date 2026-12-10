import { COMMON_UNIFORMS, compose } from './common';
import { ShaderDef, UniformDef, defaultsOf, hexToRgba } from './types';

/**
 * Pattern shaders (SPEC 5.10 table: animal_leopard, animal_cow, horizontal_stripe, lace_floral).
 *
 * These are ART shaders: they fill a drawn overlay (a paint op / stroke / region) with an opaque two-colour
 * pattern, flat (no dome shading and no gloss), so they sit on top of a gel photo-swatch without double-lighting
 * it. `color` is the ground, `color2` the ink. Coordinates are in px of the paint area (`size`), cuticle at y = 0.
 * Gel finishes (shimmer, cat-eye, ...) are NOT replaced by these; see catalog.ts for how pattern shades use them.
 */

const PATTERN_UNIFORMS: UniformDef[] = [
  ...COMMON_UNIFORMS,
  { name: 'color2', type: 'float4', default: [0.17, 0.1, 0.08, 1], doc: 'Pattern ink colour, RGBA 0..1.' },
  { name: 'scale', type: 'float', default: 38, min: 6, max: 160, doc: 'Pattern repeat size in px (rosette cell / blob size / stripe period / lace tile).' },
  { name: 'seed', type: 'float', default: 1, min: 0, max: 100, doc: 'Random seed (same seed = same pattern).' },
  { name: 'softness', type: 'float', default: 0.04, min: 0.005, max: 0.3, doc: 'Edge softness of the ink (fraction of the repeat).' },
];

const PATTERN_DECL = 'uniform float4 color2;\nuniform float scale;\nuniform float seed;\nuniform float softness;\n';

function withExtras(extra: UniformDef[]): UniformDef[] {
  return [...PATTERN_UNIFORMS, ...extra];
}

/** Animal leopard: jittered cellular rosettes (broken ring, lighter centre) plus small satellite spots. */
export const leopard: ShaderDef = {
  id: 'leopard',
  uniforms: withExtras([
    { name: 'ringWidth', type: 'float', default: 0.07, min: 0.02, max: 0.2, doc: 'Rosette ring thickness (fraction of the cell).' },
    { name: 'ringGap', type: 'float', default: 0.55, min: 0, max: 1, doc: 'How broken the rosette rings are (0 closed, 1 mostly gaps).' },
    { name: 'spots', type: 'float', default: 0.6, min: 0, max: 1, doc: 'Density of small satellite spots.' },
  ]),
  sksl: compose(PATTERN_DECL + 'uniform float ringWidth;\nuniform float ringGap;\nuniform float spots;\n', `
half4 main(float2 p) {
  float2 g = p / scale;
  float2 ip = floor(g);
  float2 fp = fract(g);
  float best = 1e3;
  float2 toC = float2(0.0);
  float cid = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      float2 id = ip + float2(float(i), float(j));
      float2 c = float2(float(i), float(j)) + 0.5 + (hash22(id + seed * 3.7) - 0.5) * 0.72;
      float d = length(c - fp);
      if (d < best) { best = d; toC = fp - c; cid = hash21(id + seed * 9.1 + 2.0); }
    }
  }
  float ang = atan(toC.y, toC.x);
  float r0 = 0.2 + 0.12 * cid;
  float rr = r0 * (1.0 + 0.5 * (vnoise(float2(ang * 1.2 + cid * 11.0, cid * 7.0 + seed)) - 0.5));
  float ring = smoothstep(ringWidth + softness, ringWidth - softness * 0.5, abs(best - rr));
  float gap = smoothstep(0.30, 0.55, vnoise(float2(ang * 1.6 + cid * 13.0, 3.0 + cid * 5.0 + seed)));
  ring *= mix(1.0, gap, ringGap);
  float inner = smoothstep(rr * 0.85, rr * 0.4, best);
  float2 sp = p / (scale * 0.42) + seed * 5.0;
  float dots = flakeField(sp, seed, 0.28, 0.32 * spots) * smoothstep(rr * 1.25, rr * 1.5, best);
  float3 col = mix(color.rgb, mix(color.rgb, color2.rgb, 0.2), inner);
  col = mix(col, color2.rgb, clamp(max(ring, dots), 0.0, 1.0));
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`),
};

/** Animal cow: thresholded low-frequency noise gives irregular patches with soft-but-crisp edges. */
export const cow: ShaderDef = {
  id: 'cow',
  uniforms: withExtras([
    { name: 'coverage', type: 'float', default: 0.42, min: 0.1, max: 0.8, doc: 'Fraction of the surface covered by the ink patches.' },
    { name: 'stretch', type: 'float', default: 1.25, min: 0.6, max: 2.5, doc: 'Patch elongation along the nail (1 = round blobs).' },
  ]),
  sksl: compose(PATTERN_DECL + 'uniform float coverage;\nuniform float stretch;\n', `
half4 main(float2 p) {
  float2 q = float2(p.x, p.y / stretch) / scale;
  float n = vnoise(q * 1.1 + seed * 5.0) * 0.55 + vnoise(q * 2.3 + seed * 11.0) * 0.30 + vnoise(q * 4.7 + seed * 17.0) * 0.15;
  float th = mix(0.64, 0.36, clamp(coverage, 0.0, 1.0));
  float w = softness * 0.35;
  float m = smoothstep(th - w, th + w, n);
  float3 col = mix(color.rgb, color2.rgb, m);
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`),
};

/** Horizontal stripe: bars across the nail (angle 0), optional tilt and hand-drawn wobble. */
export const stripe: ShaderDef = {
  id: 'stripe',
  uniforms: withExtras([
    { name: 'duty', type: 'float', default: 0.45, min: 0.1, max: 0.9, doc: 'Ink share of each period.' },
    { name: 'angle', type: 'float', default: 0, min: -90, max: 90, doc: 'Stripe tilt in degrees (0 = bars run across the nail).' },
    { name: 'wobble', type: 'float', default: 0, min: 0, max: 1, doc: 'Hand-drawn irregularity of the bar edges.' },
  ]),
  sksl: compose(PATTERN_DECL + 'uniform float duty;\nuniform float angle;\nuniform float wobble;\n', `
half4 main(float2 p) {
  float a = radians(angle);
  float2 d = float2(sin(a), cos(a));
  float t = dot(p, d) / scale + seed * 0.37;
  t += wobble * (vnoise(p / (scale * 1.7) + seed) - 0.5) * 0.9;
  float f = fract(t);
  float m = smoothstep(0.0, softness, f) * (1.0 - smoothstep(duty, duty + softness, f));
  float3 col = mix(color.rgb, color2.rgb, m);
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`),
};

/** Lace floral: half-drop lattice of five-petal flowers with a scalloped outline, inner ring, centre and side dots. */
export const lace: ShaderDef = {
  id: 'lace',
  uniforms: withExtras([
    { name: 'lineWidth', type: 'float', default: 0.028, min: 0.008, max: 0.09, doc: 'Lace thread thickness (fraction of the tile).' },
    { name: 'petals', type: 'float', default: 5, min: 3, max: 9, doc: 'Petal count per flower (rounded).' },
  ]),
  sksl: compose(PATTERN_DECL + 'uniform float lineWidth;\nuniform float petals;\n', `
half4 main(float2 p) {
  float2 g = p / scale;
  float row = floor(g.y);
  g.x += 0.5 * mod(row, 2.0);
  float2 q = fract(g) - 0.5;
  float r = length(q);
  float a = atan(q.y, q.x);
  float np = floor(petals + 0.5);
  float lw = lineWidth;
  float flower = 0.29 + 0.085 * cos(np * a + seed);
  float outline = smoothstep(lw + softness, lw, abs(r - flower));
  float scallop = 0.19 + 0.04 * cos(np * 2.0 * a + seed);
  float inner = smoothstep(lw * 0.8 + softness, lw * 0.8, abs(r - scallop)) * 0.85;
  float centre = smoothstep(0.075 + softness, 0.075 - softness, r);
  float corner = smoothstep(0.06 + softness, 0.06 - softness, length(float2(abs(q.x) - 0.5, q.y)));
  float m = clamp(max(max(outline, inner), max(centre, corner)), 0.0, 1.0);
  float3 col = mix(color.rgb, color2.rgb, m);
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`),
};

export type PatternShaderId = 'leopard' | 'cow' | 'stripe' | 'lace';
export type PatternId = 'animal_leopard' | 'animal_cow' | 'horizontal_stripe' | 'lace_floral';

export interface PatternColorway {
  id: string;
  name: string;
  /** ground colour */
  base: string;
  /** ink colour */
  ink: string;
}

export interface PatternDef {
  /** BR-005 pattern id */
  id: PatternId;
  name: string;
  shader: PatternShaderId;
  /** Uniform overrides that define the look of the pattern (scale, coverage, ...). */
  params: Record<string, number>;
  /** 3 colourways per pattern (SPEC 5.8). */
  colorways: PatternColorway[];
}

export const PATTERNS: PatternDef[] = [
  {
    id: 'animal_leopard',
    name: 'Animal Leopard',
    shader: 'leopard',
    params: { scale: 40, ringWidth: 0.07, ringGap: 0.55, spots: 0.6 },
    colorways: [
      { id: 'sand', name: 'Sand Leopard', base: '#E3C29A', ink: '#4A3022' },
      { id: 'blush', name: 'Blush Leopard', base: '#F2C9CC', ink: '#7A3B4C' },
      { id: 'snow', name: 'Snow Leopard', base: '#E6E4EA', ink: '#4D4F5C' },
    ],
  },
  {
    id: 'animal_cow',
    name: 'Animal Cow',
    shader: 'cow',
    params: { scale: 46, coverage: 0.42, stretch: 1.25 },
    colorways: [
      { id: 'classic', name: 'Classic Cow', base: '#F6F3EE', ink: '#1E1A1C' },
      { id: 'cocoa', name: 'Cocoa Cow', base: '#F1E3D3', ink: '#5B3A2B' },
      { id: 'berry', name: 'Berry Cow', base: '#F7E9EE', ink: '#8E2F57' },
    ],
  },
  {
    id: 'horizontal_stripe',
    name: 'Horizontal Stripe',
    shader: 'stripe',
    params: { scale: 34, duty: 0.45, angle: 0, wobble: 0.15 },
    colorways: [
      { id: 'sailor', name: 'Sailor Stripe', base: '#F5F2EE', ink: '#1F2F5C' },
      { id: 'rose', name: 'Rose Stripe', base: '#F7DDE3', ink: '#C14B6E' },
      { id: 'mono', name: 'Mono Stripe', base: '#F4F3F4', ink: '#1C1B20' },
    ],
  },
  {
    id: 'lace_floral',
    name: 'Lace Floral',
    shader: 'lace',
    params: { scale: 44, lineWidth: 0.028, petals: 5 },
    colorways: [
      { id: 'ivory', name: 'Ivory Lace', base: '#F4E6DC', ink: '#FFFDF9' },
      { id: 'noir', name: 'Noir Lace', base: '#2B2630', ink: '#EFE6EE' },
      { id: 'orchid', name: 'Orchid Lace', base: '#C9A9E4', ink: '#FBF4FF' },
    ],
  },
];

export const getPattern = (id: string): PatternDef | undefined => PATTERNS.find((p) => p.id === id);

const PATTERN_SHADERS: Record<PatternShaderId, ShaderDef> = { leopard, cow, stripe, lace };

export interface PatternOptions {
  /** ground colour '#RRGGBB' */
  base?: string;
  /** ink colour '#RRGGBB' */
  ink?: string;
  /** any shader uniform by name (scale, seed, softness, coverage, ...); clamped to its declared range */
  [uniform: string]: number | string | undefined;
}

const clamp = (u: UniformDef, v: number): number => Math.min(u.max ?? Infinity, Math.max(u.min ?? -Infinity, v));

/**
 * Pure builder of the uniform values for a pattern shader: ground/ink hex -> color/color2, every other numeric
 * option clamped to the uniform's min/max. Unknown names are ignored. Feed the result to `packUniforms(def, values)`.
 */
export function patternUniforms(id: PatternId | PatternShaderId, opts: PatternOptions = {}): Record<string, number | number[]> {
  const pat = PATTERNS.find((x) => x.id === id || x.shader === id);
  const shaderId = (pat?.shader ?? id) as PatternShaderId;
  const def = PATTERN_SHADERS[shaderId];
  if (!def) throw new Error(`unknown pattern: ${id}`);
  const out: Record<string, number | number[]> = {};
  const merged: PatternOptions = { ...(pat?.params ?? {}), ...opts };
  if (merged.base) out.color = hexToRgba(merged.base);
  if (merged.ink) out.color2 = hexToRgba(merged.ink);
  for (const u of def.uniforms) {
    if (u.type !== 'float' || u.name === 'gloss' || u.name === 'edge' || u.name === 'taper') continue;
    const v = merged[u.name];
    if (typeof v === 'number' && Number.isFinite(v)) out[u.name] = clamp(u, v);
  }
  return out;
}

/** Uniform values of one named colourway of a pattern (defaults of the shader fill the rest). */
export function patternColorwayUniforms(id: PatternId, colorwayId: string, opts: PatternOptions = {}): Record<string, number | number[]> {
  const pat = getPattern(id);
  const cw = pat?.colorways.find((c) => c.id === colorwayId);
  if (!pat || !cw) throw new Error(`unknown pattern colourway: ${id}/${colorwayId}`);
  return patternUniforms(id, { base: cw.base, ink: cw.ink, ...opts });
}

/** Defaults of a pattern shader keyed by uniform name (handy for UI sliders). */
export const patternDefaults = (shader: PatternShaderId): Record<string, number[]> => defaultsOf(PATTERN_SHADERS[shader]);
