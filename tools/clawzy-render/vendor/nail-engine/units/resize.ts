/**
 * What happens to the elements of a nail when its physical size or length changes (PHYSICAL-SCALE.md section 5):
 *   strokes and stickers scale with the nail (width ratio across, length ratio along);
 *   charms keep their mm size and only move proportionally; the caller re-validates afterwards.
 */
import type { MmPoint, NailFrame } from './frame';

export interface ResizeFactors {
  /** new / old physical width */
  wr: number;
  /** new / old physical length */
  lr: number;
  /** geometric mean, used for isotropic sizes (stroke widths) */
  sr: number;
}

export function resizeFactors(from: Pick<NailFrame, 'widthMm' | 'lengthMm'>, to: Pick<NailFrame, 'widthMm' | 'lengthMm'>): ResizeFactors {
  const wr = from.widthMm > 0 ? to.widthMm / from.widthMm : 1;
  const lr = from.lengthMm > 0 ? to.lengthMm / from.lengthMm : 1;
  return { wr, lr, sr: Math.sqrt(wr * lr) };
}

export const isIdentityResize = (f: ResizeFactors): boolean => Math.abs(f.wr - 1) < 1e-9 && Math.abs(f.lr - 1) < 1e-9;

/** A point keeps its relative position on the nail. */
export const scalePointMm = (p: MmPoint, f: ResizeFactors): MmPoint => ({ x: p.x * f.wr, y: p.y * f.lr });

/** Stroke points [x, y, ms]* scale across by wr and along by lr. */
export function scaleStrokePts(pts: readonly number[], f: ResizeFactors): number[] {
  const out = pts.slice();
  for (let i = 0; i + 2 < out.length; i += 3) {
    out[i] *= f.wr;
    out[i + 1] *= f.lr;
  }
  return out;
}

/** Stroke widths follow the geometric mean of the two ratios; a stroke is never thinner than `minMm`. */
export const scaleStrokeWidthMm = (widthMm: number, f: ResizeFactors, minMm: number): number => Math.max(minMm, widthMm * f.sr);

/** Sticker size scales with the nail (geometric mean of the ratios, so the artwork keeps its aspect). */
export const scaleStickerSizeMm = (size: { wMm: number; hMm: number }, f: ResizeFactors): { wMm: number; hMm: number } => ({
  wMm: size.wMm * f.sr,
  hMm: size.hMm * f.sr,
});
