import { COMMON_UNIFORMS, compose } from './common';
import { ShaderDef } from './types';

/**
 * Jelly / sheer: translucent tinted gel. The layer is thicker at the side walls and toward the cuticle
 * (more opaque, deeper color) and thinnest in the centre / free edge, so the nail bed shows through.
 * Output is premultiplied alpha: draw over the nail bed.
 */
export const jelly: ShaderDef = {
  id: 'jelly',
  uniforms: [
    ...COMMON_UNIFORMS,
    { name: 'opacity', type: 'float', default: 0.62, min: 0.2, max: 1, doc: 'Centre opacity (sheer=0.35, jelly=0.62).' },
    { name: 'milky', type: 'float', default: 0, min: 0, max: 1, doc: 'Milky/cloudy scatter (sheer nudes ~0.35).' },
  ],
  sksl: compose('uniform float opacity;\nuniform float milky;\n', `
half4 main(float2 p) {
  float2 uv = p / size;
  float3 n = domeNormal(uv);
  float ax = abs(acrossX(uv));
  float wall = smoothstep(0.45, 1.0, ax);
  // path length through the gel: longer at the walls (grazing view) and a touch at the cuticle
  float thick = opacity * (1.0 + 0.75 * wall + 0.25 * (1.0 - smoothstep(0.0, 0.3, uv.y)) - 0.18 * smoothstep(0.7, 1.0, uv.y));
  float a = clamp(1.0 - exp(-thick * 1.6), 0.0, 1.0);
  // deeper, more saturated tint where the layer is thick
  float3 tint = mix(color.rgb, color.rgb * color.rgb * 0.85, clamp(wall * edge * 0.9, 0.0, 1.0));
  tint = mix(tint, float3(1.0, 0.97, 0.96), milky * 0.35);
  // v5.2 body depth (tonal modelling, gentle edge, no ring) on the gel tint
  tint = shadeBodyUv(tint, n, edge * 0.5, uv);
  float s = specular(n, uv) * gloss;
  float3 env = coatEnv(n, gloss);
  float3 col = tint * a + env;
  // highlights sit on the clear coat: add premultiplied white
  float sa = clamp(s * 0.92, 0.0, 0.96);
  col = col * (1.0 - sa) + float3(sa);
  a = clamp(a + sa * (1.0 - a), 0.0, 1.0);
  return half4(half3(clamp(col, 0.0, 1.0)), half(a));
}`),
};
