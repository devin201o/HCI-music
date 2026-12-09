import { BASE_REVISION, TICKS_PER_SECOND, type Paint } from './revise';
import { tensionAtTick, type TensionPoint } from './tensionCurve';

export const REPLAY_HEADER = 'X-Arc-Revise-Replay';
export const REPLAY_RANGE = { startTick: 226440, endTick: 239520 };
// Metadata used to compute the captured hash. Reuse it so renaming or copying the MP4 doesn't affect the match.
export const REPLAY_VIDEO_IDENTITY = ['Wile E Coyote & The Road Runner E33 - Hairied and Hurried.ia.mp4', 22675147, 1796518527064] as const;
export const REPLAY_VIDEO_KEY = '061ddbd93c232260339a3855a7cb79493a298895fa87a0a9a5dd4c6690283593';
export const REPLAY_HINT = 'On the demo clip’s original take, paint near 3:56–4:10 with a blank prompt and Wry amusement (V +0.55, A +0.35, T 0.20).';
export const REPLAY_TENSION_HINT = 'On the original take, leave Prompt blank and start near 2:09. Trace the guide’s rise, dip, and second rise through 2:34.';
export const REPLAY_TENSION_RANGE = { startTick: 123960, endTick: 147600 };
export const REPLAY_TENSION_CURVE: readonly TensionPoint[] = [
  { tick: 123960, t: 0.27 }, { tick: 129360, t: 0.82 }, { tick: 132240, t: 0.9 }, { tick: 132360, t: 0.89 },
  { tick: 132480, t: 0.41 }, { tick: 132600, t: 0.38 }, { tick: 135480, t: 0.14 }, { tick: 137400, t: 0.13 },
  { tick: 139320, t: 0.27 }, { tick: 140400, t: 0.4 }, { tick: 142200, t: 0.76 }, { tick: 142320, t: 0.82 },
  { tick: 143040, t: 0.9 }, { tick: 146400, t: 0.87 }, { tick: 147120, t: 0.99 }, { tick: 147600, t: 1 },
];
export const REPLAY_TENSION_TOLERANCE = 2.5 * TICKS_PER_SECOND;

export function snapReplayPaint(paint: Paint, revision: string, limit: number): Paint | undefined {
  const { v, a, t } = paint.target;
  if (revision !== BASE_REVISION || paint.prompt?.trim() || paint.tensionCurve
    || Math.abs(v - 0.55) > 0.10 || Math.abs(a - 0.35) > 0.10 || Math.abs(t - 0.20) > 0.05
    || Math.abs(paint.startTick - REPLAY_RANGE.startTick) > 4 * TICKS_PER_SECOND
    || Math.abs(paint.endTick - REPLAY_RANGE.endTick) > 4 * TICKS_PER_SECOND
    || REPLAY_RANGE.endTick > limit * TICKS_PER_SECOND) return;
  return { ...paint, ...REPLAY_RANGE };
}

export function snapReplayTension(paint: Paint, revision: string, limit: number): Paint | undefined {
  const points = paint.tensionCurve;
  const { startTick, endTick } = REPLAY_TENSION_RANGE;
  if (!points?.length || revision !== BASE_REVISION || paint.prompt?.trim() || endTick > limit * TICKS_PER_SECOND
    || Math.abs(paint.startTick - startTick) > REPLAY_TENSION_TOLERANCE
    || Math.abs(paint.endTick - endTick) > REPLAY_TENSION_TOLERANCE) return;

  // Recognize the broad rise–dip–rise gesture, not the timing or height of each knot.
  const levels = (from: number, to: number) => {
    const first = from * TICKS_PER_SECOND, last = to * TICKS_PER_SECOND;
    return [tensionAtTick(points, first), ...points.filter(p => p.tick > first && p.tick < last).map(p => p.t), tensionAtTick(points, last)];
  };
  const rise = Math.max(...levels(132, 139));
  const dip = Math.min(...levels(140, 146));
  const returnRise = Math.max(...levels(147, 154));
  if (rise - points[0].t < 0.2 || rise - dip < 0.25 || returnRise - dip < 0.3) return;
  const tensionCurve = REPLAY_TENSION_CURVE.map(point => ({ ...point }));
  return { ...paint, ...REPLAY_TENSION_RANGE, target: { ...paint.target, t: tensionCurve[0].t }, tensionCurve };
}
