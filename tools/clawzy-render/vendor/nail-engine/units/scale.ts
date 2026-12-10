/**
 * mm <-> screen conversion. Zoom and pinch only change the scale; they never change any size in mm.
 *   pt = mm * scale(view, zoom)
 */

/** View description: points per millimetre at zoom 1. */
export interface ViewScale {
  ptPerMm: number;
}

/** Points per millimetre at `zoom` (zoom 1 = fit). */
export function scaleOf(view: ViewScale, zoom = 1): number {
  return view.ptPerMm * (Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
}

export const mmToPt = (mm: number, ptPerMm: number): number => mm * ptPerMm;
export const ptToMm = (pt: number, ptPerMm: number): number => (ptPerMm > 0 ? pt / ptPerMm : 0);

/** View scale that makes a nail of `widthMm` fill `widthPt` points. */
export const viewScaleForWidth = (widthPt: number, widthMm: number): ViewScale => ({ ptPerMm: widthMm > 0 ? widthPt / widthMm : 1 });

export const clampMm = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

export const round3 = (v: number): number => Math.round(v * 1000) / 1000;

export function normalizeDeg(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}
