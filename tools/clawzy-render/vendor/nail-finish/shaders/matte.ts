import { COMMON_UNIFORMS, compose } from './common';
import { ShaderDef } from './types';

/**
 * Matte / velvet top coat: no streak. Rough coat scatters light, so the walls get a soft pale sheen
 * (opposite of gloss, where walls darken), plus fine powdery grain.
 */
export const matte: ShaderDef = {
  id: 'matte',
  uniforms: [
    ...COMMON_UNIFORMS,
    { name: 'grain', type: 'float', default: 0.35, min: 0, max: 1, doc: 'Micro grain strength.' },
    { name: 'seed', type: 'float', default: 1, min: 0, max: 100, doc: 'Random seed.' },
  ],
  sksl: compose('uniform float grain;\nuniform float seed;\n', `
half4 main(float2 p) {
  float2 uv = p / size;
  float3 n = domeNormal(uv);
  // v5.2 body depth (same tonal modelling + gentle edge as every finish; no specular on matte)
  float3 col = shadeBodyUv(color.rgb, n, edge, uv);
  // broad diffuse sheen on the lit side (velvet)
  float sheen = pow(clamp(1.0 - n.z, 0.0, 1.0), 1.5) * smoothstep(0.2, -0.8, n.x) * 0.22;
  float g = hash21(floor(p) + seed * 13.0) * 0.6 + vnoise(p * 0.7 + seed * 5.0) * 0.4;
  col *= 1.0 + (g - 0.5) * 0.10 * grain;
  col += (float3(1.0) - col) * (sheen * (0.35 + gloss * 0.4) + 0.025);
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`),
};
