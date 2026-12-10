/**
 * Physical tables of the millimetre coordinate system (docs/PHYSICAL-SCALE.md).
 * Every number here is real-world millimetres; nothing in this file knows about pixels or zoom.
 */

export const NAIL_SIZES = ['XS', 'S', 'M', 'L'] as const;
export type NailSize = (typeof NAIL_SIZES)[number];
export const DEFAULT_NAIL_SIZE: NailSize = 'M';

/** 0 = thumb .. 4 = pinky. */
export type FingerIndex = 0 | 1 | 2 | 3 | 4;
export const FINGER_INDICES: readonly FingerIndex[] = [0, 1, 2, 3, 4];

/** Hand of a nail. The nail-local +x axis points toward the pinky for the right hand; the left hand is mirrored. */
export type HandSide = 'left' | 'right';

/**
 * Nail-bed width at the widest point, in mm, per size and finger (thumb, index, middle, ring, pinky).
 * Source: docs/handora-nail-widths.json, copied from https://handoranails.com/pages/sizing-guide (fetched 2026-12-03).
 */
export const NAIL_WIDTH_MM: Readonly<Record<NailSize, readonly [number, number, number, number, number]>> = {
  XS: [14, 10, 11, 10, 8],
  S: [15, 11, 12, 11, 9],
  M: [16, 12, 13, 12, 10],
  L: [17, 13, 14, 13, 11],
};

export function nailWidthMm(finger: FingerIndex, size: NailSize): number {
  return NAIL_WIDTH_MM[size][finger];
}

export const isNailSize = (v: unknown): v is NailSize => typeof v === 'string' && (NAIL_SIZES as readonly string[]).includes(v);

/* ------------------------------------------------------------------ brushes */

/** Thinnest line a nail technician can paint by hand with a liner (#000 / 3-0). Nothing in the document is thinner. */
export const MIN_STROKE_MM = 0.2;
/** Dots smaller than this cannot be made with a dotting tool. */
export const MIN_DOT_MM = 0.3;
/** Two painted strokes closer than this merge into one. */
export const MIN_STROKE_GAP_MM = 0.2;

export type BrushStepId = 'b000' | 'b00' | 'b0' | 'b1' | 'b2' | 'flat1' | 'flat2' | 'flat3';

export interface BrushStep {
  id: BrushStepId;
  /** name printed on the brush / shown in the picker */
  label: string;
  /** stroke width in mm */
  widthMm: number;
  kind: 'round' | 'flat';
}

/** Real brush steps. To be confirmed by Handora technicians (PHYSICAL-SCALE.md section 3). */
export const BRUSH_STEPS: readonly BrushStep[] = [
  { id: 'b000', label: '#000', widthMm: 0.2, kind: 'round' },
  { id: 'b00', label: '#00', widthMm: 0.3, kind: 'round' },
  { id: 'b0', label: '#0', widthMm: 0.4, kind: 'round' },
  { id: 'b1', label: '#1', widthMm: 0.6, kind: 'round' },
  { id: 'b2', label: '#2', widthMm: 0.8, kind: 'round' },
  { id: 'flat1', label: 'Flat 1 mm', widthMm: 1, kind: 'flat' },
  { id: 'flat2', label: 'Flat 2 mm', widthMm: 2, kind: 'flat' },
  { id: 'flat3', label: 'Flat 3 mm', widthMm: 3, kind: 'flat' },
];

/** The brush table is a first estimate and still has to be confirmed by the Handora technicians. */
export const BRUSH_STEPS_CONFIRMED = false;
export const BRUSH_STEPS_NOTE = 'to be confirmed by Handora technicians';

export const DEFAULT_BRUSH_STEP: BrushStepId = 'b1';

export function brushStep(id: BrushStepId): BrushStep {
  return BRUSH_STEPS.find((b) => b.id === id) ?? BRUSH_STEPS[3];
}

export const isBrushStepId = (v: unknown): v is BrushStepId => typeof v === 'string' && BRUSH_STEPS.some((b) => b.id === v);

/** The brush step whose width is closest to `widthMm` (used when migrating free widths). */
export function nearestBrushStep(widthMm: number): BrushStep {
  let best = BRUSH_STEPS[0];
  for (const b of BRUSH_STEPS) if (Math.abs(b.widthMm - widthMm) < Math.abs(best.widthMm - widthMm)) best = b;
  return best;
}

/** A stroke is never thinner than the finest real brush. */
export const clampStrokeMm = (widthMm: number): number => (Number.isFinite(widthMm) ? Math.max(MIN_STROKE_MM, widthMm) : MIN_STROKE_MM);

/** Dotting tool tip diameters in mm. To be confirmed by Handora technicians. */
export const DOT_TOOL_TIPS_MM: readonly number[] = [0.5, 1, 1.5, 2, 2.5, 3];
export const DEFAULT_DOT_TIP_MM = 1.5;

export const clampDotMm = (tipMm: number): number => (Number.isFinite(tipMm) ? Math.min(6, Math.max(MIN_DOT_MM, tipMm)) : DEFAULT_DOT_TIP_MM);

/** Tolerance before an element sticking out of the nail outline is flagged (PHYSICAL-SCALE.md section 2). */
export const OVERFLOW_TOLERANCE_MM = 0.5;
