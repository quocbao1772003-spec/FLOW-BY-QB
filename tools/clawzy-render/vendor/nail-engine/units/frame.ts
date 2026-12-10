/**
 * The nail-local millimetre frame.
 *
 *   origin  = centre of the cuticle line
 *   +y      = along the nail axis toward the free edge (tip)
 *   +x      = toward the pinky of the RIGHT hand; the left hand is mirrored (x -> -x)
 *
 * The render box of nail-engine (cuticle on top, tip down, thumb width 100) is related to it by one uniform scale
 * `unitsPerMm = box width / physical width`, so a charm of 5 mm on a 16 mm thumb covers exactly 5/16 of its width.
 */
import { cubicAt, parsePath, type Pt } from '../bezier';
import {
  FINGERS,
  generateNail,
  lengthMm as catalogLengthMm,
  type LengthInfo,
  type LengthName,
  type NailGeometry,
  type ShapeName,
} from '../shapes';
import { nailWidthMm, type FingerIndex, type HandSide, type NailSize } from './tables';

export interface MmPoint {
  x: number;
  y: number;
}

export interface NailFrame {
  shape: ShapeName;
  length: LengthName;
  finger: FingerIndex;
  size: NailSize;
  hand: HandSide;
  /** physical nail-bed width, mm (Handora size chart) */
  widthMm: number;
  /** physical length of the drawn outline, mm (box height / unitsPerMm) */
  lengthMm: number;
  /** nail-local render units per mm */
  unitsPerMm: number;
  /** render box size, units */
  boxW: number;
  boxH: number;
  /** cuticle centre in the render box, units */
  originX: number;
  originY: number;
  /** +1 right hand, -1 left hand (screen x = sign * local x) */
  sign: 1 | -1;
  /** the engine geometry (shared, do not mutate) */
  geometry: NailGeometry;
}

const frameCache = new Map<string, NailFrame>();

export function nailFrame(shape: ShapeName, length: LengthName, finger: FingerIndex, size: NailSize, hand: HandSide): NailFrame {
  const key = `${shape}|${length}|${finger}|${size}|${hand}`;
  let f = frameCache.get(key);
  if (!f) {
    const geometry = generateNail(shape, length, FINGERS[finger], hand === 'left' ? 'Left' : 'Right');
    const widthMm = nailWidthMm(finger, size);
    const unitsPerMm = geometry.width / widthMm;
    f = {
      shape,
      length,
      finger,
      size,
      hand,
      widthMm,
      lengthMm: geometry.height / unitsPerMm,
      unitsPerMm,
      boxW: geometry.width,
      boxH: geometry.height,
      originX: geometry.cuticle.x,
      originY: geometry.cuticle.y,
      sign: hand === 'right' ? 1 : -1,
      geometry,
    };
    frameCache.set(key, f);
  }
  return f;
}

/** Handora catalogue length range of the frame's shape and length ("26-29 mm"). Distinct from `frame.lengthMm`. */
export const catalogLengthOf = (frame: Pick<NailFrame, 'shape' | 'length'>): LengthInfo => catalogLengthMm(frame.shape, frame.length);

/* ------------------------------------------------------------------ transforms */

/** Nail-local mm -> render-box units (origin top-left of the box). */
export function mmToBox(frame: NailFrame, x: number, y: number): Pt {
  return { x: frame.originX + frame.sign * x * frame.unitsPerMm, y: frame.originY + y * frame.unitsPerMm };
}

/** Render-box units -> nail-local mm. */
export function boxToMm(frame: NailFrame, bx: number, by: number): MmPoint {
  return { x: (frame.sign * (bx - frame.originX)) / frame.unitsPerMm, y: (by - frame.originY) / frame.unitsPerMm };
}

/** A length in mm -> render-box units. */
export const mmToUnits = (frame: Pick<NailFrame, 'unitsPerMm'>, mm: number): number => mm * frame.unitsPerMm;
export const unitsToMm = (frame: Pick<NailFrame, 'unitsPerMm'>, units: number): number => units / frame.unitsPerMm;

/** Placement transform of nail-engine / layout: canvas = box * scale + (tx, ty). */
export interface BoxTransform {
  tx: number;
  ty: number;
  scale: number;
}

export function mmToCanvas(frame: NailFrame, t: BoxTransform, x: number, y: number): Pt {
  const b = mmToBox(frame, x, y);
  return { x: b.x * t.scale + t.tx, y: b.y * t.scale + t.ty };
}

export function canvasToMm(frame: NailFrame, t: BoxTransform, px: number, py: number): MmPoint {
  return boxToMm(frame, (px - t.tx) / t.scale, (py - t.ty) / t.scale);
}

/** Canvas points per mm of a placed nail. */
export const canvasPtPerMm = (frame: Pick<NailFrame, 'unitsPerMm'>, t: Pick<BoxTransform, 'scale'>): number => frame.unitsPerMm * t.scale;

/** Mirror a local point to the other hand's frame (same physical spot on the mirrored nail). */
export const mirrorMm = (p: MmPoint): MmPoint => ({ x: -p.x, y: p.y });
/** Mirror a rotation (degrees, clockwise on screen). */
export const mirrorRotation = (deg: number): number => (deg === 0 ? 0 : -deg);

/** x of a local mm point on the screen-aligned axis (+x = screen right): hand sign applied. */
export const screenX = (frame: Pick<NailFrame, 'sign'>, xMm: number): number => frame.sign * xMm;

/* ------------------------------------------------------------------ outline (mm) */

const outlineCache = new Map<string, MmPoint[]>();

/** Closed nail outline as a polygon in nail-local mm (the same outline that is drawn on screen). */
export function outlineMm(frame: NailFrame): MmPoint[] {
  const key = `${frame.shape}|${frame.length}|${frame.finger}|${frame.size}|${frame.hand}`;
  let poly = outlineCache.get(key);
  if (!poly) {
    poly = [];
    for (const c of parsePath(frame.geometry.path)) {
      for (let i = 0; i < 12; i++) {
        const p = cubicAt(c, i / 12);
        poly.push(boxToMm(frame, p.x, p.y));
      }
    }
    outlineCache.set(key, poly);
  }
  return poly;
}

export function boundsMm(frame: NailFrame): { minX: number; minY: number; maxX: number; maxY: number } {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of outlineMm(frame)) {
    b.minX = Math.min(b.minX, p.x);
    b.maxX = Math.max(b.maxX, p.x);
    b.minY = Math.min(b.minY, p.y);
    b.maxY = Math.max(b.maxY, p.y);
  }
  return b;
}

export function pointInPolygon(poly: readonly MmPoint[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Distance from a point to the polygon edge (mm). */
export function distanceToPolygon(poly: readonly MmPoint[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    best = Math.min(best, distToSegment(x, y, poly[j], poly[i]));
  }
  return best;
}

export function distToSegment(x: number, y: number, a: MmPoint, b: MmPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / l2));
  return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
}

/** Signed distance outside the outline: > 0 outside (how far), <= 0 inside. */
export function outsideDistanceMm(frame: NailFrame, x: number, y: number): number {
  const poly = outlineMm(frame);
  const d = distanceToPolygon(poly, x, y);
  return pointInPolygon(poly, x, y) ? -d : d;
}

/** Half-width of the outline (mm) at depth y (mm from the cuticle); 0 outside the nail length. */
export function halfWidthMmAt(frame: NailFrame, y: number): number {
  const poly = outlineMm(frame);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > y !== b.y > y) {
      const x = a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y);
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
  }
  return hi > lo ? (hi - lo) / 2 : 0;
}

/** Move a point to the nearest spot inside the outline expanded by `marginMm` (clamp; points already inside are unchanged). */
export function clampToOutline(frame: NailFrame, p: MmPoint, marginMm = 0): MmPoint {
  const d = outsideDistanceMm(frame, p.x, p.y);
  if (d <= marginMm) return p;
  const poly = outlineMm(frame);
  let best = poly[0];
  let bestD = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j];
    const b = poly[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    const q = { x: a.x + t * dx, y: a.y + t * dy };
    const dd = Math.hypot(p.x - q.x, p.y - q.y);
    if (dd < bestD) {
      bestD = dd;
      best = q;
    }
  }
  // pull the edge point back toward the centre line by the margin
  const c = { x: 0, y: frame.lengthMm / 2 };
  const vx = c.x - best.x;
  const vy = c.y - best.y;
  const len = Math.hypot(vx, vy) || 1;
  return { x: best.x + (vx / len) * -marginMm, y: best.y + (vy / len) * -marginMm };
}
