import type { MoodPoint } from '../config/moodSpace';
import { clamp } from './types';
import type { MoodFrame, MoodTrajectory } from './trajectory';
import type { TensionPoint } from './tensionCurve';

export const REVISE_API = '/api/revise';
export const TICKS_PER_SECOND = 960; // 120 BPM at 480 PPQ
export const GRID_TICKS = 120;
export const SCORE_END_TICK = 391_440;
export const MAX_PAINT_SECONDS = 32;
export const MAX_PAINT_TICKS = MAX_PAINT_SECONDS * TICKS_PER_SECOND;
export const MAX_PAINT_PROMPT_LENGTH = 500;
export const BASE_REVISION = 'original';

export interface Paint {
  startTick: number;
  endTick: number;
  target: MoodPoint;
  prompt?: string;
  tensionCurve?: TensionPoint[];
}
export interface EditRequest extends Paint {
  sessionId: string;
  requestId: string;
  baseRevision: string;
  replayVideoKey?: string;
}
export interface RevisionMoodSpan {
  source: 'predicted' | 'assessed';
  startTick: number;
  endTick: number;
  keyframes: MoodFrame[];
  limitations?: string[];
}
/** Complete, derived mood data from a sealed score. Spans are in paint order. */
export interface ScoreMood { base: MoodTrajectory; spans: RevisionMoodSpan[] }
export type ReadyTake = { phase: 'ready'; revision: string; audioUrl: string; baseRevision?: string } & (
  { mood: ScoreMood; assessment?: never } | { mood?: never; assessment: RevisionMoodSpan }
);
export class AnalysisRetryError extends Error {}
export type EditStatus =
  | { phase: 'revising' | 'rendering' | 'analyzing' }
  | ReadyTake
  | { phase: 'failed'; error: string; retryAnalysis?: true }
  | { phase: 'cancelled' };

export function paintTick(seconds: number, limitSec: number) {
  const last = Math.min(SCORE_END_TICK, Math.floor(limitSec * TICKS_PER_SECOND / GRID_TICKS) * GRID_TICKS);
  return clamp(Math.round(seconds * TICKS_PER_SECOND / GRID_TICKS) * GRID_TICKS, 0, last);
}

export function paintBounds(anchorSec: number, endSec: number, limitSec: number) {
  const start = paintTick(anchorSec, limitSec);
  const end = clamp(paintTick(endSec, limitSec), start - MAX_PAINT_TICKS, start + MAX_PAINT_TICKS);
  return { startTick: Math.min(start, end), endTick: Math.max(start, end) };
}

export function paintTime(tick: number) {
  const seconds = tick / TICKS_PER_SECOND;
  const ms = Math.round(seconds * 1000);
  return `${Math.floor(ms / 60_000)}:${(ms / 1000 % 60).toFixed(ms % 1000 ? 3 : 0).padStart(ms % 1000 ? 6 : 2, '0')}`;
}

export function paintLabel(paint: Paint) {
  return `${paintTime(paint.startTick)}–${paintTime(paint.endTick)}`;
}

export function explainRevisionError(error: string) {
  const mismatch = /(?:^|: )([^:\n]+): body occupies (\d+) ticks; expected (\d+)$/.exec(error);
  if (!mismatch) return error;
  const [, track, actual, expected] = mismatch;
  const seconds = (ticks: string) => Math.round(Number(ticks) / TICKS_PER_SECOND * 1000) / 1000;
  return `The agent wrote ${seconds(actual)} s for ${track}, but your selection is ${seconds(expected)} s. The current take is unchanged. Retry or paint a shorter range.`;
}
