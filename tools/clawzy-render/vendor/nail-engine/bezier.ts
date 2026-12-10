export interface Pt {
  x: number;
  y: number;
}
export type Cubic = [Pt, Pt, Pt, Pt];
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const f = (n: number): string => {
  const s = (Math.round(n * 1000) / 1000).toString();
  return s === '-0' ? '0' : s;
};

/** Serialise a chain of cubics as an SVG path (M C ... Z). */
export function cubicsToPath(cs: Cubic[], close = true): string {
  if (cs.length === 0) return '';
  let d = `M${f(cs[0][0].x)} ${f(cs[0][0].y)}`;
  for (const c of cs) {
    d += `C${f(c[1].x)} ${f(c[1].y)} ${f(c[2].x)} ${f(c[2].y)} ${f(c[3].x)} ${f(c[3].y)}`;
  }
  return close ? d + 'Z' : d;
}

const lineToCubic = (a: Pt, b: Pt): Cubic => [
  a,
  { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 },
  { x: a.x + (2 * (b.x - a.x)) / 3, y: a.y + (2 * (b.y - a.y)) / 3 },
  b,
];

/** Parse the absolute M/L/C/Z subset emitted by this package (single subpath). */
export function parsePath(d: string): Cubic[] {
  const re = /([MLCZ])|(-?\d*\.?\d+(?:e-?\d+)?)/g;
  const toks: (string | number)[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(d)) !== null) toks.push(m[1] ? m[1] : parseFloat(m[2]));
  const out: Cubic[] = [];
  let i = 0;
  let cur: Pt = { x: 0, y: 0 };
  let start: Pt = cur;
  const num = (): number => {
    const v = toks[i++];
    if (typeof v !== 'number') throw new Error('bad path: ' + d);
    return v;
  };
  while (i < toks.length) {
    const cmd = toks[i++];
    if (cmd === 'M') {
      cur = { x: num(), y: num() };
      start = cur;
    } else if (cmd === 'L') {
      while (typeof toks[i] === 'number') {
        const p = { x: num(), y: num() };
        out.push(lineToCubic(cur, p));
        cur = p;
      }
    } else if (cmd === 'C') {
      while (typeof toks[i] === 'number') {
        const c1 = { x: num(), y: num() };
        const c2 = { x: num(), y: num() };
        const p = { x: num(), y: num() };
        out.push([cur, c1, c2, p]);
        cur = p;
      }
    } else if (cmd === 'Z') {
      if (Math.hypot(cur.x - start.x, cur.y - start.y) > 1e-6) {
        out.push(lineToCubic(cur, start));
        cur = start;
      }
    } else {
      throw new Error('unsupported path command: ' + String(cmd));
    }
  }
  return out;
}

export function cubicAt(c: Cubic, t: number): Pt {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const cc = 3 * u * t * t;
  const e = t * t * t;
  return {
    x: a * c[0].x + b * c[1].x + cc * c[2].x + e * c[3].x,
    y: a * c[0].y + b * c[1].y + cc * c[2].y + e * c[3].y,
  };
}

export function cubicsBounds(cs: Cubic[], samples = 64): Bounds {
  const b: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const c of cs) {
    for (let k = 0; k <= samples; k++) {
      const p = cubicAt(c, k / samples);
      if (p.x < b.minX) b.minX = p.x;
      if (p.x > b.maxX) b.maxX = p.x;
      if (p.y < b.minY) b.minY = p.y;
      if (p.y > b.maxY) b.maxY = p.y;
    }
  }
  return b;
}

/** Measured bounds of an SVG path string (sampled curves). */
export function pathBounds(d: string): Bounds {
  return cubicsBounds(parsePath(d));
}

export function splitCubic(c: Cubic, t: number): [Cubic, Cubic] {
  const lerp = (a: Pt, b: Pt): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const ab = lerp(c[0], c[1]);
  const bc = lerp(c[1], c[2]);
  const cd = lerp(c[2], c[3]);
  const abc = lerp(ab, bc);
  const bcd = lerp(bc, cd);
  const m = lerp(abc, bcd);
  return [
    [c[0], ab, abc, m],
    [m, bcd, cd, c[3]],
  ];
}

export const reverseCubic = (c: Cubic): Cubic => [c[3], c[2], c[1], c[0]];
export const mapCubic = (c: Cubic, fn: (p: Pt) => Pt): Cubic => [fn(c[0]), fn(c[1]), fn(c[2]), fn(c[3])];

/** Affine transform of a path string: p' = p * scale + (dx, dy). */
export function transformPath(d: string, scale: number, dx: number, dy: number, flipX?: number): string {
  const cs = parsePath(d).map((c) =>
    mapCubic(c, (p) => ({ x: (flipX !== undefined ? flipX - p.x : p.x) * scale + dx, y: p.y * scale + dy })),
  );
  return cubicsToPath(cs);
}

/**
 * Find the point where a y-monotone chain of cubics crosses y.
 * Returns the index of the segment, and the parameter t.
 */
export function findYCrossing(cs: Cubic[], y: number): { index: number; t: number } {
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i];
    const y0 = c[0].y;
    const y1 = c[3].y;
    if (y >= Math.min(y0, y1) - 1e-9 && y <= Math.max(y0, y1) + 1e-9 && y1 !== y0) {
      let lo = 0;
      let hi = 1;
      const up = y1 > y0;
      for (let k = 0; k < 50; k++) {
        const mid = (lo + hi) / 2;
        const v = cubicAt(c, mid).y;
        if (v < y === up) lo = mid;
        else hi = mid;
      }
      return { index: i, t: (lo + hi) / 2 };
    }
  }
  throw new Error('y outside chain: ' + y);
}
