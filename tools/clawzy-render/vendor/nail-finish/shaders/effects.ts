import { UniformDef, hexToRgba } from './types';
import { aurora } from './aurora';
import { chrome } from './chrome';
import { sugar } from './sugar';

/**
 * Effect catalog (SPEC 5.8 / BR-005 effect ids: aurora, chrome, sugar): each effect has 5 colour variants.
 * A variant is a swatch colour + the uniform values of the effect shader; build the full uniform set with
 * `effectUniforms` and pack it with `packUniforms(SHADERS[effect.shader], values)`.
 */
export type EffectId = 'aurora' | 'chrome' | 'sugar';

export interface EffectVariant {
  id: string;
  name: string;
  /** swatch / base colour '#RRGGBB' (becomes the shader's `color`) */
  hex: string;
  /** uniform overrides on top of the effect defaults */
  params: Record<string, number | number[]>;
}

export interface EffectDef {
  id: EffectId;
  name: string;
  /** id in SHADERS */
  shader: 'aurora' | 'chrome' | 'sugar';
  /** uniforms shared by every variant */
  params: Record<string, number | number[]>;
  variants: EffectVariant[];
}

export const EFFECTS: EffectDef[] = [
  {
    id: 'aurora',
    name: 'Aurora',
    shader: 'aurora',
    params: { gloss: 0.8, edge: 0.5 },
    variants: [
      { id: 'opal', name: 'Opal', hex: '#D9C6F0', params: { shift: 0.65, strength: 0.6 } },
      { id: 'rose', name: 'Rose', hex: '#F0B4D0', params: { shift: 0.0, strength: 0.55 } },
      { id: 'arctic', name: 'Arctic', hex: '#B6D4F0', params: { shift: 0.35, strength: 0.6 } },
      { id: 'mermaid', name: 'Mermaid', hex: '#B5E3D2', params: { shift: 0.2, strength: 0.6 } },
      { id: 'sunset', name: 'Sunset', hex: '#F5CDB8', params: { shift: 0.88, strength: 0.55 } },
    ],
  },
  {
    id: 'chrome',
    name: 'Chrome',
    shader: 'chrome',
    params: { gloss: 0.5, edge: 0.6 },
    variants: [
      { id: 'silver', name: 'Silver', hex: '#CFCFD6', params: { contrast: 0.88, tintStrength: 0.35 } },
      { id: 'gold', name: 'Gold', hex: '#E8C25A', params: { contrast: 0.85, tintStrength: 0.75 } },
      { id: 'rose', name: 'Rose', hex: '#E7A6B4', params: { contrast: 0.85, tintStrength: 0.7 } },
      { id: 'violet', name: 'Violet', hex: '#C69DE6', params: { contrast: 0.85, tintStrength: 0.7 } },
      { id: 'ice', name: 'Ice', hex: '#BCD8EE', params: { contrast: 0.85, tintStrength: 0.6 } },
    ],
  },
  {
    id: 'sugar',
    name: 'Sugar',
    shader: 'sugar',
    params: { gloss: 0.5, edge: 0.5, grain: 3.2, emboss: 0.8, sparkle: 0.5 },
    variants: [
      { id: 'white', name: 'White', hex: '#FBF8F6', params: {} },
      { id: 'pink', name: 'Pink', hex: '#F7B3CB', params: {} },
      { id: 'lilac', name: 'Lilac', hex: '#D0B8EE', params: {} },
      { id: 'mint', name: 'Mint', hex: '#B4E6CF', params: {} },
      { id: 'sky', name: 'Sky', hex: '#B5D5F0', params: {} },
    ],
  },
];

export const getEffect = (id: string): EffectDef | undefined => EFFECTS.find((e) => e.id === id);

const SHADER_DEFS = { aurora, chrome, sugar };

const clamp = (u: UniformDef | undefined, v: number): number => (u ? Math.min(u.max ?? Infinity, Math.max(u.min ?? -Infinity, v)) : v);

/**
 * Uniform values of an effect variant: effect params < variant params < overrides, `color` from the variant hex,
 * scalar values clamped to the uniform range. Throws on an unknown effect / variant.
 */
export function effectUniforms(effectId: EffectId, variantId: string, overrides: Record<string, number | number[]> = {}): Record<string, number | number[]> {
  const eff = getEffect(effectId);
  const v = eff?.variants.find((x) => x.id === variantId);
  if (!eff || !v) throw new Error(`unknown effect variant: ${effectId}/${variantId}`);
  const def = SHADER_DEFS[eff.shader];
  const raw: Record<string, number | number[]> = { color: hexToRgba(v.hex), ...eff.params, ...v.params, ...overrides };
  const out: Record<string, number | number[]> = {};
  for (const [k, val] of Object.entries(raw)) {
    const u = def.uniforms.find((x) => x.name === k);
    if (!u) continue;
    out[k] = typeof val === 'number' ? clamp(u, val) : val;
  }
  return out;
}
