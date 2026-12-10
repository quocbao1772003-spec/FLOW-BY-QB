import { UniformDef } from './types';

/** Uniforms shared by every finish shader (always first, same order). */
export const COMMON_UNIFORMS: UniformDef[] = [
  { name: 'size', type: 'float2', default: [300, 450], doc: 'Paint area in px (nail bounding box). Local coords 0..size, cuticle at y=0, free edge at y=size.y.' },
  { name: 'color', type: 'float4', default: [0.75, 0.2, 0.35, 1], doc: 'Gel base color, RGBA 0..1 (non-premultiplied).' },
  { name: 'gloss', type: 'float', default: 0.8, min: 0, max: 1, doc: 'Top-coat gloss amount (strength of the window streak).' },
  { name: 'edge', type: 'float', default: 0.6, min: 0, max: 1, doc: 'Edge shading: how much the two side walls darken (dome depth).' },
  {
    name: 'taper',
    type: 'float',
    default: 1,
    min: 0,
    max: 1,
    doc: 'How the nail narrows toward the free edge, so the dome follows the real outline: 1 = almond/stiletto/oval, 0.4 = coffin, 0 = square.',
  },
  {
    name: 'lightTilt',
    type: 'float2',
    default: [0, 0],
    doc: 'Device-tilt light direction offset in [-1, 1] (x = roll left/right, y = pitch cuticle/tip).',
  },
];

export const COMMON_DECL = `
uniform float2 size;
uniform float4 color;
uniform float gloss;
uniform float edge;
uniform float taper;
uniform float2 lightTilt;
`;

/**
 * Shared SkSL helpers. Model (see REALISM.md):
 *  - the nail surface is a cylinder-like arch across x (side walls ~50 deg) that follows the outline's
 *    half-width profile hw(v), plus a gentle length curvature;
 *  - lighting is image-based: a tall soft-box window up-left produces ONE long, thin, sharp-edged streak
 *    that runs along the nail and bends with the outline, plus a dimmer secondary streak on the right;
 *  - a weak sky/floor environment + Fresnel gives the clear top coat its glassy depth;
 *  - the body darkens toward the side walls (dome), saturating rather than greying.
 */
export const COMMON_FN = `
float sq(float x) { return x * x; }
float hash21(float2 p) {
  p = fract(p * float2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float2 hash22(float2 p) {
  float n = hash21(p);
  return float2(n, hash21(p + n * 17.31));
}
float vnoise(float2 p) {
  float2 i = floor(p);
  float2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + float2(1.0, 0.0));
  float c = hash21(i + float2(0.0, 1.0));
  float d = hash21(i + float2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// Half width of the nail at length fraction v (0 cuticle .. 1 free edge), as a fraction of the box width.
float hwAt(float v) {
  float s = clamp(v / 0.24, 0.0, 1.0);
  float cut = sqrt(max(1.0 - sq(1.0 - s), 0.0));
  float u = clamp((v - 0.5) / 0.5, 0.0, 1.0);
  float tipR = pow(max(1.0 - u * u * u, 0.0), 0.56) * (1.0 - 0.28 * u);
  float tipS = 1.0 - 0.06 * u;
  float hw = 0.5 * mix(1.0, cut, 0.85) * mix(tipS, tipR, taper);
  return max(hw, 0.045);
}
// Across-nail coordinate: -1 at the left wall, +1 at the right wall (follows the outline).
float acrossX(float2 uv) {
  return clamp((uv.x - 0.5) / hwAt(uv.y), -1.0, 1.0);
}
float3 domeNormal(float2 uv) {
  float x = acrossX(uv);
  float nx = x * 0.80 * (0.75 + 0.25 * abs(x));          // steeper walls near the edge
  float ny = (uv.y - 0.5) * 0.42 - 0.16 * (1.0 - smoothstep(0.0, 0.22, uv.y));
  return normalize(float3(nx, ny, sqrt(max(1.0 - nx * nx - ny * ny, 0.02))));
}
float edgeFactor(float3 n) {
  return pow(clamp(1.0 - n.z, 0.0, 1.0), 1.2);
}
// Reflection direction of the view ray (orthographic view along -z).
float2 reflDir(float3 n) {
  return 2.0 * n.z * n.xy;
}
// Reflection direction shifted by device tilt for Apple Liquid Glass dynamic lighting.
float2 tiltedRefl(float3 n) {
  return reflDir(n) - lightTilt * float2(0.56, 0.42);
}
// Long window streak: a tall soft-box reflected in the clear coat. Across-position comes from the
// reflection (so it bends with the dome/outline), extent along the nail from v. Sharp side edges,
// tapering toward the free edge, soft fade at both ends.
float windowStreak(float2 r, float v, float cx, float halfW, float v0, float v1, float soft) {
  float hw = halfW * (1.15 - 0.55 * smoothstep(v0, v1, v));
  float across = smoothstep(hw + soft, hw - soft * 0.3, abs(r.x - cx));
  float along = smoothstep(v0 - 0.04, v0 + 0.10, v) * (1.0 - smoothstep(v1 - 0.16, v1, v));
  return across * along;
}
// v5 (approved 2026-12-03, same as design/mockups/_build/gel_shader.py): soft-edged window segment along the
// left wall between v0..v1, tapered ends (sin profile ^ pw), slightly blurred edge.
float winSeg(float2 r, float v, float cx, float halfW, float v0, float v1, float soft, float pw) {
  float t = (v - v0) / (v1 - v0);
  float inside = step(0.0, t) * step(t, 1.0);
  float prof = pow(sin(3.14159 * clamp(t, 0.0, 1.0)), pw);
  float hw = halfW * prof;
  float d = abs(r.x - cx);
  float w = 1.0 - smoothstep(hw - soft, hw + soft, d);
  return w * inside * clamp(prof * 1.6, 0.0, 1.0);
}
// Top-coat specular for a clear glossy gel (v5): ONE soft elongated window highlight upper-left, then a separate
// short dash and a small dot below it with natural gaps; faint grain shows through the highlight edge.
// Glides smoothly across the 3D C-curve dome with lightTilt.
float specular(float3 n, float2 uv) {
  float2 r = tiltedRefl(n);
  float v = uv.y - lightTilt.y * 0.14;
  float m = winSeg(r, v, -0.58, 0.12, 0.05, 0.62, 0.045, 0.55);
  float dash = winSeg(r, v, -0.60, 0.060, 0.70, 0.80, 0.025, 0.9) * 0.85;
  float dot1 = winSeg(r, v, -0.61, 0.040, 0.86, 0.895, 0.020, 1.0) * 0.6;
  float hn = hash21(floor(uv * size * 0.8) + 31.0) - 0.5;
  m *= clamp(1.0 + 0.24 * hn * (1.0 - m), 0.7, 1.2);
  // secondary faint, shorter streak on the right wall + soft reflection on the free edge
  float sec = winSeg(r, v, 0.74, 0.05, 0.16, 0.55, 0.05, 0.7) * 0.10;
  float tipGlow = exp(-sq((r.x + 0.35) / 0.25)) * smoothstep(0.82, 0.95, v) * 0.10;
  return 0.90 * m + 0.80 * (dash + dot1) + sec + tipGlow;
}
// v5 magnetic light band: a CRESCENT parallel to the right wall, from cuticle to free edge, peak ~4-8% in from
// the outline (across coordinate pk ~0.86), asymmetric falloff (wide toward the centre, short toward the
// rim), hair-thin darker rim outside it. Callers concentrate glitter inside it (glitterV5).
// v5.2 soft highlight cap: identity below k, smooth roll-off to k + r (crescent never clips)
float3 shoulder(float3 x, float k, float r) {
  float3 t = (x - k) / r;
  float3 e = exp(-2.0 * max(t, 0.0));
  return mix(x, k + r * (1.0 - e) / (1.0 + e), step(k, x));
}
// valley: the body dips just inside the crescent so it pops (v5.1); follows lightTilt
float magValley(float2 uv, float vc, float w) {
  float ax = acrossX(uv);
  float vcT = vc - lightTilt.x * 0.46;
  float vCenter = 0.52 + lightTilt.y * 0.22;
  float lens = sqrt(clamp(1.0 - sq((uv.y - vCenter) / 0.50), 0.0, 1.0));
  return exp(-sq((ax - vcT) / w)) * (0.15 + 0.85 * lens);
}
float magCrescent(float2 uv, float pk, float wi, float wo) {
  float ax = acrossX(uv);
  float pkT = clamp(pk - lightTilt.x * 0.52, -0.85, 0.95);
  float bloom = 1.0 + 0.26 * abs(lightTilt.x) + 0.14 * abs(lightTilt.y);
  float d = ax - pkT;
  float lobe = d < 0.0 ? exp(-sq(d / (wi * bloom))) : exp(-sq(d / (wo * (1.0 + 0.12 * abs(lightTilt.x)))));
  float vCenter = 0.52 + lightTilt.y * 0.22;
  float lens = sqrt(clamp(1.0 - sq((uv.y - vCenter) / 0.50), 0.0, 1.0));
  float arc = 0.15 + 0.85 * lens;
  float along = 1.0 + 0.14 * (vnoise(float2((uv.y - lightTilt.y * 0.15) * 6.0, 3.1)) * 2.0 - 1.0);
  float hair = 1.0 - 0.35 * smoothstep(0.93, 1.0, abs(ax));   // v5.1: runs out to the edge and fades, no dark line
  float leftMask = smoothstep(-0.6 - abs(lightTilt.x) * 0.75, -0.1 - abs(lightTilt.x) * 0.75, ax);
  return lobe * arc * along * hair * leftMask;
}
// v5 glitter: dense fine grains (grain ~1 px cell), density + brightness rising sharply inside the band mb.
// Some grains brighter (brightness ~ 0.30 + 0.70 * h^1.6).
float glitterV5(float2 p, float seed, float baseD, float bandK, float mb) {
  float2 c = floor(p * 0.85);
  float dens = baseD * (1.0 + bandK * pow(max(mb, 0.0), 1.5));
  float keep = step(hash21(c + seed * 3.3), dens);
  float b = 0.30 + 0.70 * pow(hash21(c + seed * 7.7 + 2.0), 1.6);
  return keep * b;
}
// Glassy environment of the clear coat: a little sky up top, floor below, Fresnel at the walls.
float3 coatEnv(float3 n, float glossAmt) {
  float2 r = reflDir(n);
  float sky = smoothstep(0.4, -0.9, r.y);
  float fres = pow(clamp(1.0 - n.z, 0.0, 1.0), 3.0);
  return float3(0.035 * sky + 0.16 * fres) * glossAmt;
}
// Diffuse body (v5.1, approved 2026-12-03; same as design/mockups/_build/gel_shader.py): gentle edge darkening that is
// part of the body gradient (no rim band / ring), plus tonal modelling: a deeper, more saturated shadow toward the
// lower-left rim (~25-35% lower L*), a lighter slightly desaturated glow upper-centre under the window, top-to-bottom
// asymmetry. Needs uv (0..1 nail box) for the across / along coordinates.
float3 shadeBodyUv(float3 c, float3 n, float edgeAmt, float2 uv) {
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
  col *= 1.0 - 0.20 * shd;   // v5.2
  float y = dot(col, float3(0.2126, 0.7152, 0.0722));
  col = max(float3(0.0), float3(y) + (col - float3(y)) * (1.10 + 0.25 * shd));
  col *= 0.86;
  float glo = exp(-(sq((ax + 0.08 - lightTilt.x * 0.30) / 0.46) + sq((vv + 0.42 - lightTilt.y * 0.24) / 0.34)));
  y = dot(col, float3(0.2126, 0.7152, 0.0722));
  float3 lit = (float3(y) + (col - float3(y)) * 0.85) * 1.45;
  return mix(col, lit, 0.55 * glo);
}
// Legacy entry point (no uv): body without the tonal modelling.
float3 shadeBody(float3 c, float3 n, float edgeAmt) {
  float lam = clamp(dot(n, normalize(float3(-0.35, -0.45, 0.82))), 0.0, 1.0);
  float ef = edgeFactor(n);
  float3 deep = c * c * 0.92 + c * 0.04;
  float3 col = c * (0.90 + 0.14 * lam);
  col = mix(col, deep, clamp(ef * edgeAmt * 0.9, 0.0, 0.5));
  float away = clamp(n.x * 0.55 + n.y * 0.83, 0.0, 1.0) * ef;
  col *= 1.0 - 0.14 * away * edgeAmt;
  float y = dot(col, float3(0.2126, 0.7152, 0.0722));
  return max(float3(0.0), float3(y) + (col - float3(y)) * 1.10);
}
// Gloss on top of an already shaded body color.
float3 applyGloss(float3 col, float3 n, float2 uv, float glossAmt) {
  float s = specular(n, uv) * glossAmt;
  col += coatEnv(n, glossAmt);
  return mix(col, float3(1.0), clamp(s * 0.92, 0.0, 0.96));
}
// Procedural flakes: scattered points per cell.
float flakeField(float2 p, float seed, float radius, float density) {
  float2 ip = floor(p);
  float2 fp = fract(p);
  float acc = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      float2 g = float2(float(i), float(j));
      float2 id = ip + g;
      float keep = step(hash21(id + seed * 7.13 + 11.0), density);
      float2 o = hash22(id + seed * 3.7);
      float d = length(g + o - fp);
      float sz = radius * (0.45 + 0.55 * hash21(id + seed * 5.1 + 3.0));
      acc = max(acc, keep * smoothstep(sz, sz * 0.35, d));
    }
  }
  return acc;
}
float flakeId(float2 p, float seed, float density) {
  float2 ip = floor(p);
  float2 fp = fract(p);
  float best = 1e3;
  float idv = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      float2 g = float2(float(i), float(j));
      float2 id = ip + g;
      float keep = step(hash21(id + seed * 7.13 + 11.0), density);
      float2 o = hash22(id + seed * 3.7);
      float d = length(g + o - fp) + (1.0 - keep) * 10.0;
      if (d < best) { best = d; idv = hash21(id + seed * 9.9 + 5.0); }
    }
  }
  return idv;
}
// Per-pixel micro sparkle (shimmer / cat-eye particles): sparse bright points.
float microSpark(float2 p, float seed, float density) {
  float h = hash21(floor(p) + seed * 13.1);
  return smoothstep(1.0 - density, 1.0, h);
}
float3 hueCos(float t) {
  return 0.5 + 0.5 * cos(6.28318 * (t + float3(0.0, 0.33, 0.67)));
}
`;

/** Wrap a shader body (main function) with the common declaration + helpers + extra uniform declarations. */
export function compose(extraDecl: string, body: string): string {
  return COMMON_DECL + extraDecl + COMMON_FN + body;
}
