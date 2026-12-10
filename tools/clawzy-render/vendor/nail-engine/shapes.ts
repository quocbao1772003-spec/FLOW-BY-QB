import { Bounds, Cubic, Pt, cubicsBounds, cubicsToPath, mapCubic, reverseCubic } from './bezier';

/**
 * Parametric nail shape generator.
 *
 * Frame: cuticle at TOP (y = 0), free-edge tip at BOTTOM (y = height), x across.
 * Units: thumb width of an un-narrowed shape = THUMB_WIDTH (100). Layout scales to px.
 *
 * Source refs (see docs/handora-shape-alignment.md, docs/handora-shape-params.json):
 *  - S1 shape-templates spec.json: per-finger width/height ratios, width profiles
 *  - S2 compose.py: tip alignment constants
 */

export const SHAPES = ['Almond', 'AlmondSlim', 'Round', 'Square', 'Stiletto', 'Coffin'] as const;
/** Handora Nails sells exactly 4 lengths (docs/handora-shape-params.json free_edge_length_mm_from_cuticle). */
export const LENGTHS = ['Short', 'Medium', 'Long', 'XL'] as const;
export const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'] as const;
export const HANDS = ['Left', 'Right'] as const;
export type ShapeName = (typeof SHAPES)[number];
export type LengthName = (typeof LENGTHS)[number];
export type FingerName = (typeof FINGERS)[number];
export type Hand = (typeof HANDS)[number];

export const THUMB_WIDTH = 100;

/** params.json mean_over_10_templates.width_ratio_thumb_to_pinky (thumb = 1). */
export const FINGER_WIDTH_RATIO: readonly number[] = [1.0, 0.824, 0.84, 0.808, 0.687];
/** params.json mean_over_10_templates.ar (height / width per finger). */
const FINGER_AR = [1.952, 2.168, 2.157, 2.186, 2.377];
const MEAN_AR = FINGER_AR.reduce((a, b) => a + b, 0) / FINGER_AR.length;
/** Finger AR relative to the cross-finger mean: pinky is longer relative to its width, thumb shorter. */
export const FINGER_AR_REL: readonly number[] = FINGER_AR.map((a) => a / MEAN_AR);

/** Handora shape name that sells each app shape (Handora: square, oval, almond, coffin, stiletto). */
export const HANDORA_SHAPE: Record<ShapeName, 'square' | 'oval' | 'almond' | 'coffin' | 'stiletto'> = {
  Almond: 'almond',
  AlmondSlim: 'almond',
  Round: 'oval',
  Square: 'square',
  Stiletto: 'stiletto',
  Coffin: 'coffin',
};

/** Free-edge length from the cuticle in mm, [min, max] (max null = open "33+"), per Handora shape and length. */
export const LENGTH_MM: Record<string, Record<LengthName, [number, number | null]>> = {
  square: { Short: [14, 17], Medium: [19, 22], Long: [24, 27], XL: [30, null] },
  oval: { Short: [15, 18], Medium: [20, 23], Long: [25, 28], XL: [32, null] },
  almond: { Short: [16, 19], Medium: [21, 24], Long: [26, 29], XL: [33, null] },
  coffin: { Short: [17, 20], Medium: [22, 25], Long: [28, 32], XL: [35, 45] },
  stiletto: { Short: [18, 21], Medium: [23, 27], Long: [30, 35], XL: [40, 45] },
};

/**
 * Lengths offered per shape (Owner, 2026-12-04): Short / Medium / Long everywhere; only Stiletto and Square also
 * come in Extra Long (XL). Geometry of a length a shape does not have falls back to its longest one.
 */
export const SHAPE_LENGTHS: Record<ShapeName, readonly LengthName[]> = {
  Almond: ['Short', 'Medium', 'Long'],
  AlmondSlim: ['Short', 'Medium', 'Long'],
  Round: ['Short', 'Medium', 'Long'],
  Coffin: ['Short', 'Medium', 'Long'],
  Square: ['Short', 'Medium', 'Long', 'XL'],
  Stiletto: ['Short', 'Medium', 'Long', 'XL'],
};
export const lengthsOf = (shape: ShapeName): readonly LengthName[] => SHAPE_LENGTHS[shape];
export function clampLength(shape: ShapeName, length: LengthName): LengthName {
  const list = SHAPE_LENGTHS[shape];
  return list.includes(length) ? length : list[list.length - 1];
}

/** Open-ended ranges ("33+") use min + this many mm as the rendered length. */
export const OPEN_XL_EXTRA_MM = 3;

export interface LengthInfo {
  min: number;
  max: number | null;
  /** rendered length in mm (midpoint; min + OPEN_XL_EXTRA_MM when open) */
  mid: number;
  /** "26–29 mm" / "33+ mm" */
  label: string;
}

export function lengthMm(shape: ShapeName, length: LengthName): LengthInfo {
  const [min, max] = LENGTH_MM[HANDORA_SHAPE[shape]][length];
  return { min, max, mid: max == null ? min + OPEN_XL_EXTRA_MM : (min + max) / 2, label: max == null ? `${min}+ mm` : `${min}–${max} mm` };
}

/**
 * Aspect ratio (height / width, mean finger) per mm of free-edge length. Nail WIDTH is the finger's, so it does not
 * depend on the shape: rendered length is proportional to the Handora mm midpoint. Calibrated on almond:
 * almond Medium (22.5 mm) = 2.11 = ar_median_top20_sellers.almond; almond Long (27.5 mm) then gives 2.58, the
 * almond-long template is 2.56 (params.json templates). Cross-check: oval M 2.02 (template 2.02), square M 1.92 (1.79),
 * coffin M 2.20 (2.34), stiletto M 2.34 (2.43).
 */
export const AR_PER_MM = 2.11 / 22.5;

/**
 * Corrections of the mm-proportional AR to the real Handora product photos (docs/shape/app-vs-real.json, L1, middle
 * finger): the catalogue mm says how long the free edge is, but the photographed sets are shorter than
 * mm * AR_PER_MM for these cells (stiletto XL thumbnails 2.98 vs 3.97, almond long 2.29 vs 2.57, stiletto long 2.77 vs
 * 3.03). Width is untouched, only the height changes. Coffin Short follows the Owner's real set (07/12,
 * docs/research/shape-ref-0712, middle ~1.85), not the old on-hand thumbnail 1.39.
 */
export const LENGTH_AR_FIX: Partial<Record<ShapeName, Partial<Record<LengthName, number>>>> = {
  Almond: { Long: 2.29 / 2.57 },
  // Owner's real Short Coffin set (07/12): traced nails run longer than mm * AR_PER_MM (thumb ~1.6, middle ~1.85; 1.04 splits the per-finger gap)
  Coffin: { Short: 1.04 },
  Stiletto: { Long: 2.77 / 3.03, XL: 2.98 / 3.97 },
};

/** Mean aspect ratio (height / width) of a shape at a length. */
export function lengthAr(shape: ShapeName, length: LengthName): number {
  return AR_PER_MM * lengthMm(shape, length).mid * (LENGTH_AR_FIX[shape]?.[length] ?? 1);
}

interface ShapeSpec {
  /** Mean height/width at Medium (params.json width profiles: almond-medium 2.24, ...). */
  ar: number;
  /** Extra narrowing applied to every finger width. */
  widthScale: number;
  /** [t, w]: t = fraction of length from cuticle, w = width / max width (measured profile, thinned). */
  knots: [number, number][];
  /** round: pointed/rounded cap ends at (centre, H). flat: free edge of full width flatW (fraction of max width). */
  tip: { kind: 'round' } | { kind: 'flat'; flatW: number };
  /** Round tips: free-edge cap exponent (0.5 = elliptic, larger = pointier). */
  tipExp?: number;
  /** Force every side to stay convex (curvature never changes sign from cuticle to tip): almond shapes. */
  convexSides?: boolean;
  /** Length the `knots` were measured at (default Medium). */
  at?: LengthName;
  /**
   * Second measured Handora profile of the same shape at another length. The outline of every length is rebuilt
   * from the two (interpolated / gently extrapolated along the catalogue length), never stretched: a longer nail
   * starts tapering earlier and ends finer, a shorter one stays full and round.
   */
  alt?: { at: LengthName; knots: [number, number][] };
  /** Cuticle cap as a fraction of THIS nail's length (set per length so the arch keeps its real size). */
  cuticleCap?: number;
  /** Flat tips: height of the soft free-edge corner as a fraction of the nail width (default FLAT_CORNER_W). */
  cornerW?: number;
  /**
   * A length measured on its own real Handora set: replaces the interpolated profile of that length outright
   * (the other lengths are untouched).
   */
  lengths?: Partial<Record<LengthName, { knots: [number, number][]; flatW: number; cuticleCap?: number; cornerW?: number }>>;
}

export const SHAPE_SPECS: Record<ShapeName, ShapeSpec> = {
  // almond-medium profile, AR ~2.24
  Almond: {
    ar: 2.24,
    widthScale: 1,
    knots: [[0.05, 0.67], [0.15, 0.91], [0.3, 1], [0.5, 0.96], [0.7, 0.81], [0.85, 0.58], [0.95, 0.36]],
    tipExp: 0.56,
    convexSides: true,
    tip: { kind: 'round' },
    // almond-long template
    alt: { at: 'Long', knots: [[0.05, 0.72], [0.15, 0.94], [0.3, 0.99], [0.5, 0.91], [0.7, 0.72], [0.85, 0.49], [0.95, 0.28]] },
  },
  // almond-long profile (AR ~2.56, w(.9) = .40) and 10% narrower
  AlmondSlim: {
    ar: 2.56,
    widthScale: 0.9,
    knots: [[0.05, 0.72], [0.15, 0.93], [0.3, 0.99], [0.5, 0.91], [0.7, 0.72], [0.85, 0.49], [0.95, 0.28]],
    tipExp: 0.62,
    convexSides: true,
    tip: { kind: 'round' },
    at: 'Long',
    alt: { at: 'Medium', knots: [[0.05, 0.67], [0.15, 0.91], [0.3, 1], [0.5, 0.96], [0.7, 0.81], [0.85, 0.58], [0.95, 0.36]] },
  },
  // "Round" = Handora Oval (oval-medium, AR ~2.02): near-semicircular cap
  Round: {
    ar: 2.02,
    widthScale: 1,
    knots: [[0.05, 0.6], [0.15, 0.86], [0.3, 0.98], [0.5, 0.99], [0.7, 0.89], [0.85, 0.69], [0.95, 0.46]],
    // an oval never waists: without this the Long length (extrapolated past the two templates) pinched in at
    // t ~0.83 and bulged again at the cap (bottle-shaped tip)
    convexSides: true,
    tip: { kind: 'round' },
    // oval-short template
    alt: { at: 'Short', knots: [[0.05, 0.565], [0.15, 0.81], [0.3, 0.96], [0.5, 1], [0.7, 0.966], [0.85, 0.852], [0.95, 0.646]] },
  },
  // square-medium (AR ~1.79): flat tip ~.71-.73 W, corner radius ~.1-.15 W
  Square: {
    ar: 1.79,
    widthScale: 1,
    knots: [[0.05, 0.68], [0.15, 0.9], [0.3, 0.98], [0.5, 0.98], [0.7, 0.93], [0.85, 0.85], [0.95, 0.73]],
    tip: { kind: 'flat', flatW: 0.6 },
    // square-short template
    alt: { at: 'Short', knots: [[0.05, 0.65], [0.15, 0.85], [0.3, 0.968], [0.5, 0.998], [0.7, 0.948], [0.85, 0.857], [0.95, 0.713]] },
  },
  // stiletto-medium (AR ~2.43): straighter taper, tip radius ~.1 W
  Stiletto: {
    ar: 2.43,
    widthScale: 1,
    knots: [[0.05, 0.7], [0.15, 0.93], [0.3, 0.995], [0.5, 0.99], [0.7, 0.79], [0.85, 0.55], [0.95, 0.33]],
    tip: { kind: 'round' },
    tipExp: 0.72,
    // stiletto-long template
    alt: { at: 'Long', knots: [[0.05, 0.7], [0.15, 0.93], [0.3, 1], [0.5, 0.925], [0.7, 0.734], [0.85, 0.498], [0.95, 0.294]] },
  },
  // coffin-medium (AR ~2.34): sides ~straight to w .57 at t .95, flat edge .57-.67 W
  Coffin: {
    ar: 2.34,
    widthScale: 1,
    knots: [[0.05, 0.69], [0.15, 0.91], [0.3, 1], [0.5, 0.93], [0.7, 0.8], [0.85, 0.66], [0.95, 0.57]],
    tip: { kind: 'flat', flatW: 0.5 },
    // coffin-long template (keeps a wider free edge)
    alt: { at: 'Long', knots: [[0.05, 0.73], [0.15, 0.926], [0.3, 1], [0.5, 0.971], [0.7, 0.861], [0.85, 0.751], [0.95, 0.67]] },
    lengths: {
      // Owner's real Handora Short Coffin set (docs/research/shape-ref-0712/short-coffin-thuc-te.png, 10 nails
      // traced): near-parallel sides narrowing only in the last third (w .87 at t .85, .78 at t .9), a wide flat
      // free edge with soft round corners (~.14 W), full round cuticle arch. Extrapolating Medium -> Long below
      // Medium had pinched it into a narrow mini-coffin (w .51 at t .95, flat edge .5 W).
      Short: {
        knots: [[0.05, 0.66], [0.15, 0.9], [0.3, 0.985], [0.5, 1], [0.7, 0.965], [0.85, 0.88], [0.95, 0.78]],
        flatW: 0.74,
        cuticleCap: 0.26,
        cornerW: 0.14,
      },
    },
  },
};

export interface NailGeometry {
  shape: ShapeName;
  length: LengthName;
  finger: FingerName;
  hand: Hand;
  /** closed SVG path, absolute M/C/Z, cuticle at top, tip at bottom, local origin top-left of the nail box */
  path: string;
  width: number;
  height: number;
  /** free-edge tip: bottom-centre point of the outline (lowest point; for flat tips the middle of the edge) */
  tip: Pt;
  cuticle: Pt;
  bounds: Bounds;
}

const norm = (v: Pt): Pt => {
  const l = Math.hypot(v.x, v.y) || 1;
  return { x: v.x / l, y: v.y / l };
};

/** Monotone cubic (Fritsch-Carlson / PCHIP) interpolant through (xs, ys). */
function pchip(xs: number[], ys: number[]): (x: number) => number {
  const n = xs.length;
  const h = xs.slice(1).map((x, i) => x - xs[i]);
  const d = h.map((hi, i) => (ys[i + 1] - ys[i]) / hi);
  const m = new Array(n).fill(0);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) m[i] = 0;
    else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }
  return (x: number) => {
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const t = Math.min(1, Math.max(0, (x - xs[i]) / h[i]));
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1];
  };
}

/**
 * Convex-side correction for a half-width profile w(t) on [0, 1]. Between the cuticle arch and the free-edge cap the
 * profile is projected onto concave functions (iterative neighbour averaging of positive second differences, ends
 * pinned), smoothed (a Gaussian keeps concavity) and returned as a smooth multiplicative correction c(t) = 1 outside
 * [T0, T1]. A concave w(t) means the outline curvature never changes sign on a side, i.e. no lumps.
 */
/** Minimum second difference (grid 1/200) kept on every side: a faint bend instead of an exactly straight run. */
const MIN_BEND = 8e-5;

function convexCorrection(w: (t: number) => number, t0: number, t1: number): (t: number) => number {
  const M = 200;
  const i0 = Math.ceil(t0 * M);
  const i1 = Math.floor(t1 * M);
  const ws: number[] = [];
  for (let i = 0; i <= M; i++) ws.push(w(i / M));
  const orig = ws.slice();
  const project = () => {
    for (let it = 0; it < 6000; it++) {
      let worst = 0;
      for (let i = i0 + 1; i < i1; i++) {
        const d2 = ws[i - 1] - 2 * ws[i] + ws[i + 1] + MIN_BEND;
        if (d2 > 1e-10) {
          ws[i] += d2 / 2;
          worst = Math.max(worst, d2);
        }
      }
      if (worst < 1e-9) break;
    }
  };
  project();
  // Smooth the projected profile with a diffusion whose strength ramps to 0 at both window ends (so the ends stay
  // pinned to the analytic profile), removing the curvature steps the PCHIP knots leave; then project once more.
  const ramp = 12;
  const smooth01 = (x: number) => {
    const u = Math.min(1, Math.max(0, x));
    return u * u * (3 - 2 * u);
  };
  const strength: number[] = ws.map((_, i) => (i <= i0 || i >= i1 ? 0 : smooth01((i - i0) / ramp) * smooth01((i1 - i) / ramp)));
  for (let pass = 0; pass < 60; pass++) {
    const prev = ws.slice();
    for (let i = 1; i < M; i++) ws[i] = prev[i] + strength[i] * (0.25 * prev[i - 1] - 0.5 * prev[i] + 0.25 * prev[i + 1]);
  }
  project();
  const c: number[] = ws.map((v, i) => (orig[i] > 1e-9 ? v / orig[i] : 1));
  return (t: number) => {
    const x = Math.min(M, Math.max(0, t * M));
    const k = Math.min(M - 1, Math.floor(x));
    const f = x - k;
    // uniform Catmull-Rom between grid points: C1, no stair-steps in the second derivative
    const p0 = c[Math.max(0, k - 1)];
    const p1 = c[k];
    const p2 = c[k + 1];
    const p3 = c[Math.min(M, k + 2)];
    return p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
  };
}

/** How far past the two measured profiles a length may be extrapolated (in units of their distance). */
const PROFILE_EXTRAPOLATE: [number, number] = [-0.6, 1.6];

/**
 * Shape spec of one length: knots blended between the two measured Handora profiles, and the cuticle arch kept at
 * its Medium size in absolute terms (a long nail does not grow a taller arch, a short one does not lose it).
 */
export function specAt(shape: ShapeName, length: LengthName): ShapeSpec {
  const spec = SHAPE_SPECS[shape];
  const mm = (l: LengthName) => lengthMm(shape, l).mid;
  const now = mm(length);
  const cuticleCap = Math.min(0.34, Math.max(0.15, (CUTICLE_CAP * mm('Medium')) / now));
  const own = spec.lengths?.[length];
  if (own) {
    return { ...spec, knots: own.knots, tip: { kind: 'flat', flatW: own.flatW }, cuticleCap: own.cuticleCap ?? cuticleCap, cornerW: own.cornerW ?? spec.cornerW };
  }
  if (!spec.alt) return { ...spec, cuticleCap };
  const a = mm(spec.at ?? 'Medium');
  const b = mm(spec.alt.at);
  const f = Math.min(PROFILE_EXTRAPOLATE[1], Math.max(PROFILE_EXTRAPOLATE[0], (now - a) / (b - a)));
  const knots = spec.knots.map(([t, w], i): [number, number] => [t, Math.min(1, Math.max(0.12, w + (spec.alt!.knots[i][1] - w) * f))]);
  return { ...spec, knots, cuticleCap };
}

/** Cuticle cap length (fraction of H), shaped as a quarter ellipse. */
const CUTICLE_CAP = 0.24;
/** Flat tips: default height of the soft free-edge corner, as a fraction of the nail width. */
const FLAT_CORNER_W = 0.035 * 2.2;
/** Round tips: the free-edge cap starts at this fraction of H. */
const TIP_CAP = 0.5;

/**
 * Smooth right-half outline (top centre -> bottom centre), x measured from the centre line.
 *
 * w(t) = e(t) * g(t): e is an analytic envelope (quarter ellipse over the cuticle cap; for round tips
 * also an elliptic / super-elliptic cap toward the free edge), g is a smooth monotone PCHIP through the
 * measured profile knots between the caps. The envelope gives a true round arch with horizontal end
 * tangents and absorbs the steep cuticle knots, so the old "shoulder knee" at t~0.1-0.15 is gone. The
 * curve is densely sampled and fitted with Catmull-Rom cubics (continuous tangent, no lumps).
 */
function halfOutline(spec: ShapeSpec, W: number, H: number): Cubic[] {
  const round = spec.tip.kind === 'round';
  const p = spec.tipExp ?? 0.5;
  const CAP = spec.cuticleCap ?? CUTICLE_CAP;
  const env = (t: number) => {
    const s = Math.min(1, Math.max(0, t) / CAP);
    let e = Math.sqrt(Math.max(0, 1 - (1 - s) * (1 - s)));
    if (round && t > TIP_CAP) {
      const u = Math.min(1, (t - TIP_CAP) / (1 - TIP_CAP));
      e *= Math.pow(Math.max(0, 1 - u * u * u), p); // u^3: C2 joint at the cap start (no visible elbow)
    }
    return e;
  };
  // knots inside the cuticle cap are absorbed by the ellipse; the very last round-tip knot sits on the
  // cap's steep end, so it is dropped too (it would force a wiggle in g)
  const ks = spec.knots.filter(([t]) => t >= CAP && (!round || t <= 0.9));
  const ts = ks.map((k) => k[0]);
  const gs = ks.map(([t, w]) => w / env(t));
  // a nail only narrows after its widest point: keep g non-increasing (removes side waists/bulges)
  for (let i = 1; i < gs.length; i++) gs[i] = Math.min(gs[i], gs[i - 1]);
  if (!round) {
    ts.push(1);
    gs.push((spec.tip as { flatW: number }).flatW);
  } else {
    ts.push(1);
    gs.push(gs[gs.length - 1]);
  }
  // g flat over the cuticle cap (zero slope at the joint -> C1)
  const g = pchip([0, ...ts], [gs[0], ...gs]);
  // Width profile used for sampling. For convexSides shapes it is the analytic profile projected onto the
  // concave functions of t (w'' <= 0 beyond the cuticle arch), which removes the side lumps that the piecewise
  // PCHIP knots leave in the curvature; everywhere the profile is already concave it is left untouched.
  const wBase = (t: number) => env(t) * g(t);
  const corr = spec.convexSides ? convexCorrection(wBase, CAP * 0.7, 0.93) : null;
  const wAt = corr ? (t: number) => wBase(t) * corr(t) : wBase;
  const N = 36;
  // flat tips stop short of the free edge; a soft corner cubic joins the flat edge
  const tEnd = round ? 1 : 1 - (spec.cornerW ?? FLAT_CORNER_W) * (W / H);
  const P: Pt[] = [];
  for (let i = 0; i <= N; i++) {
    // cosine spacing: denser near the cuticle arch and the tip cap
    const t = ((1 - Math.cos((Math.PI * i) / N)) / 2) * tEnd;
    P.push({ x: (W / 2) * wAt(t), y: t * H });
  }
  P[0] = { x: 0, y: 0 };
  if (round) P[N] = { x: 0, y: H };
  if (spec.convexSides) {
    // Exact Hermite -> Bezier conversion in the cosine parameter (finite end derivatives): the cubics reproduce
    // the analytic outline and add no curvature wiggles of their own. The vanishing derivative at the free-edge
    // tip is closed with a horizontal end tangent.
    const th = (i: number) => (Math.PI * i) / N;
    const pt = (a: number): Pt => {
      const t = ((1 - Math.cos(a)) / 2) * tEnd;
      return { x: (W / 2) * wAt(t), y: t * H };
    };
    const d = (a: number): Pt => {
      const e = 1e-4;
      const lo = Math.max(0, a - e);
      const hi = Math.min(Math.PI, a + e);
      const p0 = pt(lo);
      const p1 = pt(hi);
      return { x: (p1.x - p0.x) / (hi - lo), y: (p1.y - p0.y) / (hi - lo) };
    };
    const hs: Cubic[] = [];
    const dTh = Math.PI / N;
    for (let i = 0; i < N; i++) {
      const a = i === 0 ? { x: 0, y: 0 } : pt(th(i));
      const b = i === N - 1 ? { x: 0, y: H } : pt(th(i + 1));
      const da = d(th(i));
      const c1 = { x: a.x + (da.x * dTh) / 3, y: a.y + (da.y * dTh) / 3 };
      if (i === N - 1) {
        hs.push([a, c1, { x: c1.x * 0.5, y: H }, b]);
        continue;
      }
      const db = d(th(i + 1));
      hs.push([a, c1, { x: b.x - (db.x * dTh) / 3, y: b.y - (db.y * dTh) / 3 }, b]);
    }
    return hs;
  }
  const n = P.length;
  const tan: Pt[] = P.map((_, i) => {
    if (i === 0) return { x: 1, y: 0 };
    if (i === n - 1) return round ? { x: -1, y: 0 } : norm({ x: P[i].x - P[i - 1].x, y: P[i].y - P[i - 1].y });
    return norm({ x: P[i + 1].x - P[i - 1].x, y: P[i + 1].y - P[i - 1].y });
  });
  const cs: Cubic[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = P[i];
    const b = P[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const k = 0.36;
    cs.push([
      a,
      { x: a.x + tan[i].x * len * k, y: a.y + tan[i].y * len * k },
      { x: b.x - tan[i + 1].x * len * k, y: b.y - tan[i + 1].y * len * k },
      b,
    ]);
  }
  if (!round) {
    // soft corner (side tangent -> horizontal), then the flat free edge to the centre
    const a = P[n - 1];
    const ta = tan[n - 1];
    const r = H - a.y;
    const c = { x: Math.max(a.x - r * 1.1, a.x * 0.6), y: H };
    cs.push([a, { x: a.x + ta.x * r * 0.55, y: a.y + ta.y * r * 0.55 }, { x: c.x + r * 0.5, y: H }, c]);
    const b = { x: 0, y: H };
    cs.push([c, { x: c.x * (2 / 3), y: H }, { x: c.x / 3, y: H }, b]);
  }
  return cs;
}

export interface GenerateOptions {
  /** width of the thumb for Almond-type shapes (default 100) */
  thumbWidth?: number;
}

export function generateNail(
  shape: ShapeName,
  length: LengthName,
  finger: FingerName,
  hand: Hand = 'Left',
  opts: GenerateOptions = {},
): NailGeometry {
  // a length the shape is not sold in renders as its longest one (old documents, shape switches)
  const real = clampLength(shape, length);
  const spec = specAt(shape, real);
  const fi = FINGERS.indexOf(finger);
  const W0 = (opts.thumbWidth ?? THUMB_WIDTH) * FINGER_WIDTH_RATIO[fi];
  const W = W0 * spec.widthScale;
  // length follows the Handora mm midpoint; slimming narrows the nail but never shortens it
  const H = W0 * lengthAr(shape, real) * FINGER_AR_REL[fi];

  let right = halfOutline(spec, W, H);
  // Normalise so the sampled widest point is exactly W (cardinal knots can overshoot slightly).
  const rb = cubicsBounds(right);
  const sx = W / 2 / rb.maxX;
  right = right.map((c) => mapCubic(c, (p) => ({ x: p.x * sx, y: p.y })));

  const toBox = (c: Cubic): Cubic => mapCubic(c, (p) => ({ x: p.x + W / 2, y: p.y }));
  const R = right.map(toBox);
  const L = right
    .slice()
    .reverse()
    .map((c) => reverseCubic(mapCubic(toBox(c), (p) => ({ x: W - p.x, y: p.y }))));
  let chain = [...R, ...L];
  // Right hand = exact mirror (x -> W - x) of the left-hand outline; starts down the left side.
  if (hand === 'Right') chain = chain.map((c) => mapCubic(c, (p) => ({ x: W - p.x, y: p.y })));
  const path = cubicsToPath(chain);
  return {
    shape,
    length,
    finger,
    hand,
    path,
    width: W,
    height: H,
    tip: { x: W / 2, y: H },
    cuticle: { x: W / 2, y: 0 },
    bounds: cubicsBounds(chain),
  };
}

/** The 5 nails of one hand, thumb..pinky. */
export function generateHand(shape: ShapeName, length: LengthName, hand: Hand = 'Left', opts: GenerateOptions = {}): NailGeometry[] {
  return FINGERS.map((f) => generateNail(shape, length, f, hand, opts));
}
