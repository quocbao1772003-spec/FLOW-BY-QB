import { COMMON_UNIFORMS, compose } from './common';
import { ShaderDef } from './types';

/**
 * Chrome / mirror / metallic: the nail reflects a studio environment made of tall light and dark
 * panels, so the result is strong VERTICAL bright/dark bands that bend with the dome, tinted by the
 * gel color. `contrast` lowers for metallic foil (softer bands + fine brushed grain).
 */
export const chrome: ShaderDef = {
  id: 'chrome',
  uniforms: [
    ...COMMON_UNIFORMS,
    { name: 'contrast', type: 'float', default: 0.85, min: 0, max: 1, doc: 'Reflection contrast (mirror=0.9, metallic foil=0.45).' },
    { name: 'tintStrength', type: 'float', default: 0.55, min: 0, max: 1, doc: 'How much the gel color tints the metal.' },
    { name: 'flow', type: 'float', default: 0.0, min: -1, max: 1, doc: 'Shifts the environment panels sideways.' },
  ],
  sksl: compose('uniform float contrast;\nuniform float tintStrength;\nuniform float flow;\n', `
half4 main(float2 p) {
  float2 uv = p / size;
  float3 n = domeNormal(uv);
  float2 r = tiltedRefl(n);
  float x = r.x + flow * 0.3 + 0.10 * r.y + 0.06 * (vnoise(uv * float2(2.0, 3.0) + 7.0) - 0.5);
  // studio environment: wide bright soft-box (left-centre), a broad dark zone right of centre,
  // a thin bright rim light on the right wall, darker floor toward the tip
  float env = 0.38;
  env += 0.55 * exp(-sq((x + 0.30) / 0.45));
  env += 0.25 * exp(-sq((x + 0.72) / 0.14));
  env -= 0.24 * exp(-sq((x - 0.38) / 0.24));
  env += 0.40 * exp(-sq((x - 0.82) / 0.09));
  env += 0.12 * smoothstep(0.3, -0.7, r.y) - 0.16 * smoothstep(-0.1, 0.6, r.y);
  // metallic foils: fine isotropic micro texture instead of mirror smoothness
  float grain = (hash21(floor(p * 0.8)) - 0.5) * (1.0 - contrast) * 0.16;
  env = clamp(mix(0.6, env, contrast) + grain, 0.0, 1.05);
  float3 tint = mix(float3(1.0), color.rgb * 1.08, tintStrength);
  float3 metal = tint * (0.12 + 0.95 * env) + float3(0.08) * pow(env, 6.0);
  metal = mix(metal, metal * metal * 1.15, 0.25 * contrast);
  metal *= 1.0 - edgeFactor(n) * edge * 0.35;
  // the clear coat still adds its streak, weaker on mirror (already bright)
  metal = mix(metal, float3(1.0), clamp(specular(n, uv) * gloss * 0.35, 0.0, 0.6));
  return half4(half3(clamp(metal, 0.0, 1.0)), 1.0);
}`),
};
