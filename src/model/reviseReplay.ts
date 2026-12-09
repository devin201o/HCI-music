import { BASE_REVISION, TICKS_PER_SECOND, type Paint } from './revise';
import { tensionAtTick, type TensionPoint } from './tensionCurve';

export const REPLAY_HEADER = 'X-Arc-Revise-Replay';
export const REPLAY_RANGE = { startTick: 226440, endTick: 239520 };
// Metadata used to compute the captured hash. Reuse it so renaming or copying the MP4 doesn't affect the match.
export const REPLAY_VIDEO_IDENTITY = ['Wile E Coyote & The Road Runner E33 - Hairied and Hurried.ia.mp4', 22675147, 1796518527064] as const;
export const REPLAY_VIDEO_KEY = '061ddbd93c232260339a3855a7cb79493a298895fa87a0a9a5dd4c6690283593';
export const REPLAY_HINT = 'On the original take, paint Wry amusement near 3:56–4:10 with Prompt blank, or Wicked glee near 2:44–2:51 with its scripted addendum.';
export const REPLAY_ADDENDUM = 'Hit the Coyote’s grin at 2:45 with a wonky, smug little brass fanfare—more sneaky than scary.';
export const REPLAY_ADDENDUM_RANGE = { startTick: 157320, endTick: 163800 };
export const WICKED_GLEE_TARGET = { v: 0.5, a: 0.95, t: 0.65 };
export const REPLAY_ADDENDUM_HINT = 'On the original take, paint Wicked glee (V +0.50, A +0.95, T 0.65) near 2:44–2:51 with the exact scripted addendum.';
export const replayRecipe = (paint: Paint) => paint.tensionCurve ? 'tension' : paint.prompt?.trim() ? 'addendum' : 'mood';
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
  const prompt = paint.prompt?.trim();
  if (revision !== BASE_REVISION || paint.tensionCurve || (prompt && prompt !== REPLAY_ADDENDUM)) return;
  const range = prompt ? REPLAY_ADDENDUM_RANGE : REPLAY_RANGE;
  const target = prompt ? WICKED_GLEE_TARGET : { v: 0.55, a: 0.35, t: 0.20 };
  const tolerance = (prompt ? 2.5 : 4) * TICKS_PER_SECOND;
  if (Math.abs(v - target.v) > 0.10 || Math.abs(a - target.a) > 0.10 || Math.abs(t - target.t) > 0.05
    || Math.abs(paint.startTick - range.startTick) > tolerance
    || Math.abs(paint.endTick - range.endTick) > tolerance
    || range.endTick > limit * TICKS_PER_SECOND) return;
  return { ...paint, ...range };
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
