import { Bounds, Pt, cubicsBounds, mapCubic, parsePath, cubicsToPath } from './bezier';
import { FingerName, Hand, LengthName, NailGeometry, ShapeName, generateHand } from './shapes';
import { mulberry32 } from './rng';

/**
 * Handora tip-alignment constants (compose.py, 1080 canvas):
 * tip baselines y=514 / 838, max nail height 270, max row width 976, column gap 6.
 */
export const COMPOSE = {
  canvas: 1080,
  tipYTop: 514,
  tipYBottom: 838,
  maxNailHeight: 270,
  maxRowWidth: 976,
  gap: 6,
} as const;

export interface Placed {
  /** index inside the row (0 = first drawn) */
  index: number;
  finger: FingerName;
  /** index into the designs list (tenSet) */
  designIndex?: number;
  /** transformed outline in canvas coordinates */
  path: string;
  /** canvas position of the nail box top-left, and uniform scale applied */
  x: number;
  y: number;
  scale: number;
  width: number;
  height: number;
  /** free-edge tip in canvas coordinates (y == baseline) */
  tip: Pt;
  cuticle: Pt;
  bounds: Bounds;
}

export interface AlignRowOptions {
  /** y of every nail's free-edge tip; one number or one per nail */
  baselineY: number | number[];
  gap?: number;
  scale?: number;
  /** left edge of the first nail box (default 0). Ignored if centerX is set. */
  startX?: number;
  /** centre the row (nail boxes + gaps) on this x */
  centerX?: number;
  designIndices?: number[];
}

/** Scale + translate a nail so its tip lands on baselineY (the core alignment rule). */
export function placeNail(nail: NailGeometry, x: number, baselineY: number, scale: number, index = 0): Placed {
  const y = baselineY - nail.tip.y * scale;
  const cs = parsePath(nail.path).map((c) => mapCubic(c, (p) => ({ x: p.x * scale + x, y: p.y * scale + y })));
  return {
    index,
    finger: nail.finger,
    path: cubicsToPath(cs),
    x,
    y,
    scale,
    width: nail.width * scale,
    height: nail.height * scale,
    tip: { x: x + nail.tip.x * scale, y: baselineY },
    cuticle: { x: x + nail.cuticle.x * scale, y },
    bounds: {
      minX: nail.bounds.minX * scale + x,
      maxX: nail.bounds.maxX * scale + x,
      minY: nail.bounds.minY * scale + y,
      maxY: nail.bounds.maxY * scale + y,
    },
  };
}

/** Align one row: every free-edge tip exactly on baselineY, uniform scale, constant gap. */
export function alignRow(nails: NailGeometry[], opts: AlignRowOptions): Placed[] {
  const s = opts.scale ?? 1;
  const gap = opts.gap ?? 0;
  const total = nails.reduce((a, n) => a + n.width * s, 0) + gap * (nails.length - 1);
  let x = opts.centerX !== undefined ? opts.centerX - total / 2 : opts.startX ?? 0;
  return nails.map((n, i) => {
    const base = Array.isArray(opts.baselineY) ? opts.baselineY[i] : opts.baselineY;
    const p = placeNail(n, x, base, s, i);
    if (opts.designIndices) p.designIndex = opts.designIndices[i];
    x += n.width * s + gap;
    return p;
  });
}

export interface Canvas {
  width: number;
  height: number;
}
const asCanvas = (c: number | Canvas): Canvas => (typeof c === 'number' ? { width: c, height: c } : c);

/** compose.py scale rule: min(maxH / max(h), maxW / sum(w)), scaled from the 1080 reference. */
export function composeScale(nails: NailGeometry[], canvas: Canvas): number {
  const k = canvas.height / COMPOSE.canvas;
  const kw = canvas.width / COMPOSE.canvas;
  const maxH = Math.max(...nails.map((n) => n.height));
  const sumW = nails.reduce((a, n) => a + n.width, 0);
  return Math.min((COMPOSE.maxNailHeight * k) / maxH, (COMPOSE.maxRowWidth * kw) / sumW);
}

export interface HandSetOptions {
  shape: ShapeName;
  length: LengthName;
  hand?: Hand;
  canvas?: number | Canvas;
  /** y of the tips (default 0.62 * canvas height) */
  baselineY?: number;
  /** 'flat' = all tips on one line; 'arc' = gently curved hand (middle finger highest) */
  mode?: 'flat' | 'arc';
  /** arc depth as fraction of canvas height (default 0.04); only for mode 'arc' */
  arc?: number;
  gap?: number;
}

export interface HandSet {
  canvas: Canvas;
  scale: number;
  baselineY: number;
  nails: Placed[];
}

/**
 * Five nails of one hand. Left hand: thumb leftmost (Handora tray order). Right hand: mirrored outlines
 * and mirrored order (thumb rightmost). In 'flat' mode all tips sit exactly on baselineY.
 */
export function handSet(opts: HandSetOptions): HandSet {
  const hand = opts.hand ?? 'Left';
  const canvas = asCanvas(opts.canvas ?? COMPOSE.canvas);
  let nails = generateHand(opts.shape, opts.length, hand);
  if (hand === 'Right') nails = nails.slice().reverse();
  const gap = opts.gap ?? (COMPOSE.gap * canvas.width) / COMPOSE.canvas;
  const scale = composeScale(nails, canvas);
  const baselineY = opts.baselineY ?? canvas.height * 0.62;
  let baselines: number | number[] = baselineY;
  if (opts.mode === 'arc') {
    const depth = (opts.arc ?? 0.04) * canvas.height;
    // finger order along x; middle finger highest, thumb/pinky lowest
    const centre = nails.findIndex((n) => n.finger === 'Middle');
    const span = Math.max(centre, nails.length - 1 - centre);
    baselines = nails.map((_, i) => baselineY + depth * Math.pow((i - centre) / span, 2) - depth * 0.5);
  }
  const placed = alignRow(nails, { baselineY: baselines, gap, scale, centerX: canvas.width / 2 });
  return { canvas, scale, baselineY, nails: placed };
}

export interface TenSetOptions {
  shape: ShapeName;
  length: LengthName;
  hand?: Hand;
  canvas?: number | Canvas;
  /** 5 design ids (default A..E). Top row keeps the order, bottom row is a deterministic shuffle. */
  designs?: string[];
  seed?: number;
}

export interface TenSet {
  canvas: Canvas;
  scale: number;
  topBaselineY: number;
  bottomBaselineY: number;
  designs: string[];
  /** bottomOrder[i] = index (into designs) used by bottom column i */
  bottomOrder: number[];
  top: Placed[];
  bottom: Placed[];
}

function permutations(n: number): number[][] {
  const out: number[][] = [];
  const rec = (cur: number[], rest: number[]) => {
    if (!rest.length) return void out.push(cur);
    rest.forEach((v, i) => rec([...cur, v], [...rest.slice(0, i), ...rest.slice(i + 1)]));
  };
  rec([], Array.from({ length: n }, (_, i) => i));
  return out;
}

/**
 * Deterministic bottom-row order for the "Ersa" rule: same designs as the top row, shuffled, such that
 * no design sits in the same column as in the top row and no two neighbours in the bottom row are identical.
 * Returns bottomOrder with bottom[i] = designs[bottomOrder[i]]. Throws when impossible.
 */
export function shuffleDesigns(designs: string[], seed = 1): number[] {
  const n = designs.length;
  const ok = permutations(n).filter((p) => {
    for (let i = 0; i < n; i++) {
      if (designs[p[i]] === designs[i]) return false;
      if (i > 0 && designs[p[i]] === designs[p[i - 1]]) return false;
    }
    return true;
  });
  if (!ok.length) throw new Error('no valid shuffle for designs: ' + designs.join(','));
  const r = mulberry32(seed)();
  return ok[Math.floor(r * ok.length)];
}

/**
 * Two rows of five (Handora thumbnail set). Top tips on 514/1080, bottom tips on 838/1080 of the canvas
 * height; a single uniform scale; each finger pair has the same size in both rows.
 */
export function tenSet(opts: TenSetOptions): TenSet {
  const hand = opts.hand ?? 'Left';
  const canvas = asCanvas(opts.canvas ?? COMPOSE.canvas);
  const designs = opts.designs ?? ['A', 'B', 'C', 'D', 'E'];
  if (designs.length !== 5) throw new Error('tenSet needs exactly 5 designs');
  const nails = generateHand(opts.shape, opts.length, hand);
  const scale = composeScale(nails, canvas);
  const gap = (COMPOSE.gap * canvas.width) / COMPOSE.canvas;
  const topY = (COMPOSE.tipYTop * canvas.height) / COMPOSE.canvas;
  const botY = (COMPOSE.tipYBottom * canvas.height) / COMPOSE.canvas;
  const order = shuffleDesigns(designs, opts.seed ?? 1);
  const top = alignRow(nails, {
    baselineY: topY,
    gap,
    scale,
    centerX: canvas.width / 2,
    designIndices: [0, 1, 2, 3, 4],
  });
  const bottom = alignRow(nails, {
    baselineY: botY,
    gap,
    scale,
    centerX: canvas.width / 2,
    designIndices: order,
  });
  return { canvas, scale, topBaselineY: topY, bottomBaselineY: botY, designs, bottomOrder: order, top, bottom };
}

function mapPlaced(p: Placed, fn: (pt: Pt) => Pt): Placed {
  const cs = parsePath(p.path).map((c) => mapCubic(c, fn));
  return {
    ...p,
    path: cubicsToPath(cs),
    tip: fn(p.tip),
    cuticle: fn(p.cuticle),
    bounds: cubicsBounds(cs),
    x: fn({ x: p.x, y: p.y }).x,
    y: fn({ x: p.x, y: p.y }).y,
  };
}

/** Union bounding box of placed nails. */
export function unionBounds(nails: Placed[]): Bounds {
  return {
    minX: Math.min(...nails.map((n) => n.bounds.minX)),
    minY: Math.min(...nails.map((n) => n.bounds.minY)),
    maxX: Math.max(...nails.map((n) => n.bounds.maxX)),
    maxY: Math.max(...nails.map((n) => n.bounds.maxY)),
  };
}

/**
 * Uniformly scale + centre a group of placed nails inside a canvas (with margin in px).
 * Uniform affine map, so tip alignment (equal tip y) is preserved. Can scale up or down.
 */
export function fitToCanvas(nails: Placed[], canvas: number | Canvas, margin = 0): Placed[] {
  const c = asCanvas(canvas);
  const b = unionBounds(nails);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const s = Math.min((c.width - 2 * margin) / w, (c.height - 2 * margin) / h);
  const dx = c.width / 2 - ((b.minX + b.maxX) / 2) * s;
  const dy = c.height / 2 - ((b.minY + b.maxY) / 2) * s;
  return nails.map((p) => ({
    ...mapPlaced(p, (pt) => ({ x: pt.x * s + dx, y: pt.y * s + dy })),
    scale: p.scale * s,
    width: p.width * s,
    height: p.height * s,
  }));
}

/**
 * lny_align.py style: take the median tip y of the nails, then shift each nail vertically (x and size
 * unchanged) so its tip lands on that median.
 */
export function medianAlign(nails: Placed[]): { targetY: number; nails: Placed[] } {
  const ys = nails.map((n) => n.tip.y).sort((a, b) => a - b);
  const m = ys.length >> 1;
  const target = ys.length % 2 ? ys[m] : (ys[m - 1] + ys[m]) / 2;
  return {
    targetY: target,
    nails: nails.map((p) => mapPlaced(p, (pt) => ({ x: pt.x, y: pt.y + (target - p.tip.y) }))),
  };
}
