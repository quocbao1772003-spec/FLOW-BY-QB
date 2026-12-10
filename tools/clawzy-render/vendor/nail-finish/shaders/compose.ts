import { COMMON_UNIFORMS, compose } from './common';
import { ShaderDef, UniformDef } from './types';

/**
 * Composable finish (FINISH-TAXONOMY.md, Owner 2026-12-03): base x effects[] x surface.
 * Mirrors design/mockups/_build/gel_shader.py `shade_c` (the reference renderer for the review sheets).
 *
 *   base     cream | jelly | crelly | neon
 *   effects  shimmer[:pearl] | glitter[:fine|hex|shell] | metallic | chrome[:aurora|glazed]
 *            | cateye[:diamond|moonlight|rainbow|velvet] | holo | duochrome | flash      (0..n, in order)
 *   surface  glossy | matte | satin | sugar | speckled[:granite] | velvet[:sweater]
 *
 * The SkSL is generated per spec (only the stages a spec uses are emitted), so each combination is one
 * RuntimeEffect. Every combination keeps the v5.2 body (tonal modelling, soft edge, no ring) and the v5
 * segmented specular; matte / sugar / velvet drop the specular, satin dims and broadens it.
 * Jelly / crelly render the coloured gel over a light substrate (opaque output, substrate included).
 */
export type BaseId = 'cream' | 'jelly' | 'crelly' | 'neon';
export type EffectName =
  | 'shimmer' | 'shimmer:pearl'
  | 'glitter' | 'glitter:fine' | 'glitter:hex' | 'glitter:shell'
  | 'metallic' | 'chrome' | 'chrome:aurora' | 'chrome:glazed'
  | 'cateye' | 'cateye:diamond' | 'cateye:moonlight' | 'cateye:rainbow' | 'cateye:velvet'
  | 'holo' | 'duochrome' | 'flash';
export type SurfaceId = 'glossy' | 'matte' | 'satin' | 'sugar' | 'speckled' | 'speckled:granite' | 'velvet' | 'velvet:sweater';

export interface FinishSpec {
  base: BaseId;
  effects?: EffectName[];
  surface?: SurfaceId;
}

export const BASES: BaseId[] = ['cream', 'jelly', 'crelly', 'neon'];
export const EFFECT_NAMES: EffectName[] = [
  'shimmer', 'shimmer:pearl', 'glitter', 'glitter:hex', 'glitter:shell', 'metallic', 'chrome', 'chrome:aurora', 'chrome:glazed',
  'cateye', 'cateye:diamond', 'cateye:moonlight', 'cateye:rainbow', 'cateye:velvet', 'holo', 'duochrome', 'flash',
];
export const SURFACES: SurfaceId[] = ['glossy', 'matte', 'satin', 'sugar', 'speckled', 'speckled:granite', 'velvet', 'velvet:sweater'];

/** Old flat finish ids -> composable spec (same mapping as gel_shader.LEGACY). */
export const LEGACY_FINISH_SPEC: Record<string, FinishSpec> = {
  cream: { base: 'cream' },
  jelly: { base: 'jelly' },
  sheer: { base: 'jelly' },
  matte: { base: 'cream', surface: 'matte' },
  pearl: { base: 'cream', effects: ['shimmer:pearl'] },
  shimmer: { base: 'cream', effects: ['shimmer'] },
  cateye: { base: 'cream', effects: ['cateye'] },
  'cat-eye': { base: 'cream', effects: ['cateye'] },
  glitter: { base: 'jelly', effects: ['glitter'] },
  metallic: { base: 'cream', effects: ['metallic'] },
  chrome: { base: 'cream', effects: ['chrome'] },
  aurora: { base: 'cream', effects: ['chrome:aurora'] },
  sugar: { base: 'cream', surface: 'sugar' },
};

/** 'jelly+glitter:hex/glossy' <-> spec */
export function finishKey(s: FinishSpec): string {
  return [s.base, ...(s.effects ?? [])].join('+') + '/' + (s.surface ?? 'glossy');
}
export function parseFinishKey(k: string): FinishSpec {
  const [left, surface = 'glossy'] = k.split('/');
  const [base, ...effects] = left.split('+');
  if (!BASES.includes(base as BaseId)) throw new Error(`unknown base ${base}`);
  for (const e of effects) if (!EFFECT_NAMES.includes(e as EffectName) && e !== 'glitter:fine') throw new Error(`unknown effect ${e}`);
  if (!SURFACES.includes(surface as SurfaceId)) throw new Error(`unknown surface ${surface}`);
  return { base: base as BaseId, effects: effects as EffectName[], surface: surface as SurfaceId };
}

export const COMPOSE_UNIFORMS: UniformDef[] = [
  ...COMMON_UNIFORMS,
  { name: 'bandColor', type: 'float4', default: [1, 1, 1, 0], doc: 'Cat-eye band colour (alpha 0 = derive from the gel colour).' },
  { name: 'color2', type: 'float4', default: [0, 0, 0, 0], doc: 'Duochrome second colour (alpha 0 = hue-shifted gel colour).' },
  { name: 'seed', type: 'float', default: 1, doc: 'Random seed for particles.' },
  { name: 'flashOn', type: 'float', default: 1, min: 0, max: 1, doc: 'Flash finish: 1 = lit by a flash (bright reflective particles), 0 = room light.' },
];
const DECL = 'uniform float4 bandColor;\nuniform float4 color2;\nuniform float seed;\nuniform float flashOn;\n';

const FN = `
float lum3(float3 c) { return dot(c, float3(0.2126, 0.7152, 0.0722)); }
float3 hsv2rgb(float h, float s, float v) {
  float3 k = clamp(abs(fract(h + float3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
  return v * mix(float3(1.0), k, s);
}
// v5.2 tonal body with per-base strengths (shadow ks, overall km, upper-centre glow kg)
float3 tonalBody(float3 c, float3 n, float edgeAmt, float2 uv, float ks, float km, float kg) {
  float lam = clamp(dot(n, normalize(float3(-0.35, -0.45, 0.82))), 0.0, 1.0);
  float ef = edgeFactor(n);
  float3 deep = c * c * 0.92 + c * 0.04;
  float3 col = c * (0.90 + 0.14 * lam);
  col = mix(col, deep, clamp(ef * edgeAmt * 0.9, 0.0, 0.5));
  float away = clamp(n.x * 0.55 + n.y * 0.83, 0.0, 1.0) * ef;
  col *= 1.0 - 0.14 * away * edgeAmt;
  float ax = acrossX(uv);
  float vv = uv.y * 2.0 - 1.0;
  float rr = clamp(abs(ax), 0.0, 1.0);
  float shd = smoothstep(-0.15, 1.0, -0.62 * ax + 0.70 * vv + 0.22 * rr * rr - 0.02);
  col *= 1.0 - ks * shd;
  float y = lum3(col);
  col = max(float3(0.0), float3(y) + (col - float3(y)) * (1.10 + 0.25 * shd));
  col *= km;
  float glo = exp(-(sq((ax + 0.08 - lightTilt.x * 0.30) / 0.46) + sq((vv + 0.42 - lightTilt.y * 0.24) / 0.34)));
  y = lum3(col);
  float3 lit = (float3(y) + (col - float3(y)) * 0.85) * 1.45;
  return mix(col, lit, kg * glo);
}
// studio environment for chrome / metal (r = reflection direction, y down): sky, sharp dark horizon, ground,
// a soft-box upper left and a strip light on the right
float envMap(float2 r, float soft) {
  float sky = 0.78 + 0.22 * smoothstep(-0.05, -0.75, r.y);
  float gnd = 0.30 - 0.08 * smoothstep(0.2, 0.9, r.y);
  float e = r.y < 0.02 ? sky : gnd;
  e *= 1.0 - 0.85 * exp(-sq((r.y - 0.06) / (0.045 + soft)));
  float box = smoothstep(-0.80 - soft, -0.76 + soft, r.x) * (1.0 - smoothstep(-0.40 - soft, -0.36 + soft, r.x))
            * smoothstep(-0.82 - soft, -0.78 + soft, r.y) * (1.0 - smoothstep(-0.14 - soft, -0.10 + soft, r.y));
  float strip = smoothstep(0.52 - soft, 0.55 + soft, r.x) * (1.0 - smoothstep(0.66 - soft, 0.69 + soft, r.x))
              * smoothstep(-0.55, -0.45, r.y) * (1.0 - smoothstep(0.25, 0.35, r.y));
  return e + 1.25 * box + 0.55 * strip;
}
float hexD(float2 q) { q = abs(q); return max(q.x * 0.866 + q.y * 0.5, q.y); }
// individual flakes: every flake has its own size, rotation and tilt, so each catches the light on its own.
// kind 0 fine round, 1 hexagon, 2 shell chip (iridescent), 3 holographic hexagon. returns rgb + coverage.
float4 flakeLayer(float2 p, float3 n, float cellPx, float cover, float kind, float3 tint, float sd) {
  float2 q = p / cellPx;
  float2 ip = floor(q);
  float2 fp = fract(q);
  float3 L = normalize(float3(-0.45, -0.55, 0.70));
  float3 H = normalize(L + float3(0.0, 0.0, 1.0));
  float4 res = float4(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      float2 g = float2(float(i), float(j));
      float2 id = ip + g;
      float h = hash21(id + sd * 7.13);
      if (h <= cover && res.a <= 0.5) {
      float2 o = hash22(id + sd * 3.7);
      float2 d = g + o - fp;
      float ang = hash21(id + sd * 1.9) * 6.2832;
      float2 r = float2(d.x * cos(ang) - d.y * sin(ang), d.x * sin(ang) + d.y * cos(ang));
      float s = (0.30 + 0.45 * hash21(id + sd * 5.1)) * (hash21(id + sd * 8.3) < 0.35 && kind > 0.5 ? 0.5 : 1.0);
      float dist = kind < 0.5 ? length(r) : (kind < 1.5 || kind > 2.5 ? hexD(r) : length(r) * (1.0 + 0.30 * sin(atan(r.y, r.x) * 5.0 + h * 40.0)));
      float inside = smoothstep(s * 0.5 + 0.03, s * 0.5 - 0.03, dist);
      if (inside > 0.0) {
      float2 t = (hash22(id + sd * 2.3) * 2.0 - 1.0) * 0.42;
      float3 nf = normalize(n + float3(t, 0.0));
      float sp = pow(max(dot(nf, H), 0.0), 60.0) * 5.0;
      float df = max(dot(nf, L), 0.0);
      float3 fc = tint;
      if (kind > 1.5 && kind < 2.5) fc = hsv2rgb(hash21(id + sd), 0.30, 1.0);
      if (kind > 2.5) fc = hsv2rgb(fract((atan(nf.y, nf.x) / 6.2832 + 0.5) * 2.0), 0.75, 1.0);
      float b = 0.42 + 0.38 * df + sp * (kind > 1.5 && kind < 2.5 ? 0.9 : 1.6) + 0.25 * pow(hash21(id + sd * 4.4), 3.0);
      res = float4(fc * b, inside);
      }
      }
    }
  }
  return res;
}
// knit relief (sweater): columns of V stitches, two slanted lobes per cell
float knitH(float2 q) {
  float2 c = float2((q.x + 1.0) / 0.42, (q.y + 1.0) / 0.26);
  float2 f = fract(c) * 2.0 - 1.0;
  float ca = cos(0.55);
  float sa = sin(0.55);
  float2 a = float2((f.x + 0.45) * ca - f.y * sa, (f.x + 0.45) * sa + f.y * ca);
  float2 b = float2((f.x - 0.45) * ca + f.y * sa, -(f.x - 0.45) * sa + f.y * ca);
  float la = sqrt(clamp(1.0 - sq(a.x / 0.48) - sq(a.y / 1.05), 0.0, 1.0));
  float lb = sqrt(clamp(1.0 - sq(b.x / 0.48) - sq(b.y / 1.05), 0.0, 1.0));
  return max(la, lb);
}
`;

function split(e: string): [string, string] {
  const [a, b = 'default'] = e.split(':');
  return [a, b];
}
const f = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

/** magnetic crescent block (shimmer / cat-eye variants), constants inlined per variant */
function crescent(id: string, v: string): string {
  const cat = id === 'cateye';
  if (!cat) {
    return `
  {
    float gn = hash21(floor(p * 1.2) + seed * 1.7) * 2.0 - 1.0;
    col *= 1.0 + 0.16 * gn * light;
    float mb = magCrescent(uv, 0.86, 0.19, 0.12);
    float3 bc = color.rgb * 0.15 + 0.85;
    col *= 1.0 - 0.26 * magValley(uv, 0.68, 0.07);
    col = col * (1.0 - 0.15 * mb) + bc * mb;
    col = shoulder(col, 0.48, 0.26);
    float g = glitterV5(p, seed + 11.0, 0.036, 12.0, mb);
    col += bc * (0.40 * light * (0.35 + 0.65 * sqrt(lum)) + 1.6 * mb) * g * (1.0 - 0.35 * lum);
    col = shoulder(col, 0.62, 0.26);
  }`;
  }
  // per variant: pk, wi, wo, valley depth, band strength, base density, band density gain, band grain gain, left darkening
  const P: Record<string, number[]> = {
    default: [0.86, 0.36, 0.12, 0.18, 0.85, 0.031, 9, 1.5, 0.25],
    diamond: [0.86, 0.15, 0.12, 0.32, 0.95, 0.012, 14, 2.6, 0.25],
    moonlight: [0.45, 0.62, 0.32, 0.0, 0.55, 0.06, 4, 0.9, 0.10],
    rainbow: [0.86, 0.36, 0.12, 0.18, 0.85, 0.031, 9, 1.5, 0.25],
    velvet: [0.35, 0.95, 0.45, 0.0, 0.40, 0.12, 2, 0.8, 0.12],
  };
  const [pk, wi, wo, vd, kb, bd, bk, kp, left] = P[v] ?? P.default;
  const dark = v === 'default' || v === 'rainbow';
  return `
  {
    float dk = ${dark ? 'smoothstep(0.12, 0.02, lum)' : '0.0'};   // dark shades: narrower crescent, deeper valley (bug fix #7A0F24)
    float gn = hash21(floor(p * 1.2) + 5.0) * 2.0 - 1.0;
    col *= 1.0 + 0.14 * gn * light;
    col *= (1.0 - ${f(left)} * smoothstep(0.15, -0.75, ax)) * 0.86;
    float mb = magCrescent(uv, ${f(pk)}, ${f(wi)} * (1.0 - 0.55 * dk), ${f(wo)});
    float3 bc = bandColor.a > 0.0 ? clamp(bandColor.rgb * 0.55 + 0.45, 0.0, 1.0) : ${v === 'moonlight' ? 'float3(0.92, 0.94, 1.0)' : 'color.rgb * 0.15 + 0.85'};
    ${v === 'rainbow' ? 'bc = hsv2rgb(fract(uv.y * 0.85 + 0.02), 0.55, 1.0);' : ''}
    col *= 1.0 - (${f(vd)} + ${vd > 0 ? '0.32' : '0.0'} * dk) * magValley(uv, ${f(pk - 0.24)} + 0.06 * dk, 0.10);
    col = col * (1.0 - 0.15 * mb) + bc * ((${f(kb)} + 0.45 * dk) * mb);
    col = shoulder(col, 0.48, 0.26);
    float g = glitterV5(p, 77.0, ${f(bd)}, ${f(bk)} + 6.0 * dk, mb);
    col += bc * (0.40 * light * (0.35 + 0.65 * sqrt(lum)) * (1.0 - 0.6 * dk) + (${f(kp)} + 0.6 * dk) * mb) * g * (1.0 - 0.35 * lum);
    ${v === 'diamond' ? 'col += bc * 1.2 * light * microSpark(p * 0.5 + seed, seed + 19.0, 0.004);' : ''}
    col = shoulder(col, 0.62, 0.26);
  }`;
}

function effectBlock(e: string, base: BaseId): string {
  const [id, v] = split(e);
  if (id === 'shimmer' && v === 'pearl') {
    return `
  {
    col *= 1.0 + 0.05 * (hash21(floor(p * 1.2) + seed) * 2.0 - 1.0) * light;
    col += (color.rgb * 0.45 + 0.55) * 0.25 * light * microSpark(p, seed, 0.010) * (1.0 - 0.4 * lum);
    col += 0.10 * smoothstep(0.2, 0.9, 1.0 - tilt) * (1.0 - away) * (1.0 - col);
    float hue = fract(0.93 + 0.42 * smoothstep(0.25, 0.95, tilt) - 0.06 * (1.0 - away) + 0.26 * lightTilt.x + 0.18 * lightTilt.y);
    float w = smoothstep(0.08, 0.7, tilt) * (0.55 + 0.45 * (1.0 - away)) * (1.0 - 0.3 * smoothstep(0.92, 1.0, tilt)) * 0.24;
    col = mix(col, hsv2rgb(hue, 0.42, 1.0) * lum3(col) * 1.25, w);
  }`;
  }
  if (id === 'shimmer' || id === 'cateye') return crescent(id, v);
  if (id === 'glitter') {
    const kind = { default: 0, fine: 0, hex: 1, shell: 2 }[v] ?? 0;
    const cellPt = kind === 0 ? 0.8 : 2.2;
    return `
  {
    float3 tint = clamp(color.rgb * 0.70 + 0.42, 0.0, 1.0);
    float4 fl = flakeLayer(p, n, pt * ${f(cellPt)}, ${kind === 0 ? '0.70' : '0.42'}, ${f(kind)}, tint, seed);
    ${base === 'jelly' || base === 'crelly' ? 'fl.rgb *= pow(clamp(color.rgb / max(max(color.r, color.g), max(color.b, 0.001)), 0.05, 1.0), float3(0.25));' : ''}
    col = mix(col, fl.rgb, fl.a * ${base === 'jelly' ? '0.85' : '1.0'});
  }`;
  }
  if ((id === 'chrome' || id === 'metallic') && v === 'default') {
    const metal = id === 'metallic';
    return `
  {
    float3 nn = n;
    ${metal ? `float2 cq = p / (pt * 1.6);
    float c0 = abs(vnoise(cq) * 2.0 - 1.0);
    float cx = abs(vnoise(cq + float2(0.05, 0.0)) * 2.0 - 1.0);
    float cy = abs(vnoise(cq + float2(0.0, 0.05)) * 2.0 - 1.0);
    nn = normalize(n - float3((cx - c0) / 0.05, (cy - c0) / 0.05, 0.0) * 0.06);` : ''}
    float e = envMap(tiltedRefl(nn), ${metal ? '0.10' : '0.015'});
    float mx = max(max(color.r, color.g), max(color.b, 0.001));
    float3 f0 = clamp(color.rgb / mx, 0.0, 1.0) * (0.35 + 0.65 * min(1.0, mx * 1.3));
    ${metal ? '' : 'f0 = f0 * 0.70 + 0.30;'}
    float fres = smoothstep(0.6, 1.0, tilt) * 0.25;
    float3 met = f0 * e * (1.0 - fres) + float3(e * fres);
    col = tonalBody(met, n, 0.0, uv, 0.18, 0.97, 0.25);
  }`;
  }
  if (id === 'chrome' && v === 'aurora') {
    return `
  {
    float e = envMap(tiltedRefl(n), 0.25) * 0.30 + 0.72;
    float hue = fract(0.80 + 0.35 * ax - 0.25 * vv + 0.40 * tilt + 0.32 * lightTilt.x + 0.24 * lightTilt.y);
    float wb = 0.35 + 0.30 * tilt;
    col = mix(col, hsv2rgb(hue, 0.26, 1.0) * (lum3(col) * 0.5 + 0.5) * e, wb);
  }`;
  }
  if (id === 'chrome' && v === 'glazed') {
    return `
  {
    float3 film = hsv2rgb(fract(0.88 + 0.30 * tilt + 0.1 * ax + 0.28 * lightTilt.x + 0.20 * lightTilt.y), 0.18, 1.0);
    float w = 0.22 * smoothstep(0.0, 0.8, 1.0 - 0.6 * away) * (0.6 + 0.4 * tilt);
    col = mix(col, film * (lum3(col) * 0.6 + 0.45), w);
    col += 0.55 * light * film * microSpark(p * 1.1, seed + 7.0, 0.10);
    col = shoulder(col, 0.66, 0.28);
  }`;
  }
  if (id === 'holo') {
    return `
  {
    float2 hp = float2(-0.32 + lightTilt.x * 0.45, -0.38 + lightTilt.y * 0.40);
    float2 dv = float2(ax, vv) - hp;
    float hue = fract(atan(dv.y, dv.x) / 6.2832 * 3.0 + length(dv) * 0.9);
    float beam = exp(-sq(((ax - vv) - (hp.x - hp.y)) * 0.7071 / 0.30)) * smoothstep(0.05, 0.5, length(dv));
    col = col * (1.0 - 0.35 * beam) + hsv2rgb(hue, 0.85, 1.0) * 0.85 * beam * light * (0.55 + 0.6 * lum3(col));
    float sp = microSpark(p * 1.3, seed + 13.0, 0.25);
    float hn = fract(hue + 0.25 * (vnoise(p / (pt * 2.0)) * 2.0 - 1.0));
    col = col * (1.0 - 0.25 * sp) + hsv2rgb(hn, 0.9, 1.0) * sp * (0.45 + 1.1 * beam) * light;
    col = shoulder(col, 0.62, 0.30);
  }`;
  }
  if (id === 'duochrome') {
    return `
  {
    col *= 1.0 + 0.10 * (hash21(floor(p * 1.2) + seed) * 2.0 - 1.0) * light;
    col += c0 * 0.6 * light * microSpark(p, seed + 9.0, 0.05);
    col += 0.10 * exp(-(sq((ax - 0.1) / 0.5) + sq((vv + 0.2) / 0.6))) * (1.0 - col);
  }`;
  }
  if (id === 'flash') {
    return `
  {
    float sp = microSpark(p * 1.2, seed + 17.0, mix(0.06, 0.40, flashOn));
    col *= 1.0 - 0.25 * flashOn;
    col += clamp(color.rgb * 0.25 + 0.80, 0.0, 1.0) * sp * mix(0.35, 1.6, flashOn);
    col = shoulder(col, 0.64, 0.30);
  }`;
  }
  throw new Error(`unknown effect ${e}`);
}

function body(spec: FinishSpec): string {
  const effects = spec.effects ?? [];
  const [surf, sv] = split(spec.surface ?? 'glossy');
  const base = spec.base;
  const ids = effects.map((e) => split(e)[0]);
  const envFx = effects.some((e) => e === 'chrome' || e === 'metallic');
  const gel = base === 'jelly' || base === 'crelly';
  const gk = Math.min(1, ...effects.map((e) => ({ shimmer: 0.9, glitter: 0.75, metallic: 0.8, chrome: 0.9, cateye: 0.95, holo: 0.9, duochrome: 0.95, flash: 0.85 } as Record<string, number>)[split(e)[0]] ?? 1));
  const ks = { cream: 0.2, jelly: 0.14, crelly: 0.16, neon: 0.1 }[base];
  const km = { cream: 0.86, jelly: 0.92, crelly: 0.9, neon: 0.97 }[base];
  let s = `
half4 main(float2 p) {
  float2 uv = p / size;
  float pt = size.x / 50.0;
  float3 n = domeNormal(uv);
  float ax = acrossX(uv);
  float vv = uv.y * 2.0 - 1.0;
  float tilt = length(n.xy);
  float away = clamp(n.x * 0.55 + n.y * 0.83, 0.0, 1.0);
  float lum = lum3(color.rgb);
  float kv = clamp(pow(lum / 0.25, 0.75), 0.12, 1.0);
  float light = clamp(0.35 + 0.65 * n.z + 0.25 * (1.0 - away), 0.0, 1.2);
  float3 c0 = color.rgb;`;
  if (ids.includes('duochrome')) {
    s += `
  float3 c2 = color2.a > 0.0 ? color2.rgb : hsv2rgb(fract(0.42 + atan(c0.g - c0.b, c0.r - c0.g) / 6.2832), 0.6, max(max(c0.r, c0.g), c0.b));
  c0 = mix(c0, c2, smoothstep(0.50, 0.97, tilt + 0.12 * (ax * 0.5 - vv * 0.3) + 0.24 * lightTilt.x + 0.18 * lightTilt.y));`;
  }
  if (gel) {
    s += `
  float hgt = n.z * n.z;
  float path = (0.55 + 0.45 * hgt) / max(n.z, 0.22);
  float3 g0 = c0 * pow(max(c0, float3(0.0001)), float3(${base === 'jelly' ? '1.0' : '0.45'} * (path - 1.0)));
  float mx = max(max(c0.r, c0.g), max(c0.b, 0.001));
  float see = ${base === 'jelly' ? '0.30' : '0.12'} * smoothstep(0.25, 1.0, hgt) * (1.0 - 0.5 * away);
  g0 = mix(g0, float3(0.953, 0.906, 0.886) * sqrt(clamp(c0 / mx, 0.0, 1.0)), see);
  g0 += pow(clamp(c0 / mx, 0.0, 1.0), float3(0.7)) * exp(-(sq((ax - 0.30) / 0.38) + sq((vv - 0.30) / 0.34))) * ${base === 'jelly' ? '0.32' : '0.14'} * (0.3 + 0.7 * sqrt(lum));
  ${base === 'crelly' ? 'g0 = mix(g0, clamp(c0 * 0.6 + 0.40, 0.0, 1.0), 0.10 * exp(-(sq((ax + 0.05) / 0.7) + sq((vv + 0.15) / 0.7))));' : ''}
  c0 = g0;`;
  }
  const dkc = ids.includes('cateye') ? '(1.0 - 0.75 * smoothstep(0.12, 0.02, lum))' : '1.0';
  s += `
  float3 col = tonalBody(c0, n, edge * ${gel ? '0.4' : '1.0'}, uv, ${f(ks)}, ${f(km)}, 0.55 * ${dkc});
  ${base === 'neon' ? 'col += color.rgb * 0.10 * exp(-(sq(ax / 0.75) + sq((vv + 0.1) / 0.75)));' : ''}`;
  for (const e of effects) s += effectBlock(e, base);
  // ---- surface ----
  if (surf === 'speckled') {
    s += `
  {
    float2 q = p / (pt * ${sv === 'granite' ? '1.2' : '2.0'});
    float2 ip = floor(q);
    float2 d = fract(q) - hash22(ip + 41.0);
    float h = hash21(ip + 43.0);
    float r = 0.10 + 0.22 * hash21(ip + 47.0);
    float m = step(h, ${sv === 'granite' ? '0.55' : '0.30'}) * smoothstep(r + 0.04, r - 0.04, length(d * float2(1.0, 0.7 + 0.6 * hash21(ip + 5.0))));
    float k = hash21(ip + 53.0);
    float3 sc = k < 0.45 ? float3(0.23, 0.16, 0.13) : (k < 0.70 ? float3(0.35, 0.23, 0.16) : (k < 0.85 ? float3(0.09, 0.07, 0.06) : float3(1.0)));
    col = mix(col, sc * (0.85 + 0.15 * n.z), m * 0.92);
  }`;
  }
  if (surf === 'glossy' || surf === 'speckled') {
    if (!envFx) s += `
  col += 0.07 * kv * exp(-(sq((ax - 0.35) / 0.45) + sq((vv + 0.05) / 0.7))) * (1.0 - tilt * tilt) * (1.0 - col);`;
    s += `
  col = mix(col, float3(1.0), clamp(specular(n, uv) * ${f(gk)} * gloss * 0.92, 0.0, 0.96));`;
  }
  if (surf === 'satin') {
    s += `
  {
    float2 r = tiltedRefl(n);
    float m = winSeg(r, uv.y - lightTilt.y * 0.14, -0.58, 0.30, 0.05, 0.62, 0.12, 0.55);
    col = mix(col, float3(1.0), clamp(m * 0.38 * ${f(gk)} * gloss, 0.0, 0.6));
    col *= 1.0 + 0.02 * (vnoise(p / (pt * 0.14)) * 2.0 - 1.0);
  }`;
  }
  if (surf === 'matte') {
    s += `
  {
    float y = lum3(col);
    col = float3(y) + (col - float3(y)) * 0.90;
    col *= 1.0 + 0.035 * (vnoise(p / (pt * 0.10)) * 2.0 - 1.0) + 0.02 * (vnoise(p / (pt * 0.55)) * 2.0 - 1.0);
    col += 0.06 * kv * exp(-(sq((n.x + 0.3) / 0.55) + sq((n.y + 0.35) / 0.55))) * (1.0 - col);
    col += 0.05 * kv * smoothstep(0.75, 1.0, tilt) * (1.0 - col);
  }`;
  }
  if (surf === 'sugar') {
    s += `
  {
    float2 gq = p / (pt * 0.45);
    float h0 = vnoise(gq + seed * 9.0);
    float hx = vnoise(gq + seed * 9.0 + float2(0.18, 0.0));
    float hy = vnoise(gq + seed * 9.0 + float2(0.0, 0.18));
    float slope = (h0 - hx) * 0.7 + (h0 - hy) * 0.9;
    col *= clamp(1.0 + 1.6 * slope + 0.22 * (vnoise(p / (pt * 1.1)) - 0.5), 0.55, 1.5);
    col += (color.rgb * 0.45 + 0.55) * 0.35 * smoothstep(0.62, 0.85, h0) * light;
    col += 0.05 * exp(-(sq((n.x + 0.3) / 0.5) + sq((n.y + 0.35) / 0.5))) * (1.0 - col);
  }`;
  }
  if (surf === 'velvet') {
    s += `
  {
    float a = hash21(floor(p / (pt * 0.9)) + 61.0) * 3.1416;
    float2 rq = float2(p.x * cos(a) - p.y * sin(a), p.x * sin(a) + p.y * cos(a)) / pt;
    float fib = vnoise(rq * float2(0.8, 6.0)) * 2.0 - 1.0;
    float shade = 1.0;
    ${sv === 'sweater' ? `float2 kq = float2(ax, vv);
    float k0 = knitH(kq);
    float kx = knitH(kq + float2(0.01, 0.0));
    float ky = knitH(kq + float2(0.0, 0.01));
    shade = clamp(1.0 - 0.9 * ((kx - k0) * -0.45 + (ky - k0) * -0.55) / 0.01 * 0.06 + 0.18 * (k0 - 0.5), 0.45, 1.45);` : ''}
    float y = lum3(col);
    col = float3(y) + (col - float3(y)) * 0.95;
    col *= (0.92 + 0.06 * fib) * shade;
    float sheen = smoothstep(0.45, 1.0, tilt) * (0.55 + 0.45 * (1.0 - away));
    col = mix(col, clamp(color.rgb * 0.5 + 0.55, 0.0, 1.0), 0.22 * sheen);
    ${sv === 'sweater' ? 'col = mix(col, float3(1.0), clamp(specular(n, uv) * 0.75 * gloss * 0.92, 0.0, 0.96));' : ''}
  }`;
  }
  s += `
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`;
  return s;
}

const cache: Record<string, ShaderDef> = {};

/** Build (and cache) the RuntimeEffect definition for one finish spec. */
export function composeFinish(spec: FinishSpec): ShaderDef {
  const key = finishKey(spec);
  if (!cache[key]) {
    cache[key] = { id: `finish:${key}`, uniforms: COMPOSE_UNIFORMS, sksl: compose(DECL, FN + body(spec)) };
  }
  return cache[key];
}

/** Specs shown on the review sheet (design/mockups/finishes-all.png): one per axis value + combos. */
export const REVIEW_SPECS: FinishSpec[] = [
  ...BASES.map((base) => ({ base })),
  ...EFFECT_NAMES.map((e) => ({ base: (e.startsWith('glitter') ? 'jelly' : 'cream') as BaseId, effects: [e] })),
  ...SURFACES.map((surface) => ({ base: 'cream' as BaseId, surface })),
  { base: 'jelly', effects: ['glitter:hex'] },
  { base: 'crelly', effects: ['shimmer'] },
  { base: 'cream', effects: ['cateye'], surface: 'velvet' },
  { base: 'jelly', effects: ['chrome:aurora'] },
  { base: 'jelly', effects: ['holo'] },
  { base: 'cream', effects: ['duochrome'] },
  { base: 'neon', surface: 'matte' },
];
