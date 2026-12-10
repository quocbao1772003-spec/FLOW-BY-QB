import { COMMON_UNIFORMS, compose } from './common';
import { ShaderDef } from './types';

/**
 * Cat-eye / magnetic: magnetic particles pulled into a soft velvety band. The band runs ALONG the nail
 * (bandAngle 90, default) or gently across (bandAngle ~0-20), follows the outline (measured in the
 * across-nail coordinate, so it narrows with an almond tip), has soft edges, a fine particle grain, and
 * sits UNDER the clear coat (sharp gloss streak on top). No diagonal hard stripe.
 */
export const catEye: ShaderDef = {
  id: 'catEye',
  uniforms: [
    ...COMMON_UNIFORMS,
    { name: 'bandColor', type: 'float4', default: [1, 0.93, 0.85, 1], doc: 'Light band color (RGBA).' },
    { name: 'bandPos', type: 'float', default: 0.93, min: 0, max: 1, doc: 'Band centre (0..1 across the nail for a lengthwise band, along it for a crosswise band). v5 default 0.93 = crescent peak just inside the right wall.' },
    { name: 'bandAngle', type: 'float', default: 90, min: 0, max: 180, doc: 'Band direction in degrees (90 = along the nail, 0 = across). Real magnets: 90 or 0..20.' },
    { name: 'bandWidth', type: 'float', default: 0.13, min: 0.05, max: 0.6, doc: 'Soft band half-width (fraction of the nail width).' },
    { name: 'bandStrength', type: 'float', default: 0.7, min: 0, max: 1, doc: 'Band intensity.' },
    { name: 'bandCurve', type: 'float', default: 0.25, min: 0, max: 1, doc: 'Lengthwise band: how much it widens mid-nail (spindle). Crosswise: how much it arcs.' },
  ],
  sksl: compose('uniform float4 bandColor;\nuniform float bandPos;\nuniform float bandAngle;\nuniform float bandWidth;\nuniform float bandStrength;\nuniform float bandCurve;\n', `
half4 main(float2 p) {
  float2 uv = p / size;
  float3 n = domeNormal(uv);
  float3 base = shadeBodyUv(color.rgb, n, edge, uv);
  float lum = dot(color.rgb, float3(0.2126, 0.7152, 0.0722));
  float light = clamp(0.35 + 0.65 * n.z + 0.25 * (1.0 - clamp(n.x * 0.55 + n.y * 0.83, 0.0, 1.0)), 0.0, 1.2);
  float3 bc = clamp(bandColor.rgb * 0.55 + 0.45, 0.0, 1.0);
  float3 col = base;
  // fine grain everywhere
  float gn = hash21(floor(p * 1.2) + 5.0) * 2.0 - 1.0;
  col *= 1.0 + 0.14 * gn * light;
  float mb;
  if (bandAngle > 45.0) {
    // v5 (approved 2026-12-03): wide luminous crescent along the right wall, soft toward the left; left stays deep
    float ax = acrossX(uv);
    col *= (1.0 - 0.25 * smoothstep(0.15, -0.75, ax)) * 0.86;   // v5.2 deeper body
    float pk = bandPos * 2.0 - 1.0;                       // default bandPos 0.93 -> across 0.86
    mb = magCrescent(uv, pk, bandWidth * 2.77, 0.12) * bandStrength / 0.7;
    col *= 1.0 - 0.18 * magValley(uv, pk - 0.24, 0.10);
  } else {
    // crosswise magnet (bandAngle ~0-20): soft band across the nail
    float a = radians(bandAngle);
    float2 q = float2(acrossX(uv) * 0.5 + 0.5, uv.y);
    float2 dir = float2(cos(a), sin(a));
    float d = dot(q - 0.5, float2(-dir.y, dir.x)) + 0.5 - (bandPos + lightTilt.y * 0.25 + lightTilt.x * 0.12);
    float bloom = 1.0 + 0.22 * length(lightTilt);
    mb = exp(-sq(d / (bandWidth * bloom))) * bandStrength / 0.7 * (1.0 + bandCurve * 0.0);
  }
  col = col * (1.0 - 0.15 * mb) + bc * (0.85 * mb);
  col = shoulder(col, 0.48, 0.26);
  float g = glitterV5(p, 77.0, 0.031, 9.0, mb);
  col += bc * (0.40 * light * (0.35 + 0.65 * sqrt(lum)) + 1.5 * mb) * g * (1.0 - 0.35 * lum);
  col = shoulder(col, 0.62, 0.26);
  col = applyGloss(col, n, uv, gloss);
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`),
};
