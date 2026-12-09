import { MAX_PAINT_TICKS, SCORE_END_TICK, TICKS_PER_SECOND, type Paint, type RevisionMoodSpan, type ScoreMood } from './revise';
import { parsePhraseSliceTrajectory } from './trajectory';

export const SCORE_FILE = 'phraseslices_score.txt';
export const ORIGINAL_SCORE_FILE = 'phraseslices_score.original.txt';
export const MOOD_PREFIX = ';# @mood ';
export type MoodAnchor = { tick: number; v: number; a: number; t: number };
type Interval = Pick<Paint, 'startTick' | 'endTick'>;

export const formatMoodLine = ({ startTick, endTick }: Interval, anchors: readonly MoodAnchor[] = []) =>
  MOOD_PREFIX + JSON.stringify({ startTick, endTick, anchors });

export function moodLines(source: string) {
  return source.split(/\r?\n/).flatMap((raw, i) => raw.startsWith(MOOD_PREFIX) ? [{ line: i + 1, raw }] : []);
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const inRange = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;

export function parseMoodLine(raw: string): RevisionMoodSpan {
  if (!raw.startsWith(MOOD_PREFIX)) throw new Error('Expected a ;# @mood record.');
  let value: unknown;
  try { value = JSON.parse(raw.slice(MOOD_PREFIX.length)); }
  catch { throw new Error('Invalid JSON in @mood.'); }
  if (!record(value) || Object.keys(value).length !== 3) throw new Error('@mood needs startTick, endTick, and anchors.');
  const { startTick, endTick, anchors } = value;
  if (!inRange(startTick, 0, SCORE_END_TICK) || !inRange(endTick, 0, SCORE_END_TICK)
    || !Number.isInteger(startTick) || !Number.isInteger(endTick) || startTick >= endTick || endTick - startTick > MAX_PAINT_TICKS) {
    throw new Error('@mood bounds must be increasing integer ticks within the score and paint limit.');
  }
  if (!Array.isArray(anchors) || !anchors.length || anchors.length > 96) throw new Error('@mood needs 1–96 anchors.');
  let previous = startTick - 1;
  const keyframes = anchors.map((anchor: unknown, i: number) => {
    if (!record(anchor) || Object.keys(anchor).length !== 4) throw new Error(`@mood anchor ${i + 1} needs tick, v, a, and t.`);
    const { tick, v, a, t } = anchor;
    // An end knot, if present, sets the limit from the left; the span still excludes endTick.
    if (!inRange(tick, startTick, endTick) || !Number.isInteger(tick) || tick <= previous || (i === 0 && tick !== startTick)) {
      throw new Error(`@mood anchors must start at tick ${startTick}, then strictly increase up to ${endTick}.`);
    }
    if (!inRange(v, -1, 1) || !inRange(a, -1, 1) || !inRange(t, 0, 1)) {
      throw new Error(`@mood anchor ${i + 1}: V/A must be finite in [-1,1] and T in [0,1].`);
    }
    previous = tick;
    return { time_seconds: tick / TICKS_PER_SECOND, valence: v, arousal: a, tension: t };
  });
  return { source: 'predicted', startTick, endTick, keyframes };
}

/** File order is paint order: a later span overrides an earlier one only inside its half-open bounds. */
export function parseScoreMood(source: string): ScoreMood {
  const base = parsePhraseSliceTrajectory(source);
  const spans = moodLines(source).map(({ line, raw }) => {
    try {
      const span = parseMoodLine(raw);
      if (span.endTick / TICKS_PER_SECOND > base.duration_seconds) throw new Error('@mood extends beyond the trajectory.');
      return span;
    } catch (error) {
      throw new Error(`Line ${line}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  });
  return { base, spans };
}
