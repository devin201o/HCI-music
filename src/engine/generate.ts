/**
 * The music engine: a pure function from (bar index, seed, intensity, mood)
 * to notes. No state, no clock, no audio. Same inputs give the same notes.
 */
import { BEATS_PER_BAR, INTENSITY, MOODS, PAD_TONE_ENTRY, STEPS_PER_BAR, X } from '../config/mappings';
import type { Chord, MoodConfig, PhraseSlot, PhraseSpec } from '../config/mappings';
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

/**
 * Per-seed motif. The two strong notes are chord tones, counted in chord tones
 * from the chord root (0 root, 1 third, 2 fifth, 3 root an octave up; the
 * scale may be anything, so this is not a fixed scale offset). Everything
 * else is a scale step from a strong note.
 */
export interface Motif {
  /** Chord-tone ordinal of the first note (0, 1 or 2). */
  head: number;
  /** How many chord tones below the head the second strong note sits (1 or 2). */
  drop: number;
  /** Random number used to pick the landing note of the phrase. */
  landing: number;
}

/** The motif depends on the seed only, so every phrase of a segment repeats the same idea. */
export function motifFor(seed: number): Motif {
  const r = (k: number) => rand01(seed, CH.melody, 300 + k);
  return { head: pick([2, 1, 0], r(0)), drop: pick([1, 2], r(1)), landing: r(2) };
}

const pc = (semi: number) => ((semi % 12) + 12) % 12;

/** Scale indices (ascending) that are chord tones of this chord, and where the chord root sits in that list. */
function chordToneIndices(cfg: MoodConfig, chord: Chord): { tones: number[]; root: number } {
  const n = cfg.scale.length;
  const rootIdx = nearestScaleIndex(cfg.scale, chord.root);
  const pcs = new Set(chord.tones.slice(0, 3).map((t) => pc(chord.root + t)));
  const tones: number[] = [];
  for (let i = rootIdx - n; i <= rootIdx + 2 * n; i++) if (pcs.has(pc(scaleSemitone(cfg.scale, i)))) tones.push(i);
  return { tones, root: tones.indexOf(rootIdx) };
}

/**
 * Where the motif's two strong notes fall in one bar, as scale indices already shifted by whole octaves
 * so the first note sits near `center` (keeps the tune in one register however far apart chord roots
 * are; whole octaves keep chord tones chord tones).
 */
function barPlan(cfg: MoodConfig, spec: PhraseSpec, m: Motif, bar: number): { head: number; anchor: number } {
  const n = cfg.scale.length;
  const { tones, root } = chordToneIndices(cfg, chordAt(cfg, bar));
  const head = tones[root + m.head];
  const shift = n * Math.round((spec.center - head) / n);
  if (spec.contour === 'ostinato' || spec.contour === 'creep') return { head: head + shift, anchor: head + shift };
  const dir = spec.contour === 'rise' ? 1 : -1;
  // Chords with a tone outside the scale (e.g. a diminished fifth) have fewer usable tones, so moving
  // two of them can jump an octave. Over a sixth (9 semitones), move one less.
  let drop = m.drop;
  const anchorAt = (k: number) => tones[root + m.head + dir * k];
  const gap = (k: number) => Math.abs(scaleSemitone(cfg.scale, head) - scaleSemitone(cfg.scale, anchorAt(k)));
  while (drop > 1 && gap(drop) > 9) drop--;
  return { head: head + shift, anchor: anchorAt(drop) + shift };
}

/**
 * Melody as a 4-bar phrase: bar 1 states the motif, bar 2 answers it (the
 * last note falls further), bar 3 repeats it on the next chord and ends a
 * step above the target, bar 4 lands on the target and rests. A note's pitch
 * comes from (seed, chord, bar position) and its length from the config, never
 * from which other notes sound, so raising intensity only adds notes.
 */
function phraseMelody(
  cfg: MoodConfig,
  spec: PhraseSpec,
  barIndex: number,
  seed: number,
  d: number,
): Note[] {
  const p = ((barIndex % 4) + 4) % 4;
  const m = motifFor(seed);
  const { head: headIdx, anchor: anchorIdx } = barPlan(cfg, spec, m, barIndex);
  // ostinato and creep circle one chord tone and the step above it instead of moving to a second chord tone
  const ostinato = spec.contour === 'ostinato' || spec.contour === 'creep';
  // direction the line moves: down for fall and ostinato (its sigh still dips below), up for rise and creep
  const dir = spec.contour === 'rise' || spec.contour === 'creep' ? 1 : -1;

  // Landing note: root or third of the cadence bar's chord, within two scale steps of where bar 3's
  // falling line is. Computed from the phrase, not the bar, so bars 3 and 4 agree on it even when
  // their chords differ.
  const phraseStart = barIndex - p;
  const cadChord = chordAt(cfg, phraseStart + 3);
  const land = new Set([pc(cadChord.root), pc(cadChord.root + cadChord.tones[2])]);
  const aim = barPlan(cfg, spec, m, phraseStart + 2).anchor + dir;
  const isLanding = (i: number) => land.has(pc(scaleSemitone(cfg.scale, i)));
  let near: number[] = [];
  for (let r = 2; !near.length; r++) {
    for (let i = aim - r; i <= aim + r; i++) if (isLanding(i)) near.push(i);
  }
  const landIdx = pick(near, m.landing);

  const out: Note[] = [];
  const emit = (slot: PhraseSlot, idx: number, dur: number, gain: number) => {
    if (!plays(spec.entry[slot.rank], d, 0.5)) return;
    out.push({
      t: slot.step * STEP_BEATS,
      dur,
      midi: cfg.tonic + 12 * cfg.melody.octave + scaleSemitone(cfg.scale, idx),
      vel: Math.min(1, velocity(slot.step, rand01(seed, p, CH.melody, slot.step, 2)) * gain),
    });
  };

  const s = spec.slots;
  if (p === 3) {
    emit(s.head, landIdx, spec.cadenceDur, 0.8);
    return out;
  }
  // The last note moves one step past the anchor in bar 1, two steps in bar 2 (the answer reaches
  // further), and in bar 3 sits one step before the landing note so bar 4 moves onto it.
  const sigh = p === 1 ? anchorIdx + 2 * dir : p === 2 ? landIdx - dir : anchorIdx + dir;
  const pickup = ostinato ? headIdx : anchorIdx - dir;
  const pass1 = ostinato ? headIdx + 1 : Math.abs(headIdx - pickup) >= 2 ? headIdx + dir : headIdx - dir;
  emit(s.head, headIdx, s.head.dur, 1);
  emit(s.pass1, pass1, s.pass1.dur, 1);
  emit(s.pickup, pickup, s.pickup.dur, 1);
  emit(s.anchor, anchorIdx, s.anchor.dur, 1);
  emit(s.pass2, ostinato ? headIdx + 1 : anchorIdx - dir, s.pass2.dur, 1);
  emit(s.sigh, sigh, s.sigh.dur, 1);
  return out;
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

  // Last bar of a 4-bar phrase: pads and bass hold still under the melody's landing note.
  const cadence = ((barIndex % 4) + 4) % 4 === 3;

  // pads: the chord, gaining tones as intensity rises
  d = layerDensity('pads', intensity);
  const voicing = cfg.pads.voicing;
  if (d !== null && voicing) {
    const seen = new Set<number>();
    for (let k = 0; k < chord.tones.length; k++) {
      const tonePc = pc(cfg.tonic + chord.root + chord.tones[k]);
      if (seen.has(tonePc)) continue; // the octave doubling would land on the same pitch in a one-octave window
      seen.add(tonePc);
      if (!plays(PAD_TONE_ENTRY[k] ?? X, d, rand01(seed, CH.pads, k))) continue;
      const midi = voicing.low + pc(tonePc - voicing.low);
      out.pads.push({ t: 0, dur: BEATS_PER_BAR, midi, vel: 0.6 });
      if (!cadence && plays(voicing.restrike, d, 0.5)) out.pads.push({ t: 2, dur: 2, midi, vel: 0.45 });
    }
  } else if (d !== null) {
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
  const walk = cfg.bass.walk;
  const pedal = cfg.bass.pedal;
  if (d !== null && pedal) {
    // the tonic under every chord: the harmony moves above a bass that will not
    const tonic = cfg.tonic - 24;
    out.bass.push({ t: 0, dur: BEATS_PER_BAR, midi: tonic, vel: velocity(0, rand01(seed, motif, CH.bass, 0, 2)) });
    if (!cadence && plays(pedal.repeat, d, 0.5)) out.bass.push({ t: 2, dur: 2, midi: tonic, vel: 0.5 });
  } else if (d !== null && walk) {
    const low = cfg.tonic - 24;
    const rootMidi = low + chord.root;
    const vel = (s: number) => velocity(s, rand01(seed, motif, CH.bass, s, 2));
    out.bass.push({ t: 0, dur: cadence ? BEATS_PER_BAR : 2, midi: rootMidi, vel: vel(0) });
    if (!cadence) {
      if (plays(walk.pulse, d, 0.5)) out.bass.push({ t: 1.5, dur: 0.5, midi: rootMidi + 12, vel: vel(6) * 0.8 });
      if (plays(walk.fifth, d, 0.5)) out.bass.push({ t: 2, dur: 1, midi: rootMidi + chord.tones[1], vel: vel(8) });
      if (plays(walk.approach, d, 0.5)) {
        // one scale step into the next chord's root, from below when the bass is rising, else from above
        // (but never the current root again, which would not walk anywhere)
        const here = nearestScaleIndex(cfg.scale, chord.root);
        const next = nearestScaleIndex(cfg.scale, chordAt(cfg, barIndex + 1).root);
        let step = next + (next > here ? -1 : 1);
        if (step === here) step = 2 * next - step; // approach from the other side instead
        out.bass.push({ t: 3, dur: 1, midi: low + scaleSemitone(cfg.scale, step), vel: vel(12) });
      }
    }
  } else if (d !== null) {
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
  if (d !== null && cfg.melody.phrase) {
    out.melody.push(...phraseMelody(cfg, cfg.melody.phrase, barIndex, seed, d));
  } else if (d !== null) {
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

  // details: an arpeggio of the current chord above the melody, or (older moods) high ornaments on scale notes
  d = layerDensity('details', intensity);
  const arp = cfg.details.arp;
  if (d !== null && arp) {
    // chord root at or just above `low`, so the arpeggio stays in one high register whatever the chord
    const rootMidi = arp.low + pc(cfg.tonic + chord.root - arp.low);
    const stepsPerNote = STEPS_PER_BAR / arp.pattern.length;
    arp.pattern.forEach((tone, k) => {
      if (!plays(arp.entry[k], d, 0.5)) return;
      const s = k * stepsPerNote;
      out.details.push({
        t: s * STEP_BEATS,
        dur: arp.dur,
        midi: rootMidi + chord.tones[tone],
        vel: velocity(s, rand01(seed, motif, CH.details, s, 2)) * arp.gain,
      });
    });
  } else if (d !== null) {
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
