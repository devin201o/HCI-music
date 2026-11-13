/**
 * The music engine: a pure function from (bar index, seed, intensity, mood)
 * to notes. No state, no clock, no audio. Same inputs give the same notes.
 */
import { BEATS_PER_BAR, INTENSITY, MOODS, PAD_TONE_ENTRY, STEPS_PER_BAR, X } from '../config/mappings';
import type { Chord, MoodConfig } from '../config/mappings';
import type { LayerName, Mood } from '../model/types';
import { layerDensity } from './levels';
import { pick, rand01 } from './rng';

export type Drum = 'kick' | 'snare' | 'hat';

export interface Note {
  /** Beats from the start of the bar (0 <= t < 4). */
  t: number;
  /** Length in beats. */
  dur: number;
  midi: number;
  /** 0..1 */
  vel: number;
  drum?: Drum;
}

export type BarNotes = Record<LayerName, Note[]>;

// Channel ids keep the hashes of different layers apart.
const CH = { kick: 1, snare: 2, hat: 3, pads: 4, bass: 5, melody: 6, details: 7 };
const DRUMS: Drum[] = ['kick', 'snare', 'hat'];
const STEP_BEATS = BEATS_PER_BAR / STEPS_PER_BAR;

/** Does a slot with this entry level play at density d? Monotonic in d. */
function plays(entry: number, d: number, jitter: number): boolean {
  if (entry >= X) return false;
  if (entry <= 0) return true;
  return entry + (jitter - 0.5) * INTENSITY.entryJitter <= d;
}

function velocity(step: number, r: number): number {
  const accent = step % 4 === 0 ? 0.2 : step % 2 === 0 ? 0.08 : 0;
  return Math.min(1, 0.55 + accent + r * 0.15);
}

export function chordAt(cfg: MoodConfig, barIndex: number): Chord {
  const n = cfg.progression.length;
  const i = Math.floor(barIndex / cfg.barsPerChord) % n;
  return cfg.progression[(i + n) % n];
}

/** Semitones above the tonic for a (possibly negative or multi-octave) scale index. */
export function scaleSemitone(scale: readonly number[], index: number): number {
  const n = scale.length;
  const oct = Math.floor(index / n);
  return scale[index - oct * n] + 12 * oct;
}

/** Scale index whose pitch is closest to the given semitone offset. */
function nearestScaleIndex(scale: readonly number[], semitone: number): number {
  const n = scale.length;
  const base = Math.floor(semitone / 12) * n;
  let best = base;
  let bestDist = Infinity;
  for (let i = base - 1; i <= base + n; i++) {
    const dist = Math.abs(scaleSemitone(scale, i) - semitone);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

function reflect(x: number, lo: number, hi: number): number {
  let v = x;
  for (let k = 0; k < 4 && (v < lo || v > hi); k++) {
    if (v < lo) v = 2 * lo - v;
    if (v > hi) v = 2 * hi - v;
  }
  return Math.max(lo, Math.min(hi, v));
}

export function generateBar(barIndex: number, seed: number, intensity: number, mood: Mood): BarNotes {
  const cfg = MOODS[mood];
  const chord = chordAt(cfg, barIndex);
  // Patterns are tied to the position in the motif, so a phrase repeats and
  // follows the chords rather than being fresh noise every bar.
  const motif = ((barIndex % cfg.motifBars) + cfg.motifBars) % cfg.motifBars;
  const out: BarNotes = { rhythm: [], pads: [], bass: [], melody: [], details: [] };

  // rhythm
  let d = layerDensity('rhythm', intensity);
  if (d !== null) {
    for (const drum of DRUMS) {
      const grid = cfg.rhythm[drum];
      for (let s = 0; s < STEPS_PER_BAR; s++) {
        if (!plays(grid[s], d, rand01(seed, motif, CH[drum], s))) continue;
        out.rhythm.push({
          t: s * STEP_BEATS,
          dur: STEP_BEATS,
          midi: 0,
          vel: velocity(s, rand01(seed, motif, CH[drum], s, 1)) * cfg.rhythm.gain[drum],
          drum,
        });
      }
    }
    out.rhythm.sort((a, b) => a.t - b.t);
  }

  // pads: the chord, gaining tones as intensity rises
  d = layerDensity('pads', intensity);
  if (d !== null) {
    const inversion = Math.floor(rand01(seed, CH.pads) * 3);
    const hits = cfg.pads.hits;
    for (let h = 0; h < hits.length; h++) {
      const end = h + 1 < hits.length ? hits[h + 1] : BEATS_PER_BAR;
      for (let k = 0; k < chord.tones.length; k++) {
        if (!plays(PAD_TONE_ENTRY[k] ?? X, d, rand01(seed, CH.pads, k))) continue;
        const lift = k < inversion && k < 3 ? 12 : 0;
        out.pads.push({
          t: hits[h],
          dur: end - hits[h],
          midi: cfg.tonic - 12 + chord.root + chord.tones[k] + lift,
          vel: 0.6,
        });
      }
    }
  }

  // bass
  d = layerDensity('bass', intensity);
  if (d !== null) {
    for (let s = 0; s < STEPS_PER_BAR; s++) {
      if (!plays(cfg.bass.steps[s], d, rand01(seed, motif, CH.bass, s))) continue;
      const interval = s === 0 ? 0 : pick(cfg.bass.intervals, rand01(seed, motif, CH.bass, s, 1));
      out.bass.push({
        t: s * STEP_BEATS,
        dur: cfg.bass.dur,
        midi: cfg.tonic - 24 + chord.root + interval,
        vel: velocity(s, rand01(seed, motif, CH.bass, s, 2)),
      });
    }
  }

  const chordIndex = nearestScaleIndex(cfg.scale, chord.root);

  // melody: a walk through the scale. Every candidate slot has a fixed pitch
  // whether or not it sounds, so adding notes never changes existing ones.
  d = layerDensity('melody', intensity);
  if (d !== null) {
    const m = cfg.melody;
    const home = chordIndex + pick(m.starts, rand01(seed, motif, CH.melody, 99));
    let idx = home;
    let first = true;
    for (let s = 0; s < STEPS_PER_BAR; s++) {
      if (m.steps[s] >= X) continue;
      if (!first) idx += pick(m.moves, rand01(seed, motif, CH.melody, s, 1));
      first = false;
      idx = reflect(idx, chordIndex - 3, chordIndex + cfg.scale.length + 2);
      if (!plays(m.steps[s], d, rand01(seed, motif, CH.melody, s))) continue;
      out.melody.push({
        t: s * STEP_BEATS,
        dur: m.dur,
        midi: cfg.tonic + 12 * m.octave + scaleSemitone(cfg.scale, idx),
        vel: velocity(s, rand01(seed, motif, CH.melody, s, 2)),
      });
    }
  }

  // details: high ornaments on scale notes around the chord
  d = layerDensity('details', intensity);
  if (d !== null) {
    const dt = cfg.details;
    for (let s = 0; s < STEPS_PER_BAR; s++) {
      if (!plays(dt.steps[s], d, rand01(seed, motif, CH.details, s))) continue;
      const idx = chordIndex + pick(dt.offsets, rand01(seed, motif, CH.details, s, 1));
      out.details.push({
        t: s * STEP_BEATS,
        dur: dt.dur,
        midi: cfg.tonic + 12 * dt.octave + scaleSemitone(cfg.scale, idx),
        vel: velocity(s, rand01(seed, motif, CH.details, s, 2)) * 0.8,
      });
    }
  }

  return out;
}
