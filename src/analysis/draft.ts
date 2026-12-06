/**
 * Pure analysis for the auto-draft: turns a series of frame-to-frame
 * differences into suggested cut markers and a suggested intensity curve.
 * Nothing here touches the project; the results are only ever suggestions.
 */
import { simplifyToCount } from '../model/curve';
import type { Suggestion } from '../model/types';
import { uid } from '../model/types';

export const DRAFT = {
  /** A frame difference must exceed this (0..1 of full scale) to count as a cut. */
  cutMinDiff: 0.08,
  /** ...and be this many times the typical difference around it. */
  cutRatio: 4,
  /** Samples either side used to judge what is "typical". */
  cutWindow: 8,
  /** Cuts closer together than this (seconds) are merged. */
  cutMinSpacing: 0.75,
  /** Smoothing window for motion energy, in seconds. */
  smoothSeconds: 1.5,
  minPoints: 8,
  maxPoints: 12,
  /** Range the motion energy is mapped onto. */
  outLow: 0.1,
  outHigh: 0.95,
};

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * diffs[i] is the difference between frame i-1 and frame i (diffs[0] = 0).
 * Returns the indices of frames that start a new shot.
 */
export function detectCutIndices(times: readonly number[], diffs: readonly number[]): number[] {
  const cuts: number[] = [];
  for (let i = 1; i < diffs.length; i++) {
    const d = diffs[i];
    if (d < DRAFT.cutMinDiff) continue;
    const around: number[] = [];
    for (let j = Math.max(1, i - DRAFT.cutWindow); j <= Math.min(diffs.length - 1, i + DRAFT.cutWindow); j++) {
      if (j !== i) around.push(diffs[j]);
    }
    if (d < DRAFT.cutRatio * median(around) + 0.02) continue;
    const prev = cuts[cuts.length - 1];
    if (prev !== undefined && times[i] - times[prev] < DRAFT.cutMinSpacing) {
      if (d > diffs[prev]) cuts[cuts.length - 1] = i; // keep the stronger of two close candidates
      continue;
    }
    cuts.push(i);
  }
  return cuts;
}

/** Motion energy with cut spikes removed, smoothed and scaled to outLow..outHigh. */
export function motionEnergy(times: readonly number[], diffs: readonly number[], cutIndices: readonly number[]): number[] {
  const n = diffs.length;
  if (n === 0) return [];
  const clean = diffs.slice();
  const isCut = new Set(cutIndices);
  for (const i of cutIndices) {
    // a cut is a change of picture, not motion: replace it with its nearest non-cut neighbours
    const near: number[] = [];
    for (let j = i - 1; j >= 1 && near.length < 1; j--) if (!isCut.has(j)) near.push(diffs[j]);
    for (let j = i + 1; j < n && near.length < 2; j++) if (!isCut.has(j)) near.push(diffs[j]);
    clean[i] = near.length ? near.reduce((a, b) => a + b, 0) / near.length : 0;
  }
  if (n > 1) clean[0] = clean[1];

  const step = n > 1 ? (times[n - 1] - times[0]) / (n - 1) : 1;
  const half = Math.max(1, Math.round(DRAFT.smoothSeconds / Math.max(step, 1e-6) / 2));
  const smooth = clean.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(n - 1, i + half); j++) {
      sum += clean[j];
      count++;
    }
    return sum / count;
  });

  const sorted = smooth.slice().sort((a, b) => a - b);
  const lo = sorted[Math.floor(0.05 * (n - 1))];
  const hi = sorted[Math.ceil(0.95 * (n - 1))];
  if (hi - lo < 1e-4) return smooth.map(() => 0.5); // no usable variation: suggest a flat middle
  return smooth.map((x) => {
    const u = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
    return DRAFT.outLow + u * (DRAFT.outHigh - DRAFT.outLow);
  });
}

function reasonFor(prev: number | undefined, v: number, next: number | undefined): string {
  if (prev === undefined) return 'opening level';
  if (next === undefined) return 'closing level';
  const up = v - prev;
  const down = v - next;
  if (up > 0.03 && down > 0.03) return 'motion spike';
  if (up < -0.03 && down < -0.03) return 'motion lull';
  if (next - prev > 0.03) return 'motion building';
  if (next - prev < -0.03) return 'motion easing';
  return 'steady motion';
}

export interface DraftResult {
  cuts: number[];
  suggestions: Suggestion[];
}

/** Estimate each cut halfway between the two sampled frames. */
export function cutTimes(times: readonly number[], indices: readonly number[]): number[] {
  return indices.map((i) => (times[i - 1] + times[i]) / 2);
}

/** Build the full set of suggestions from sampled frame differences. */
export function buildDraft(times: readonly number[], diffs: readonly number[], duration: number): DraftResult {
  const cutIdx = detectCutIndices(times, diffs);
  const cuts = cutTimes(times, cutIdx);
  const suggestions: Suggestion[] = cuts.map((t) => ({ id: uid('s'), kind: 'marker', t, reason: 'cut detected' }));

  const energy = motionEnergy(times, diffs, cutIdx);
  if (energy.length >= 2 && duration > 0) {
    const pts = energy.map((v, i) => ({ x: times[i] / duration, y: v, t: times[i], v }));
    const reduced = simplifyToCount(pts, DRAFT.minPoints, DRAFT.maxPoints);
    reduced[0] = { ...reduced[0], t: 0 };
    reduced[reduced.length - 1] = { ...reduced[reduced.length - 1], t: duration };
    reduced.forEach((p, i) => {
      suggestions.push({
        id: uid('s'),
        kind: 'point',
        t: p.t,
        v: Math.round(p.v * 100) / 100,
        reason: reasonFor(reduced[i - 1]?.v, p.v, reduced[i + 1]?.v),
      });
    });
  }
  return { cuts, suggestions };
}
