import { Bounds, Cubic, Pt, cubicsBounds, cubicsToPath, findYCrossing, parsePath, splitCubic } from './bezier';
import { NailGeometry } from './shapes';

export type FrenchStyle = 'classic' | 'deep' | 'slanted' | 'vTip';

export interface FrenchOptions {
  style?: FrenchStyle;
  /**
   * Fraction of the nail length (0 = cuticle, 1 = tip) where the inner edge meets the nail sides.
   * Larger = thinner tip band. Default 0.74. Clamped to [0.3, 0.95].
   */
  t?: number;
}

export interface FrenchTip {
  /** closed path of the tip band only (use as clip/fill region) */
  path: string;
  bounds: Bounds;
  /** y of the inner edge where it meets the left / right side of the nail */
  sideY: { left: number; right: number };
}

const STYLE_DEFAULTS: Record<FrenchStyle, { depth: number; slant: number }> = {
  classic: { depth: 0.05, slant: 0 },
  deep: { depth: 0.13, slant: 0 },
  slanted: { depth: 0.03, slant: 0.1 },
  vTip: { depth: 0.2, slant: 0 },
};

const near = (a: Pt, b: Pt, eps = 0.05) => Math.hypot(a.x - b.x, a.y - b.y) < eps;

/** Split nail outline into [right side (cuticle -> tip centre), left side (tip centre -> cuticle)]. */
function sides(nail: NailGeometry): { down: Cubic[]; up: Cubic[]; downIsLeft: boolean } {
  const cs = parsePath(nail.path);
  const k = cs.findIndex((c) => near(c[3], nail.tip, 0.06));
  if (k < 0) throw new Error('tip not found on outline');
  const first = cs.slice(0, k + 1);
  const second = cs.slice(k + 1);
  return { down: first, up: second, downIsLeft: first[0][3].x < nail.width / 2 };
}

/**
 * Tip-region outline for a French manicure: the part of the nail below an inner curve placed at
 * fraction t of the length. Everything is built from cubic segments (sub-curves of the real outline
 * + the inner edge), so it clips exactly to the nail.
 */
export function frenchTipPath(nail: NailGeometry, opts: FrenchOptions = {}): FrenchTip {
  const style = opts.style ?? 'classic';
  const t = Math.min(0.95, Math.max(0.3, opts.t ?? 0.74));
  const H = nail.height;
  const { depth, slant } = STYLE_DEFAULTS[style];
  // `down` = the side the outline traverses first (right side for Left hand, left side for Right hand),
  // so the slant is automatically mirrored between hands.
  const yA = Math.min(0.97, t + slant) * H;
  const yB = Math.min(0.97, t - slant) * H;
  const { down, up, downIsLeft } = sides(nail);

  // tail of `down` from y=yA to tip centre
  const cd = findYCrossing(down, yA);
  const [, rest] = splitCubic(down[cd.index], cd.t);
  const downTail: Cubic[] = [rest, ...down.slice(cd.index + 1)];
  const startPt = rest[0];

  // `up` runs tip -> cuticle with y decreasing; keep from tip up to y=yB
  const cu = findYCrossing(up, yB);
  const [head] = splitCubic(up[cu.index], cu.t);
  const upHead: Cubic[] = [...up.slice(0, cu.index), head];
  const endPt = head[3];

  const midX = (startPt.x + endPt.x) / 2;
  const sideY = (startPt.y + endPt.y) / 2;
  const dx = startPt.x - endPt.x;
  let inner: Cubic[];
  if (style === 'vTip') {
    const apex = { x: midX, y: sideY - depth * H };
    const ln = (a: Pt, b: Pt): Cubic => [
      a,
      { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 },
      { x: a.x + (2 * (b.x - a.x)) / 3, y: a.y + (2 * (b.y - a.y)) / 3 },
      b,
    ];
    inner = [ln(endPt, apex), ln(apex, startPt)];
  } else {
    const lift = (4 / 3) * depth * H; // control offset giving a centre sag of `depth * H`
    inner = [
      [
        endPt,
        { x: endPt.x + dx * 0.22, y: endPt.y - lift },
        { x: startPt.x - dx * 0.22, y: startPt.y - lift },
        startPt,
      ],
    ];
  }
  const chain = [...downTail, ...upHead, ...inner];
  const left = downIsLeft ? startPt : endPt;
  const right = downIsLeft ? endPt : startPt;
  return {
    path: cubicsToPath(chain),
    bounds: cubicsBounds(chain),
    sideY: { left: left.y, right: right.y },
  };
}
