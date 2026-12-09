import { describe, expect, it } from 'vitest';
import { MAX_TENSION_POINTS, parseTensionCurve, tensionAtTick, tensionStroke } from './tensionCurve';

const bounds = { startTick: 120, endTick: 480 };
const peak = [{ tick: 120, t: 0.1 }, { tick: 240, t: 0.9 }, { tick: 480, t: 0.2 }];

describe('drawn tension target', () => {
  it('sorts a backward stroke and keeps its visible bends', () => {
    const reverse = new Map([...peak].reverse().map(({ tick, t }) => [tick, t]));
    expect(tensionStroke(reverse, bounds)).toEqual(peak);
    expect(tensionAtTick(peak, 360)).toBeCloseTo(0.55);
  });

  it('keeps a bounded number of points and retains both ends of the clipped span', () => {
    const samples = new Map(Array.from({ length: 33 }, (_, i) => [i * 120, i % 2]));
    const range = { startTick: 0, endTick: 30 * 120 };
    const curve = tensionStroke(samples, range);
    expect(curve.length).toBe(MAX_TENSION_POINTS);
    expect(parseTensionCurve(curve, range)).toEqual(curve);
    expect(curve.at(-1)).toEqual({ tick: range.endTick, t: 0 });
  });
});
