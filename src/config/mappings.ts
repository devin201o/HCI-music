/**
 * Every fixed mapping from the timeline to the music lives in this file.
 * Tune here; nothing else needs to change.
 *
 * Step grids: each pattern is 16 values, one per sixteenth note of a 4/4 bar.
 * A value is the *entry level*: how far into the layer's intensity range
 * (0 = the layer has just switched on, 1 = intensity is at maximum) the note
 * starts to play. 0 means "always, whenever the layer is on". X means never.
 * Because a note that has entered never leaves as intensity rises, raising
 * the curve only ever adds notes.
 */
import type { LayerName, Mood } from '../model/types';

export const X = 9;

export const BEATS_PER_BAR = 4;
export const STEPS_PER_BAR = 16;

export const TEMPO = { min: 60, max: 180, default: 110 };

// ---------------------------------------------------------------- intensity

/** Intensity at which each layer starts to play, and its level in the mix. */
export const LAYERS: Record<LayerName, { threshold: number; gain: number; label: string }> = {
  pads: { threshold: 0.0, gain: 0.5, label: 'Pads' },
  bass: { threshold: 0.2, gain: 0.7, label: 'Bass' },
  melody: { threshold: 0.4, gain: 0.9, label: 'Melody' },
  rhythm: { threshold: 0.6, gain: 0.75, label: 'Rhythm' },
  details: { threshold: 0.8, gain: 0.8, label: 'Details' },
};

export const INTENSITY = {
  /** A layer fades from silent to present over this much intensity above its threshold. */
  fadeWidth: 0.06,
  /** Volume of a layer just after it has faded in, relative to its volume at intensity 1. */
  minLevel: 0.45,
  /** How much the seed can shift a note's entry level (gives variations different fill orders). */
  entryJitter: 0.3,
  /** Seconds over which layer volume follows the curve (prevents clicks). */
  gainSmoothing: 0.12,
};

/** Entry levels for successive chord tones in the pads (root, fifth, third, octave, colour). */
export const PAD_TONE_ENTRY = [0, 0, 0.1, 0.45, 0.75];

// -------------------------------------------------------------------- moods

export interface Chord {
  /** Semitones from the tonic. */
  root: number;
  /** Semitones above the chord root, in order of entry (see PAD_TONE_ENTRY). */
  tones: number[];
}

export interface Timbre {
  /** Tone.js oscillator type (sine, triangle, sawtooth, square, fatsawtooth, fmsine, ...). */
  osc: string;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  /** Low-pass cutoff in Hz. */
  cutoff: number;
  gain: number;
  vibrato?: { rate: number; depth: number };
}

/** One note position in a phrase-shaped melody. `rank` picks its entry level (see PhraseSpec.entry). */
export interface PhraseSlot {
  /** Sixteenth-note step in the bar. */
  step: number;
  rank: 0 | 1 | 2 | 3;
  /** Fixed length in beats. Never depends on which other notes sound (keeps intensity add-only). */
  dur: number;
}

/**
 * A melody built as a motif repeated over a 4-bar phrase instead of a random
 * walk. Slot roles are fixed; the engine decides their pitches (generate.ts).
 */
export interface PhraseSpec {
  /** Entry level per rank: 0 = skeleton (always when the layer is on), 3 = decoration (only at the top). */
  entry: [number, number, number, number];
  slots: Record<'head' | 'pass1' | 'pickup' | 'anchor' | 'pass2' | 'sigh', PhraseSlot>;
  /** Length in beats of the final note of the phrase. */
  cadenceDur: number;
  /** Scale index (0 = tonic of melody octave) that the first note of each phrase sits near. */
  center: number;
  /**
   * Shape of the motif. fall (default): steps down from the first note to a lower chord tone and sighs
   * below it. rise: the mirror, climbing to a higher chord tone. ostinato: circles one chord tone and
   * its upper neighbour, insistent and driving. creep: circles one chord tone and the step above it,
   * and each bar ends on that step, so the line edges upward and never settles.
   */
  contour?: 'fall' | 'rise' | 'ostinato' | 'creep';
}

export interface MoodConfig {
  label: string;
  color: string;
  /** Plain-language summary shown in the UI. */
  hint: string;
  /** MIDI note of the tonic around middle C. */
  tonic: number;
  scaleName: string;
  /** Semitones from the tonic. Melody and details only use these notes. */
  scale: number[];
  barsPerChord: number;
  /** Patterns repeat every this many bars (following the chords). */
  motifBars: number;
  progression: Chord[];
  rhythm: {
    kick: number[];
    snare: number[];
    hat: number[];
    gain: { kick: number; snare: number; hat: number };
  };
  /** Beats on which the pad chord is struck. */
  pads: {
    hits: number[];
    /**
     * When set, every chord tone is placed in the octave [low, low+12), so shared tones between chords
     * keep their pitch and the others move a little (smooth voice-leading, no memory needed). Ignores hits.
     */
    voicing?: { low: number; restrike: number };
  };
  bass: {
    steps: number[];
    intervals: number[];
    dur: number;
    /**
     * When set, the bass walks: root on beat 1, fifth on beat 3, a note one scale step from the next
     * chord's root on beat 4, and a single long root in the phrase's last bar. Values are entry levels.
     * Ignores steps/intervals.
     */
    walk?: { fifth: number; approach: number; pulse: number };
    /**
     * When set, the bass holds the mood's tonic under every chord (a pedal point), with a softer
     * repeat on beat 3 from this entry level. Ignores steps/intervals.
     */
    pedal?: { repeat: number };
  };
  melody: {
    steps: number[];
    /** Possible moves between consecutive notes, in scale steps. */
    moves: number[];
    /** Possible first notes, in scale steps above the chord root. */
    starts: number[];
    dur: number;
    octave: number;
    /** When set, the melody follows this phrase plan and ignores steps/moves/starts. */
    phrase?: PhraseSpec;
  };
  details: {
    steps: number[];
    offsets: number[];
    dur: number;
    octave: number;
    /** When set, details play this arpeggio of the current chord and ignore steps/offsets. */
    arp?: {
      /** Notes spread evenly over the bar. Each value indexes the chord's tones: 0 root, 1 fifth, 2 third, 3 octave. */
      pattern: number[];
      /** Entry level per pattern note (add-only: downbeats first, then quarters, then eighths). */
      entry: number[];
      dur: number;
      /** Lowest MIDI note for the chord root, so the arpeggio sits above the melody. */
      low: number;
      gain: number;
    };
  };
  timbre: { pads: Timbre; bass: Timbre; melody: Timbre; details: Timbre };
}

const maj = (root: number): Chord => ({ root, tones: [0, 7, 4, 12, 14] });
const min = (root: number): Chord => ({ root, tones: [0, 7, 3, 12, 10] });
const dim = (root: number): Chord => ({ root, tones: [0, 6, 3, 12, 9] });
const sus = (root: number): Chord => ({ root, tones: [0, 7, 2, 12, 14] });

export const MOODS: Record<Mood, MoodConfig> = {
  // Soft, sparse, long notes, slow harmony.
  calm: {
    label: 'Calm',
    color: '#5fb4a2',
    hint: 'major pentatonic, soft and sparse',
    tonic: 60, // C
    scaleName: 'C major pentatonic',
    scale: [0, 2, 4, 7, 9],
    barsPerChord: 2,
    motifBars: 4,
    progression: [maj(0), min(-3), maj(0), sus(-5)],
    rhythm: {
      kick: [0, X, X, X, X, X, X, X, 0.5, X, X, X, X, X, X, X],
      snare: [X, X, X, X, 0.6, X, X, X, X, X, X, X, 0.6, X, X, X],
      hat: [0.2, X, X, X, 0, X, X, X, 0.2, X, X, X, 0, X, 0.7, X],
      gain: { kick: 0.45, snare: 0.15, hat: 0.2 },
    },
    // E3 up to E4: below the melody. Restrike on beat 3 from pads density 0.7.
    pads: { hits: [0], voicing: { low: 52, restrike: 0.7 } },
    bass: {
      steps: [0, X, X, X, X, X, X, X, 0.5, X, X, X, X, X, 0.85, X],
      intervals: [0, 7],
      dur: 2,
      walk: { fifth: 0.25, approach: 0.5, pulse: 0.8 },
    },
    melody: {
      steps: [0, X, X, X, 0.6, X, 0.3, X, 0.1, X, X, X, 0.5, X, 0.8, X],
      moves: [-1, 1, 1, -2, 2],
      starts: [0, 2, 4],
      dur: 1.5,
      octave: 1,
      // Experiment 1: motif + 4-bar phrase. Details steps (below) avoid these steps.
      phrase: {
        entry: [0, 0.25, 0.5, 0.75],
        slots: {
          // rank 0 = the tune's core (3 notes, enough to hear a contour); higher ranks decorate it
          head: { step: 0, rank: 0, dur: 2 },
          pass1: { step: 4, rank: 3, dur: 1 },
          pickup: { step: 6, rank: 1, dur: 1.5 },
          anchor: { step: 8, rank: 0, dur: 2 },
          pass2: { step: 10, rank: 2, dur: 1 },
          sigh: { step: 14, rank: 0, dur: 2 },
        },
        cadenceDur: 3.5,
        center: 2,
      },
    },
    details: {
      steps: [0.3, X, X, 0.6, X, X, 0, X, X, 0.7, X, X, 0.2, X, X, 0.5],
      offsets: [0, 2, 4, 5, 7],
      dur: 0.5,
      octave: 2,
      // root, third, fifth, octave, fifth, third, root, third on eighth notes
      arp: {
        pattern: [0, 2, 1, 3, 1, 2, 0, 2],
        entry: [0, 0.5, 0.25, 0.5, 0, 0.5, 0.25, 0.5],
        dur: 0.5,
        low: 79, // G5
        gain: 0.6,
      },
    },
    timbre: {
      pads: { osc: 'sine', attack: 0.9, decay: 0.5, sustain: 0.8, release: 2.2, cutoff: 1800, gain: 0.9 },
      bass: { osc: 'sine', attack: 0.05, decay: 0.4, sustain: 0.7, release: 0.8, cutoff: 500, gain: 1 },
      melody: { osc: 'triangle', attack: 0.08, decay: 0.4, sustain: 0.5, release: 1.2, cutoff: 2600, gain: 0.8 },
      details: { osc: 'sine', attack: 0.005, decay: 0.5, sustain: 0, release: 0.8, cutoff: 6000, gain: 0.7 },
    },
  },

  // Sparse, off the beat, semitone and tritone movement, wobbly timbre.
  uneasy: {
    label: 'Uneasy',
    color: '#9a7fd1',
    hint: 'phrygian, sparse, unstable intervals',
    tonic: 62, // D
    scaleName: 'D phrygian',
    scale: [0, 1, 3, 5, 7, 8, 10],
    barsPerChord: 2,
    motifBars: 4,
    progression: [min(0), maj(1), dim(0), min(-2)],
    rhythm: {
      kick: [X, X, X, 0.3, X, X, X, X, X, X, 0, X, X, X, X, 0.7],
      snare: [X, X, X, X, X, X, 0.4, X, X, X, X, X, X, 0.6, X, X],
      hat: [0, X, X, 0.5, X, X, 0.2, X, X, 0.6, X, X, 0, X, X, 0.8],
      gain: { kick: 0.5, snare: 0.2, hat: 0.3 },
    },
    // Uneasy by composition, with ONE unsettling idea over a stable ground: a low D pedal holds still
    // while the chords move above it (E flat major and D dim clash against it), and the melody creeps
    // up a step and back on the beat, never settling. Slow chime instead of a busy arpeggio.
    // D3 up to C#4: below the melody.
    pads: { hits: [0], voicing: { low: 50, restrike: X } },
    bass: {
      steps: [0, X, X, X, X, X, X, 0.6, X, X, 0.2, X, X, X, X, X],
      intervals: [0, 1, 6],
      dur: 1.5,
      pedal: { repeat: 0.5 },
    },
    melody: {
      steps: [X, X, 0.1, X, X, X, X, 0.5, X, 0, X, X, X, X, 0.4, 0.8],
      moves: [1, -1, 3, -3, 4],
      starts: [1, 4, 5],
      dur: 0.75,
      octave: 1,
      phrase: {
        contour: 'creep',
        entry: [0, 0.3, 0.55, 0.8],
        slots: {
          head: { step: 0, rank: 0, dur: 2 },
          pass1: { step: 4, rank: 3, dur: 1 },
          pickup: { step: 6, rank: 2, dur: 0.5 },
          anchor: { step: 8, rank: 0, dur: 2 },
          pass2: { step: 12, rank: 1, dur: 1 },
          sigh: { step: 14, rank: 0, dur: 2 },
        },
        cadenceDur: 4,
        center: 0, // around D5
      },
    },
    details: {
      steps: [X, 0.4, X, X, X, X, X, 0, X, X, X, 0.6, X, 0.2, X, X],
      offsets: [1, 3, 4, 8],
      dur: 0.1,
      octave: 2,
      // root then third, two slow notes a bar
      arp: { pattern: [0, 2], entry: [0, 0.5], dur: 2, low: 79, gain: 0.45 },
    },
    timbre: {
      pads: {
        osc: 'fatsawtooth', attack: 1.2, decay: 0.6, sustain: 0.7, release: 2.5, cutoff: 900, gain: 0.55,
        vibrato: { rate: 4.5, depth: 0.25 },
      },
      bass: { osc: 'fmsine', attack: 0.02, decay: 0.5, sustain: 0.4, release: 0.6, cutoff: 600, gain: 0.9 },
      melody: {
        osc: 'fmtriangle', attack: 0.02, decay: 0.3, sustain: 0.3, release: 0.9, cutoff: 3000, gain: 0.7,
        vibrato: { rate: 6, depth: 0.35 },
      },
      details: { osc: 'fmsquare', attack: 0.002, decay: 0.08, sustain: 0, release: 0.1, cutoff: 5000, gain: 0.45 },
    },
  },

  // Driving eighth-note ostinato, short notes, four-on-the-floor.
  tense: {
    label: 'Tense',
    color: '#d9534f',
    hint: 'minor, driving ostinato',
    tonic: 64, // E
    scaleName: 'E harmonic minor',
    scale: [0, 2, 3, 5, 7, 8, 11],
    barsPerChord: 1,
    motifBars: 2,
    progression: [min(0), min(0), maj(-4), maj(-5)],
    rhythm: {
      kick: [0, X, X, X, 0, X, X, X, 0, X, X, X, 0, X, 0.6, X],
      snare: [X, X, X, X, 0.2, X, X, X, X, X, X, X, 0.2, X, X, 0.8],
      hat: [0.3, 0.7, 0.1, 0.7, 0.3, 0.7, 0.1, 0.7, 0.3, 0.7, 0.1, 0.7, 0.3, 0.7, 0.1, 0.7],
      gain: { kick: 0.9, snare: 0.5, hat: 0.3 },
    },
    // Tense by composition: a short melody cell that circles one chord tone (ostinato) in eighth notes,
    // the bass keeps its driving eighth-note pedal (unchanged), pads restrike on beat 3 early, and a fast
    // arpeggio. The phrase ends on the B major chord: a half cadence that never comes home.
    // E3 up to D#4: below the melody.
    pads: { hits: [0, 2], voicing: { low: 52, restrike: 0.3 } },
    bass: {
      steps: [0, 0.7, 0, 0.7, 0, 0.7, 0, 0.7, 0, 0.7, 0, 0.7, 0, 0.7, 0, 0.7],
      intervals: [0, 0, 0, 12],
      dur: 0.2,
    },
    melody: {
      steps: [0, X, 0.5, 0, X, X, 0.2, X, 0, X, 0.5, 0.3, X, X, 0.2, 0.7],
      moves: [1, -1, 0, 2, -2],
      starts: [0, 2, 4],
      dur: 0.25,
      octave: 1,
      phrase: {
        contour: 'ostinato',
        entry: [0, 0.25, 0.5, 0.75],
        slots: {
          head: { step: 0, rank: 0, dur: 0.5 },
          pass1: { step: 2, rank: 1, dur: 0.5 },
          pickup: { step: 4, rank: 2, dur: 0.5 },
          anchor: { step: 8, rank: 0, dur: 0.5 },
          pass2: { step: 10, rank: 1, dur: 0.5 },
          sigh: { step: 14, rank: 0, dur: 0.5 },
        },
        cadenceDur: 2,
        center: 0, // around E5
      },
    },
    details: {
      steps: [0, 0.5, 0.3, 0.5, 0, 0.5, 0.3, 0.5, 0, 0.5, 0.3, 0.5, 0, 0.5, 0.3, 0.5],
      offsets: [0, 2, 4, 7],
      dur: 0.12,
      octave: 2,
      arp: {
        pattern: [0, 2, 1, 2, 0, 2, 1, 2],
        entry: [0, 0.5, 0.25, 0.5, 0, 0.5, 0.25, 0.5],
        dur: 0.25,
        low: 81, // A5
        gain: 0.5,
      },
    },
    timbre: {
      pads: { osc: 'sawtooth', attack: 0.3, decay: 0.4, sustain: 0.6, release: 0.8, cutoff: 1100, gain: 0.5 },
      bass: { osc: 'sawtooth', attack: 0.005, decay: 0.15, sustain: 0.3, release: 0.1, cutoff: 700, gain: 0.9 },
      melody: { osc: 'square', attack: 0.005, decay: 0.12, sustain: 0.2, release: 0.15, cutoff: 2400, gain: 0.45 },
      details: { osc: 'sawtooth', attack: 0.002, decay: 0.08, sustain: 0, release: 0.08, cutoff: 5000, gain: 0.4 },
    },
  },

  // Bold, on the beat, rising lines, bright brass-like saws, march drums.
  triumphant: {
    label: 'Triumphant',
    color: '#e3b341',
    hint: 'major, bright and bold',
    tonic: 62, // D
    scaleName: 'D major',
    scale: [0, 2, 4, 5, 7, 9, 11],
    barsPerChord: 1,
    motifBars: 2,
    progression: [maj(0), maj(-5), min(-3), maj(5)],
    rhythm: {
      kick: [0, X, X, X, X, X, 0.5, X, 0, X, X, X, X, X, 0.5, X],
      snare: [X, X, X, X, 0, X, X, X, X, X, X, X, 0, X, 0.4, 0.4],
      hat: [0.3, X, 0.3, X, 0.3, X, 0.3, X, 0.3, X, 0.3, X, 0.3, X, 0.3, X],
      gain: { kick: 0.9, snare: 0.6, hat: 0.3 },
    },
    // Triumphant by composition: the motif climbs to a higher chord tone and reaches further in the
    // answer bar, notes on the beat, a marching walking bass with an octave pulse, pads restruck, and an
    // eighth-note arpeggio. Ends on a long held chord tone.
    // D3 up to C#4: below the melody.
    pads: { hits: [0, 2.5], voicing: { low: 50, restrike: 0.4 } },
    bass: {
      steps: [0, X, X, X, 0.2, X, X, X, 0, X, X, X, 0.2, X, 0.6, X],
      intervals: [0, 7, 12],
      dur: 0.9,
      walk: { fifth: 0.2, approach: 0.45, pulse: 0.7 },
    },
    melody: {
      steps: [0, X, X, 0.4, 0, X, 0.6, X, 0, X, X, 0.4, 0.2, X, 0.3, X],
      moves: [1, 1, 2, -1, 0],
      starts: [0, 2, 4],
      dur: 0.75,
      octave: 1,
      phrase: {
        contour: 'rise',
        entry: [0, 0.25, 0.5, 0.75],
        slots: {
          head: { step: 0, rank: 0, dur: 1 },
          pass1: { step: 4, rank: 3, dur: 0.5 },
          pickup: { step: 6, rank: 2, dur: 0.5 },
          anchor: { step: 8, rank: 0, dur: 1.5 },
          pass2: { step: 12, rank: 3, dur: 0.5 },
          sigh: { step: 14, rank: 0, dur: 1 },
        },
        cadenceDur: 4,
        center: -3, // starts around A4 and climbs
      },
    },
    details: {
      steps: [X, X, 0.2, X, X, X, 0, X, X, X, 0.2, X, X, 0.5, 0, 0.5],
      offsets: [0, 2, 4, 7],
      dur: 0.25,
      octave: 2,
      arp: {
        pattern: [0, 2, 1, 3, 1, 2, 0, 2],
        entry: [0, 0.5, 0.25, 0.5, 0, 0.5, 0.25, 0.5],
        dur: 0.5,
        low: 81, // A5
        gain: 0.5,
      },
    },
    timbre: {
      pads: { osc: 'fatsawtooth', attack: 0.15, decay: 0.3, sustain: 0.8, release: 1.0, cutoff: 3200, gain: 0.45 },
      bass: { osc: 'square', attack: 0.01, decay: 0.2, sustain: 0.6, release: 0.2, cutoff: 800, gain: 0.7 },
      melody: { osc: 'sawtooth', attack: 0.03, decay: 0.2, sustain: 0.7, release: 0.3, cutoff: 4200, gain: 0.5 },
      details: { osc: 'square', attack: 0.005, decay: 0.15, sustain: 0.1, release: 0.2, cutoff: 6000, gain: 0.3 },
    },
  },

  // Slow-moving, descending lines, long notes, dark timbre, almost no drums.
  sad: {
    label: 'Sad',
    color: '#5b8bd9',
    hint: 'natural minor, slow-moving',
    tonic: 57, // A
    scaleName: 'A natural minor',
    scale: [0, 2, 3, 5, 7, 8, 10],
    barsPerChord: 2,
    motifBars: 4,
    progression: [min(0), min(5), maj(-4), min(-5)],
    rhythm: {
      kick: [0, X, X, X, X, X, X, X, X, X, 0.6, X, X, X, X, X],
      snare: [X, X, X, X, X, X, X, X, 0.3, X, X, X, X, X, X, X],
      hat: [X, X, X, X, 0.2, X, X, X, X, X, X, X, 0.2, X, X, X],
      gain: { kick: 0.5, snare: 0.15, hat: 0.15 },
    },
    // Sad vs Calm, by composition only: lower register, longer legato notes, decoration enters later,
    // slow quarter-note arpeggio, no bass pulse, pads held (never restruck).
    // A2 up to G#3: dark, and well below the melody.
    pads: { hits: [0], voicing: { low: 45, restrike: X } },
    bass: {
      steps: [0, X, X, X, X, X, X, X, X, X, X, X, 0.5, X, X, X],
      intervals: [0, 7],
      dur: 3,
      walk: { fifth: 0.4, approach: 0.6, pulse: X },
    },
    melody: {
      steps: [0, X, X, X, X, X, 0.4, X, 0.1, X, X, X, X, X, 0.7, X],
      moves: [-1, -1, -2, 1, 0],
      starts: [2, 4, 7],
      dur: 2,
      octave: 1,
      phrase: {
        entry: [0, 0.3, 0.6, 0.85],
        slots: {
          head: { step: 0, rank: 0, dur: 3 },
          pass1: { step: 4, rank: 3, dur: 1 },
          pickup: { step: 6, rank: 2, dur: 2 },
          anchor: { step: 8, rank: 0, dur: 3 },
          pass2: { step: 12, rank: 3, dur: 1 },
          sigh: { step: 14, rank: 0, dur: 2 },
        },
        cadenceDur: 4,
        center: 2, // around C5
      },
    },
    details: {
      steps: [X, X, X, X, 0.3, X, X, X, X, X, X, 0.7, X, X, 0, X],
      offsets: [0, 2, 4],
      dur: 1,
      octave: 2,
      // root, third, fifth, third on quarter notes: slow broken chords
      arp: { pattern: [0, 2, 1, 2], entry: [0, 0.5, 0.25, 0.5], dur: 1.5, low: 74, gain: 0.5 },
    },
    timbre: {
      pads: { osc: 'triangle', attack: 1.4, decay: 0.8, sustain: 0.7, release: 3.0, cutoff: 800, gain: 1 },
      bass: { osc: 'triangle', attack: 0.08, decay: 0.6, sustain: 0.6, release: 1.2, cutoff: 400, gain: 1 },
      melody: { osc: 'triangle', attack: 0.15, decay: 0.6, sustain: 0.5, release: 1.8, cutoff: 1400, gain: 0.9 },
      details: { osc: 'sine', attack: 0.02, decay: 0.9, sustain: 0, release: 1.2, cutoff: 3000, gain: 0.6 },
    },
  },
};

// ------------------------------------------------------------------ markers

export const MARKERS = {
  accent: {
    label: 'Accent',
    color: '#ff9f43',
    hint: 'a hit: low boom plus chord stab, exactly here',
    boomNote: 'C1',
    boomGain: 0.95,
    stabGain: 0.5,
    stabBeats: 1,
  },
  transition: {
    label: 'Transition',
    color: '#54a0ff',
    hint: 'riser and drum fill leading into this point; starts a new segment',
    /** The riser starts this many beats before the marker. */
    riserBeats: 4,
    riserGain: 0.55,
    /** Snare fill on sixteenths over the last this-many beats. */
    fillBeats: 1,
    fillGain: 0.5,
  },
  silence: {
    label: 'Silence',
    color: '#8395a7',
    hint: 'all layers duck for this length',
    defaultLength: 2,
    minLength: 0.25,
    /** Volume of the layers while ducked (0 = silent). */
    duckLevel: 0,
    fadeOut: 0.08,
    fadeIn: 0.35,
  },
} as const;

// ---------------------------------------------------------------- playback

export const PLAYBACK = {
  /** Notes are committed to the audio clock this far ahead. Also the worst-case edit latency. */
  lookahead: 0.15,
  tickMs: 25,
  /** Events this far in the past are still played (late) instead of being skipped. */
  catchUp: 0.06,
  /** A jump in the master clock larger than this is treated as a seek. */
  seekThreshold: 0.15,
};

export const SEED_HISTORY = 5;
