import { COMMON_UNIFORMS, compose } from './common';
import { ShaderDef } from './types';

/**
 * Cream / classic gel: opaque color under a thick clear top coat. Body darkens and saturates toward the
 * side walls, one long sharp window streak + faint secondary streak, glassy Fresnel at the walls.
 */
export const solid: ShaderDef = {
  id: 'solid',
  uniforms: COMMON_UNIFORMS,
  sksl: compose('', `
half4 main(float2 p) {
  float2 uv = p / size;
  float3 n = domeNormal(uv);
  float3 col = shadeBodyUv(color.rgb, n, edge, uv);
  // very slight self-levelling thickness variation: the gel pools a hair deeper mid-nail
  col *= 1.0 - 0.04 * (1.0 - abs(acrossX(uv))) * smoothstep(0.1, 0.6, uv.y);
  col = applyGloss(col, n, uv, gloss);
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`),
};
