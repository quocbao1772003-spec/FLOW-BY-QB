import { COMMON_UNIFORMS, compose } from './common';
import { ShaderDef } from './types';

/**
 * Aurora (aurora/holo powder over gel): thin-film colours that depend on the viewing angle, so they
 * flow along the dome (pink/blue/green pastel), strongest where the surface tilts, over a pearly base.
 */
export const aurora: ShaderDef = {
  id: 'aurora',
  uniforms: [
    ...COMMON_UNIFORMS,
    { name: 'shift', type: 'float', default: 0.0, min: 0, max: 1, doc: 'Hue phase offset (animate for shimmer).' },
    { name: 'strength', type: 'float', default: 0.5, min: 0, max: 1, doc: 'Iridescence strength.' },
    { name: 'scale', type: 'float', default: 1.0, min: 0.3, max: 3, doc: 'Spatial frequency of colour bands.' },
    { name: 'seed', type: 'float', default: 1, min: 0, max: 100, doc: 'Random seed for the flow field.' },
  ],
  sksl: compose('uniform float shift;\nuniform float strength;\nuniform float scale;\nuniform float seed;\n', `
half4 main(float2 p) {
  float2 uv = p / size;
  float3 n = domeNormal(uv);
  float2 r = tiltedRefl(n);
  float flowN = vnoise(uv * float2(1.6, 2.6) * scale + seed * 4.0) - 0.5;
  // thin-film phase ~ optical path, grows with tilt
  float t = shift + 0.55 * scale * (r.x * 0.6 + r.y * 0.45) + flowN * 0.35 + (1.0 - n.z) * 0.9 + 0.26 * lightTilt.x + 0.18 * lightTilt.y;
  float3 iri = hueCos(t);
  iri = mix(float3(dot(iri, float3(0.333))), iri, 0.7);           // pastel, not neon
  float3 base = shadeBodyUv(color.rgb, n, edge * 0.5, uv);
  float tilt = 0.45 + 0.55 * smoothstep(0.0, 0.7, length(r));
  float3 col = mix(base, base * 0.35 + iri * 0.75, strength * tilt);
  // powder sparkle
  col += float3(microSpark(p * 0.85 + seed, seed, 0.03)) * 0.18 * strength;
  col = applyGloss(col, n, uv, gloss);
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`),
};
