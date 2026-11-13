import type { CurvePoint } from './types';

export interface XY {
  x: number;
  y: number;
}

const EMPTY_VALUE = 0.5;

/** Piecewise-linear value of the curve at time t. Flat before the first and after the last point. */
export function valueAt(curve: readonly CurvePoint[], t: number): number {
  const n = curve.length;
  if (n === 0) return EMPTY_VALUE;
  if (t <= curve[0].t) return curve[0].v;
  if (t >= curve[n - 1].t) return curve[n - 1].v;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (curve[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = curve[lo];
  const b = curve[hi];
  const span = b.t - a.t;
  if (span <= 0) return b.v;
  return a.v + ((b.v - a.v) * (t - a.t)) / span;
}

/** Exact mean of the piecewise-linear curve over [a, b]. */
export function meanOver(curve: readonly CurvePoint[], a: number, b: number): number {
  if (b <= a) return valueAt(curve, a);
  const ts: number[] = [a];
  for (const p of curve) if (p.t > a && p.t < b) ts.push(p.t);
  ts.push(b);
  let area = 0;
  for (let i = 1; i < ts.length; i++) {
    area += ((valueAt(curve, ts[i - 1]) + valueAt(curve, ts[i])) / 2) * (ts[i] - ts[i - 1]);
  }
  return area / (b - a);
}

function perpDistance(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / Math.sqrt(len2);
}

/** Ramer-Douglas-Peucker polyline simplification. Keeps both endpoints. */
export function simplify<T extends XY>(points: readonly T[], epsilon: number): T[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = -1;
    let maxI = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpDistance(points[i], points[s], points[e]);
      if (d > maxD) {
        maxD = d;
        maxI = i;
      }
    }
    if (maxI >= 0 && maxD > epsilon) {
      keep[maxI] = 1;
      stack.push([s, maxI], [maxI, e]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}

/**
 * Simplify so the result has between min and max points where possible, by
 * searching for a suitable epsilon. Input x and y should be on comparable
 * scales (e.g. both normalised to 0..1). Falls back to even resampling when
 * the shape is too simple to yield `min` points.
 */
export function simplifyToCount<T extends XY>(points: readonly T[], min: number, max: number): T[] {
  if (points.length <= max) {
    return points.slice();
  }
  let lo = 0;
  let hi = 1;
  let best: T[] | null = null;
  for (let i = 0; i < 40; i++) {
    const eps = (lo + hi) / 2;
    const out = simplify(points, eps);
    if (out.length > max) lo = eps;
    else if (out.length < min) hi = eps;
    else {
      best = out;
      break;
    }
  }
  if (best) return best;
  // Could not land in range (the count jumped over it): take the tightest
  // result that does not exceed max, then top up with evenly spaced samples.
  const coarse = simplify(points, hi);
  if (coarse.length >= min) return coarse;
  const picked = new Set<T>(coarse);
  for (let k = 0; k < min; k++) {
    picked.add(points[Math.round((k * (points.length - 1)) / (min - 1))]);
  }
  return points.filter((p) => picked.has(p)).slice(0, Math.max(max, coarse.length));
}

export function sortCurve(curve: CurvePoint[]): CurvePoint[] {
  return curve.slice().sort((a, b) => a.t - b.t);
}
