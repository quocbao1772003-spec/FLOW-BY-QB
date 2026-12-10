/**
 * Manufacturability checks of the elements on one nail (all in nail-local mm):
 *   overflow  an element sticks out of the nail outline by more than 0.5 mm
 *   overlap   two charms overlap
 *   tooFine   a dot < 0.3 mm, a stroke < 0.2 mm, or a gap between two strokes < 0.2 mm (cannot be painted by hand)
 *   lowDpi    a sticker source image has less than 600 dpi at its chosen size
 */
import { distToSegment, outsideDistanceMm, type MmPoint, type NailFrame } from './frame';
import { checkStickerDpi, PRINT_DPI } from './print';
import { MIN_DOT_MM, MIN_STROKE_GAP_MM, MIN_STROKE_MM, OVERFLOW_TOLERANCE_MM } from './tables';

export interface StrokeElement {
  id: string;
  widthMm: number;
  /** flat [x, y, ms, x, y, ms, ...] in mm */
  pts: ArrayLike<number>;
}

export interface DotElement {
  id: string;
  tipMm: number;
}

/** Axis-aligned rectangle rotated about its centre (rot in degrees, clockwise in the local frame). */
export interface BoxElement {
  id: string;
  xMm: number;
  yMm: number;
  wMm: number;
  hMm: number;
  rot: number;
}

export interface StickerElement extends BoxElement {
  /** effective resolution of the source image at its CURRENT size is computed from `srcPx`; `srcDpi` is only informational */
  srcPx?: number;
  /** true for vector art (never low dpi) */
  vector?: boolean;
}

export interface NailElements {
  strokes?: readonly StrokeElement[];
  dots?: readonly DotElement[];
  stickers?: readonly StickerElement[];
  charms?: readonly BoxElement[];
}

export type UnitWarningKind = 'overflow' | 'overlap' | 'tooFine' | 'lowDpi';

export interface UnitWarning {
  kind: UnitWarningKind;
  /** ids of the elements involved (one, or two for overlap) */
  ids: string[];
  /** overflow: how far (mm) the element sticks out; tooFine: the offending size; lowDpi: effective dpi */
  value: number;
}

/* ------------------------------------------------------------------ geometry */

/** Corners of a rotated rectangle. */
export function boxCorners(b: BoxElement): MmPoint[] {
  const r = (b.rot * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const hw = b.wMm / 2;
  const hh = b.hMm / 2;
  return (
    [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ] as const
  ).map(([x, y]) => ({ x: b.xMm + x * c - y * s, y: b.yMm + x * s + y * c }));
}

/** Largest distance (mm) any corner or edge midpoint of the element lies outside the nail outline; 0 when inside. */
export function overflowMm(frame: NailFrame, b: BoxElement): number {
  const corners = boxCorners(b);
  let worst = 0;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const n = corners[(i + 1) % corners.length];
    worst = Math.max(worst, outsideDistanceMm(frame, a.x, a.y));
    worst = Math.max(worst, outsideDistanceMm(frame, (a.x + n.x) / 2, (a.y + n.y) / 2));
  }
  return Math.max(0, worst);
}

/** Separating-axis test: do two rotated rectangles overlap by more than `slackMm` along every axis? */
export function boxesOverlap(a: BoxElement, b: BoxElement, slackMm = 0.05): boolean {
  const pa = boxCorners(a);
  const pb = boxCorners(b);
  for (const poly of [pa, pb]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      const ax = -(q.y - p.y);
      const ay = q.x - p.x;
      const len = Math.hypot(ax, ay) || 1;
      let minA = Infinity;
      let maxA = -Infinity;
      let minB = Infinity;
      let maxB = -Infinity;
      for (const v of pa) {
        const d = (v.x * ax + v.y * ay) / len;
        minA = Math.min(minA, d);
        maxA = Math.max(maxA, d);
      }
      for (const v of pb) {
        const d = (v.x * ax + v.y * ay) / len;
        minB = Math.min(minB, d);
        maxB = Math.max(maxB, d);
      }
      if (maxA - slackMm <= minB || maxB - slackMm <= minA) return false;
    }
  }
  return true;
}

function polyline(pts: ArrayLike<number>, maxPoints = 60): MmPoint[] {
  const n = Math.floor(pts.length / 3);
  const step = Math.max(1, Math.ceil(n / maxPoints));
  const out: MmPoint[] = [];
  for (let i = 0; i < n; i += step) out.push({ x: pts[i * 3], y: pts[i * 3 + 1] });
  if (n > 0 && (n - 1) % step !== 0) out.push({ x: pts[(n - 1) * 3], y: pts[(n - 1) * 3 + 1] });
  return out;
}

function segSegDistance(a: MmPoint, b: MmPoint, c: MmPoint, d: MmPoint): number {
  // segments that cross have distance 0
  const o = (p: MmPoint, q: MmPoint, r: MmPoint): number => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  if (o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0) return 0;
  return Math.min(distToSegment(a.x, a.y, c, d), distToSegment(b.x, b.y, c, d), distToSegment(c.x, c.y, a, b), distToSegment(d.x, d.y, a, b));
}

/** Smallest distance between the centre lines of two strokes (mm). */
export function polylineDistance(a: readonly MmPoint[], b: readonly MmPoint[]): number {
  let best = Infinity;
  if (a.length === 1) a = [a[0], a[0]];
  if (b.length === 1) b = [b[0], b[0]];
  for (let i = 0; i + 1 < a.length; i++) {
    for (let j = 0; j + 1 < b.length; j++) best = Math.min(best, segSegDistance(a[i], a[i + 1], b[j], b[j + 1]));
  }
  return best;
}

/** Clear gap (mm) between two painted strokes: centre line distance minus both half widths (<= 0 means they touch). */
export function strokeGapMm(a: StrokeElement, b: StrokeElement): number {
  return polylineDistance(polyline(a.pts), polyline(b.pts)) - a.widthMm / 2 - b.widthMm / 2;
}

/* ------------------------------------------------------------------ validators */

/** Gap analysis is quadratic; nails with more strokes than this are only checked per stroke. */
const MAX_GAP_STROKES = 24;

export const isDotTooFine = (tipMm: number): boolean => tipMm < MIN_DOT_MM - 1e-9;
export const isStrokeTooFine = (widthMm: number): boolean => widthMm < MIN_STROKE_MM - 1e-9;
export const isGapTooFine = (gapMm: number): boolean => gapMm > 1e-6 && gapMm < MIN_STROKE_GAP_MM - 1e-9;

/** All warnings of one nail. */
export function validateNail(frame: NailFrame, el: NailElements): UnitWarning[] {
  const out: UnitWarning[] = [];

  for (const s of el.stickers ?? []) {
    const over = overflowMm(frame, s);
    if (over > OVERFLOW_TOLERANCE_MM) out.push({ kind: 'overflow', ids: [s.id], value: over });
    if (!s.vector && s.srcPx !== undefined && s.wMm > 0) {
      const c = checkStickerDpi(s.srcPx, s.wMm, PRINT_DPI);
      if (!c.ok) out.push({ kind: 'lowDpi', ids: [s.id], value: c.dpi });
    }
  }

  const charms = el.charms ?? [];
  for (const c of charms) {
    const over = overflowMm(frame, c);
    if (over > OVERFLOW_TOLERANCE_MM) out.push({ kind: 'overflow', ids: [c.id], value: over });
  }
  for (let i = 0; i < charms.length; i++) {
    for (let j = i + 1; j < charms.length; j++) {
      if (boxesOverlap(charms[i], charms[j])) out.push({ kind: 'overlap', ids: [charms[i].id, charms[j].id], value: 0 });
    }
  }

  for (const d of el.dots ?? []) {
    if (isDotTooFine(d.tipMm)) out.push({ kind: 'tooFine', ids: [d.id], value: d.tipMm });
  }

  const strokes = el.strokes ?? [];
  for (const s of strokes) {
    if (isStrokeTooFine(s.widthMm)) out.push({ kind: 'tooFine', ids: [s.id], value: s.widthMm });
  }
  const gapLimit = strokes.length <= MAX_GAP_STROKES ? strokes.length : 0;
  for (let i = 0; i < gapLimit; i++) {
    for (let j = i + 1; j < gapLimit; j++) {
      const gap = strokeGapMm(strokes[i], strokes[j]);
      if (isGapTooFine(gap)) out.push({ kind: 'tooFine', ids: [strokes[i].id, strokes[j].id], value: gap });
    }
  }
  return out;
}


