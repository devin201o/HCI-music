import { BASE_REVISION, TICKS_PER_SECOND, type Paint } from './revise';

export const REPLAY_HEADER = 'X-Arc-Revise-Replay';
export const REPLAY_RANGE = { startTick: 226440, endTick: 239520 };
// Metadata used to compute the captured hash. Reuse it so renaming or copying the MP4 doesn't affect the match.
export const REPLAY_VIDEO_IDENTITY = ['Wile E Coyote & The Road Runner E33 - Hairied and Hurried.ia.mp4', 22675147, 1796518527064] as const;
export const REPLAY_VIDEO_KEY = '061ddbd93c232260339a3855a7cb79493a298895fa87a0a9a5dd4c6690283593';
export const REPLAY_HINT = 'On the demo clip’s original take, paint near 3:56–4:10 with a blank prompt and Wry amusement (V +0.55, A +0.35, T 0.20).';

export function snapReplayPaint(paint: Paint, revision: string, limit: number): Paint | undefined {
  const { v, a, t } = paint.target;
  if (revision !== BASE_REVISION || paint.prompt?.trim() || paint.tensionCurve
    || Math.abs(v - 0.55) > 0.10 || Math.abs(a - 0.35) > 0.10 || Math.abs(t - 0.20) > 0.05
    || Math.abs(paint.startTick - REPLAY_RANGE.startTick) > 4 * TICKS_PER_SECOND
    || Math.abs(paint.endTick - REPLAY_RANGE.endTick) > 4 * TICKS_PER_SECOND
    || REPLAY_RANGE.endTick > limit * TICKS_PER_SECOND) return;
  return { ...paint, ...REPLAY_RANGE };
}
