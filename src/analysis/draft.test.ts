import { describe, expect, it } from 'vitest';
import { buildDraft, detectCutIndices, motionEnergy } from './draft';

/** 30 s sampled at 4 fps: gentle motion, a busy stretch from 10 s to 18 s, hard cuts at 8 s and 20 s. */
function synthetic() {
  const times: number[] = [];
  const diffs: number[] = [];
  for (let i = 0; i < 120; i++) {
    const t = i / 4;
    times.push(t);
    const busy = t >= 10 && t < 18;
    let d = (busy ? 0.05 : 0.008) + 0.002 * Math.sin(i * 1.7);
    if (i === 32 || i === 80) d = 0.4;
    diffs.push(i === 0 ? 0 : d);
  }
  return { times, diffs };
}

describe('auto-draft analysis', () => {
  it('finds hard cuts and nothing else', () => {
    const { times, diffs } = synthetic();
    expect(detectCutIndices(times, diffs)).toEqual([32, 80]);
  });

  it('does not report cuts in steady or uniformly busy footage', () => {
    const times = Array.from({ length: 80 }, (_, i) => i / 4);
    expect(detectCutIndices(times, times.map(() => 0.01))).toEqual([]);
    expect(detectCutIndices(times, times.map((_, i) => 0.12 + 0.01 * Math.sin(i)))).toEqual([]);
  });

  it('merges cut candidates that are too close together', () => {
    const times = Array.from({ length: 80 }, (_, i) => i / 4);
    const diffs = times.map(() => 0.005);
    diffs[40] = 0.3;
    diffs[41] = 0.5;
    expect(detectCutIndices(times, diffs)).toEqual([41]);
  });

  it('turns motion into energy without letting cuts spike it', () => {
    const { times, diffs } = synthetic();
    const e = motionEnergy(times, diffs, [32, 80]);
    expect(Math.min(...e)).toBeGreaterThanOrEqual(0.1 - 1e-9);
    expect(Math.max(...e)).toBeLessThanOrEqual(0.95 + 1e-9);
    expect(e[56]).toBeGreaterThan(0.8); // 14 s, busy
    expect(e[8]).toBeLessThan(0.25); // 2 s, quiet
    expect(e[80]).toBeLessThan(0.3); // the cut at 20 s is not motion
  });

  it('suggests a flat curve when there is no variation', () => {
    const times = Array.from({ length: 40 }, (_, i) => i / 4);
    const e = motionEnergy(times, times.map(() => 0.02), []);
    expect(new Set(e)).toEqual(new Set([0.5]));
  });

  it('builds labelled suggestions: cut markers and 8-12 curve points', () => {
    const { times, diffs } = synthetic();
    const { cuts, suggestions } = buildDraft(times, diffs, 30);
    expect(cuts).toHaveLength(2);
    expect(cuts[0]).toBeCloseTo(7.875);
    const markers = suggestions.filter((s) => s.kind === 'marker');
    const points = suggestions.filter((s) => s.kind === 'point');
    expect(markers.map((m) => m.reason)).toEqual(['cut detected', 'cut detected']);
    expect(points.length).toBeGreaterThanOrEqual(8);
    expect(points.length).toBeLessThanOrEqual(12);
    expect(points[0].t).toBe(0);
    expect(points[points.length - 1].t).toBe(30);
    for (const p of points) expect(p.reason.length).toBeGreaterThan(0);
    for (let i = 1; i < points.length; i++) expect(points[i].t).toBeGreaterThan(points[i - 1].t);
  });
});
