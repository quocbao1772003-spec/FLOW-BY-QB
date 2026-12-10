import { COMMON_UNIFORMS, compose } from './common';
import { ShaderDef } from './types';

const SPARKLE_UNIFORMS = [
  ...COMMON_UNIFORMS,
  { name: 'seed', type: 'float' as const, default: [1], min: 0, max: 100, doc: 'Random seed (same seed = same flakes).' },
  { name: 'cell', type: 'float' as const, default: [9], min: 2, max: 40, doc: 'Flake grid cell size in px.' },
  { name: 'density', type: 'float' as const, default: [0.5], min: 0, max: 1, doc: 'Fraction of cells containing a flake.' },
  { name: 'flakeSize', type: 'float' as const, default: [0.34], min: 0.08, max: 0.6, doc: 'Flake radius relative to cell.' },
  { name: 'flakeColor', type: 'float4' as const, default: [1, 0.96, 0.9, 1], doc: 'Flake base color (RGBA).' },
  { name: 'colorful', type: 'float' as const, default: [0], min: 0, max: 1, doc: 'Mix of random hues in the flakes (glitter = 0.5).' },
  { name: 'twinkle', type: 'float' as const, default: [0.6], min: 0, max: 1, doc: 'Fraction of flakes catching the light (bright glints).' },
  { name: 'bandStrength', type: 'float' as const, default: [0], min: 0, max: 1, doc: 'v5 shimmer: magnetic light crescent along the right wall + dense fine glitter (shimmer = 1, glitter/sugar = 0).' },
  { name: 'grainAmt', type: 'float' as const, default: [0], min: 0, max: 1, doc: 'Sugar texture: raised grains with micro shadows, mostly matte (sugar=0.75).' },
];

const BODY = `
half4 main(float2 p) {
  float2 uv = p / size;
  float3 n = domeNormal(uv);
  float3 col = shadeBodyUv(color.rgb, n, edge, uv);
  // two flake layers: big (cell) and small (cell * 0.55), so sizes vary like a real glitter mix
  float2 gp = p / cell;
  float f1 = flakeField(gp, seed, flakeSize, density);
  float id1 = flakeId(gp, seed, density);
  float2 gp2 = p / (cell * 0.55) + 17.0;
  float f2 = flakeField(gp2, seed + 3.0, flakeSize * 0.9, density * 0.8);
  float id2 = flakeId(gp2, seed + 3.0, density * 0.8);
  // each flake has its own tilt: it is either "lit" (catches the window) or dark-ish (reflects body)
  float lit1 = step(1.0 - twinkle * 0.55, fract(id1 * 7.31 + n.x * 0.6));
  float lit2 = step(1.0 - twinkle * 0.45, fract(id2 * 5.17 + n.x * 0.6));
  float3 fc1 = mix(flakeColor.rgb, hueCos(id1 * 3.0 + 0.2) * 0.8 + 0.25, colorful);
  float3 fc2 = mix(flakeColor.rgb, hueCos(id2 * 3.0 + 0.6) * 0.8 + 0.25, colorful * 0.7);
  // fine shimmer: micro flakes take the gel's own hue (pale, not white confetti)
  float fine = smoothstep(7.0, 4.0, cell);
  fc1 = mix(fc1, color.rgb * 0.55 + 0.5, fine * 0.65);
  fc2 = mix(fc2, color.rgb * 0.55 + 0.5, fine * 0.65);
  float3 dim1 = mix(col, fc1 * 0.75, 0.55);
  float3 dim2 = mix(col, fc2 * 0.75, 0.45);
  float3 hot1 = fc1 * 1.15 + 0.25;
  float3 hot2 = fc2 * 1.1 + 0.2;
  col = mix(col, mix(dim2, hot2, lit2), f2 * (1.0 - f1));
  col = mix(col, mix(dim1, hot1, lit1), f1);
  // star glints on the brightest lit flakes
  float star = f1 * lit1 * step(0.86, fract(id1 * 13.7));
  col += float3(star) * 0.35;
  // sugar: raised grains with light from upper-left (bright up-left edge, shadow down-right)
  float gs = cell * 0.5;
  float2 gq = p / gs;
  float h0 = vnoise(gq + seed * 9.0);
  float hx = vnoise(gq + seed * 9.0 + float2(0.18, 0.0));
  float hy = vnoise(gq + seed * 9.0 + float2(0.0, 0.18));
  float slope = (h0 - hx) * 0.7 + (h0 - hy) * 0.9;
  float bumps = vnoise(p * 0.9 + seed * 2.0);
  col *= 1.0 + grainAmt * (slope * 1.6 + (bumps - 0.5) * 0.22);
  col += grainAmt * float3(microSpark(p + seed * 5.0, seed, 0.05)) * 0.35;
  // v5 shimmer (approved 2026-12-03): dense fine grain everywhere + light crescent on the right made of glitter
  if (bandStrength > 0.0) {
    float light = clamp(0.35 + 0.65 * n.z + 0.25 * (1.0 - clamp(n.x * 0.55 + n.y * 0.83, 0.0, 1.0)), 0.0, 1.2);
    float lum = dot(color.rgb, float3(0.2126, 0.7152, 0.0722));
    float gn = hash21(floor(p * 1.2) + seed * 1.7) * 2.0 - 1.0;
    col *= 1.0 + 0.16 * gn * light * bandStrength;
    float mb = magCrescent(uv, 0.86, 0.19, 0.12) * bandStrength;
    float3 bc = color.rgb * 0.15 + 0.85;
    col *= 1.0 - 0.26 * magValley(uv, 0.68, 0.07) * bandStrength;
    col = col * (1.0 - 0.15 * mb) + bc * (1.0 * mb);
    col = shoulder(col, 0.48, 0.26);
    float g = glitterV5(p, seed + 11.0, 0.036, 12.0, mb);
    col += bc * (0.40 * light * (0.35 + 0.65 * sqrt(lum)) + 1.6 * mb) * g * (1.0 - 0.35 * lum) * bandStrength;
    col = shoulder(col, 0.62, 0.26);
  }
  // clear coat (sugar has none -> soft only)
  float gl = gloss * (1.0 - 0.85 * grainAmt);
  col = applyGloss(col, n, uv, gl);
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`;

const DECL = 'uniform float seed;\nuniform float cell;\nuniform float density;\nuniform float flakeSize;\nuniform float4 flakeColor;\nuniform float colorful;\nuniform float twinkle;\nuniform float bandStrength;\nuniform float grainAmt;\n';

/**
 * One procedural-flake shader backing three finishes:
 * glitter (two sizes of flakes, some catching the light, under a glossy top coat),
 * shimmer (dense fine micro-flakes), sugar (raised grains, mostly matte).
 */
export const sparkle: ShaderDef = {
  id: 'sparkle',
  uniforms: SPARKLE_UNIFORMS as ShaderDef['uniforms'],
  sksl: compose(DECL, BODY),
};
