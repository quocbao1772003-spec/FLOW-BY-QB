import { COMMON_UNIFORMS, compose } from './common';
import { ShaderDef } from './types';

/** Pearl: milky body full of tiny mica, a broad soft luminous sheen and a faint pastel shift at the walls. */
export const pearl: ShaderDef = {
  id: 'pearl',
  uniforms: [
    ...COMMON_UNIFORMS,
    { name: 'pearlTint', type: 'float', default: 0.14, min: 0, max: 1, doc: 'Pastel color shift strength.' },
    { name: 'sheen', type: 'float', default: 0.55, min: 0, max: 1, doc: 'Broad pearl sheen.' },
    { name: 'seed', type: 'float', default: 1, min: 0, max: 100, doc: 'Random seed.' },
  ],
  sksl: compose('uniform float pearlTint;\nuniform float sheen;\nuniform float seed;\n', `
half4 main(float2 p) {
  float2 uv = p / size;
  float3 n = domeNormal(uv);
  float3 base = shadeBodyUv(color.rgb, n, edge * 0.55, uv);
  float2 r = tiltedRefl(n);
  // broad sheen: wide, soft version of the window (mica scatters it)
  float lobe = exp(-sq((r.x + 0.45) / 0.42)) * smoothstep(0.6, -0.4, r.y);
  float3 pastel = hueCos(r.x * 0.35 + uv.y * 0.25 + 0.05 + vnoise(uv * 3.0 + seed) * 0.1);
  pastel = mix(float3(1.0), pastel, 0.55);
  float wall = edgeFactor(n);
  float3 col = mix(base, base * pastel * 1.05, pearlTint * (0.4 + 1.2 * wall));
  col += (float3(1.0) - col) * lobe * sheen * 0.45;
  // mica: very fine soft glitter
  float mica = microSpark(p * 0.9 + seed * 7.0, seed, 0.06);
  col += float3(mica) * 0.10 * (0.4 + lobe);
  col = applyGloss(col, n, uv, gloss);
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`),
};
