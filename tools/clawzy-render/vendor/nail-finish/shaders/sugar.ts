import { COMMON_UNIFORMS, compose } from './common';
import { ShaderDef } from './types';

/**
 * Sugar effect (SPEC 5.10: grain + sparkle + light emboss): raised sugar grains lit from the upper left, a
 * sprinkle of tiny bright crystals and an almost matte surface. Unlike the `sparkle` finish it is a stand-alone
 * effect shader (own grain height field) used for drawn effect strokes as well as full-nail sugar.
 */
export const sugar: ShaderDef = {
  id: 'sugar',
  uniforms: [
    ...COMMON_UNIFORMS,
    { name: 'seed', type: 'float', default: 1, min: 0, max: 100, doc: 'Random seed for the grain field.' },
    { name: 'grain', type: 'float', default: 3.2, min: 1.5, max: 12, doc: 'Grain size in px.' },
    { name: 'emboss', type: 'float', default: 0.8, min: 0, max: 1, doc: 'Strength of the raised-grain lighting.' },
    { name: 'sparkle', type: 'float', default: 0.5, min: 0, max: 1, doc: 'Density of bright crystals.' },
    { name: 'sparkleColor', type: 'float4', default: [1, 0.98, 0.96, 1], doc: 'Crystal colour (RGBA).' },
  ],
  sksl: compose('uniform float seed;\nuniform float grain;\nuniform float emboss;\nuniform float sparkle;\nuniform float4 sparkleColor;\n', `
float grainH(float2 q, float s) {
  return vnoise(q + s * 9.0) * 0.6 + vnoise(q * 2.3 + s * 4.0 + 7.0) * 0.4;
}
half4 main(float2 p) {
  float2 uv = p / size;
  float3 n = domeNormal(uv);
  float3 col = shadeBodyUv(color.rgb, n, edge * 0.8, uv);
  float2 q = p / grain;
  float h0 = grainH(q, seed);
  float hx = grainH(q + float2(0.3, 0.0), seed);
  float hy = grainH(q + float2(0.0, 0.3), seed);
  float slope = (h0 - hx) * 0.9 + (h0 - hy) * 1.1;
  col *= 1.0 + emboss * (slope * 0.85 + (vnoise(p * 0.45 + seed * 2.0) - 0.5) * 0.1);
  float crystal = microSpark(p / (grain * 0.55) + seed * 5.0, seed, 0.045 * sparkle);
  float glint = microSpark(p / (grain * 0.55) + seed * 5.0 + 31.0, seed + 1.0, 0.012 * sparkle);
  col += sparkleColor.rgb * (crystal * 0.32 + glint * 0.5);
  col = applyGloss(col, n, uv, gloss * 0.25);
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`),
};
