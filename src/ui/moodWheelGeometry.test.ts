import { describe, expect, it } from 'vitest';
import { fromWheel, toWheel } from './moodWheelGeometry';

describe('mood wheel projection', () => {
  it('preserves the full mood square, including corners, in one disk', () => {
    for (const v of [-1, -0.75, -0.3, 0, 0.5, 1]) {
      for (const a of [-1, -0.6, 0, 0.7, 1]) {
        const { x, y } = toWheel(v, a);
        expect(Math.hypot(x, y)).toBeCloseTo(Math.max(Math.abs(v), Math.abs(a)));
        expect(fromWheel(x, y).v).toBeCloseTo(v);
        expect(fromWheel(x, y).a).toBeCloseTo(a);
      }
    }
  });

  it('places positive valence on the right and high arousal above center', () => {
    expect(toWheel(1, 0).x).toBe(1);
    expect(toWheel(0, 1).y).toBe(-1);
  });

  it('clamps an outside drag to the rim without changing direction', () => {
    expect(fromWheel(-2, 1)).toEqual({ v: -1, a: -0.5 });
  });
});
