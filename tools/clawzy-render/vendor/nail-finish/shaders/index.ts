export * from './types';
export { COMMON_UNIFORMS } from './common';
export { solid } from './solid';
export { jelly } from './jelly';
export { matte } from './matte';
export { chrome } from './chrome';
export { catEye } from './catEye';
export { aurora } from './aurora';
export { pearl } from './pearl';
export { sparkle } from './sparkle';
export { sugar } from './sugar';
export {
  leopard, cow, stripe, lace, PATTERNS, getPattern, patternUniforms, patternColorwayUniforms, patternDefaults,
} from './patterns';
export type { PatternId, PatternShaderId, PatternColorway, PatternDef, PatternOptions } from './patterns';
export { EFFECTS, getEffect, effectUniforms } from './effects';
export {
  composeFinish, finishKey, parseFinishKey, LEGACY_FINISH_SPEC, REVIEW_SPECS, BASES, EFFECT_NAMES, SURFACES, COMPOSE_UNIFORMS,
} from './compose';
export type { FinishSpec, BaseId, EffectName, SurfaceId } from './compose';
export type { EffectId, EffectVariant, EffectDef } from './effects';
import { solid } from './solid';
import { jelly } from './jelly';
import { matte } from './matte';
import { chrome } from './chrome';
import { catEye } from './catEye';
import { aurora } from './aurora';
import { pearl } from './pearl';
import { sparkle } from './sparkle';
import { sugar } from './sugar';
import { leopard, cow, stripe, lace } from './patterns';
import { ShaderDef } from './types';

export const SHADERS: Record<string, ShaderDef> = { solid, jelly, matte, chrome, catEye, aurora, pearl, sparkle, sugar, leopard, cow, stripe, lace };
export type ShaderId = keyof typeof SHADERS;
