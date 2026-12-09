import { GRID_TICKS, type Paint } from './revise';

export type TensionPoint = { tick: number; t: number };
type Bounds = Pick<Paint, 'startTick' | 'endTick'>;
export const TENSION_CURVE_HEADER = 'X-Arc-Draw-Tension';
export const ACTUALIZE_TENSION_GOAL = 'actualize_user_tension_drawing';
export const TENSION_REQUEST_PREFIX = ';# @user_request ';
export const MAX_TENSION_POINTS = 16;

export const formatTensionRequest = (tension: readonly TensionPoint[]) =>
  TENSION_REQUEST_PREFIX + JSON.stringify({ kind: ACTUALIZE_TENSION_GOAL, tension });

export const sameTensionCurve = (a?: readonly TensionPoint[], b?: readonly TensionPoint[]) =>
  a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((point, i) => point.tick === b[i].tick && point.t === b[i].t));

export function parseTensionCurve(raw: unknown, { startTick, endTick }: Bounds): TensionPoint[] {
  const error = `Draw a tension curve with 2–${MAX_TENSION_POINTS} ascending grid points from the start to the end of the selection, with tension in [0,1].`;
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_TENSION_POINTS) throw new Error(error);
  let previous = startTick - 1;
  const points = raw.map((value: unknown) => {
    if (typeof value !== 'object' || value === null) throw new Error(error);
    const { tick, t } = value as Partial<TensionPoint>;
    if (typeof tick !== 'number' || !Number.isSafeInteger(tick) || tick % GRID_TICKS || tick <= previous || tick > endTick
      || typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > 1) throw new Error(error);
    previous = tick;
    return { tick, t };
  });
  if (points[0].tick !== startTick || points.at(-1)!.tick !== endTick) throw new Error(error);
  return points;
}

/** Piecewise-linear target or prediction. The end knot represents the limit from the left. */
export function tensionAtTick(points: readonly TensionPoint[], tick: number): number {
  const i = points.findIndex(point => point.tick >= tick);
  if (i === -1) return points.at(-1)!.t;
  const right = points[i];
  if (i === 0 || right.tick === tick) return right.t;
  const left = points[i - 1];
  return left.t + (right.t - left.t) * (tick - left.tick) / (right.tick - left.tick);
}

/** Keep the strongest bends of the snapped stroke. The UI previews exactly the points it will submit. */
export function tensionStroke(samples: ReadonlyMap<number, number>, { startTick, endTick }: Bounds): TensionPoint[] {
  const points = [...samples].map(([tick, t]) => ({ tick, t })).sort((a, b) => a.tick - b.tick);
  const endpoint = (tick: number) => ({ tick, t: Math.round(tensionAtTick(points, tick) * 100) / 100 });
  const interior = points.filter(({ tick }) => startTick < tick && tick < endTick);
  const selected = [endpoint(startTick), endpoint(endTick)];
  // Start with the endpoints. Add the point whose removal causes the largest vertical error.
  while (selected.length < MAX_TENSION_POINTS) {
    let mostDifferent: TensionPoint | undefined, error = 0.005;
    for (const point of interior) {
      const delta = Math.abs(point.t - tensionAtTick(selected, point.tick));
      if (delta > error) { mostDifferent = point; error = delta; }
    }
    if (!mostDifferent) break;
    selected.splice(selected.findIndex(point => point.tick > mostDifferent.tick), 0, mostDifferent);
  }
  return selected;
}
