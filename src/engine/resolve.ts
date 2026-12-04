/**
 * Pure glue between the project document and the engine: where the bars
 * fall, which seed, intensity and mood apply to each, and what the timeline
 * should sound like in a time window. Used by both playback and the
 * layer-lane drawings, so what you see is computed by the same code as what
 * you hear.
 */
import { BEATS_PER_BAR, MARKERS } from '../config/mappings';
import { moodConfig } from '../config/moodSpace';
import { meanOver } from '../model/curve';
import { deriveSegments, moodAt } from '../model/segments';
import type { LayerName, Mood, ProjectDoc } from '../model/types';
import { LAYER_NAMES } from '../model/types';
import { chordAt, generateBar } from './generate';
import type { BarNotes, Drum } from './generate';

export function beatSeconds(tempo: number): number {
  return 60 / tempo;
}

export function barSeconds(tempo: number): number {
  return (60 / tempo) * BEATS_PER_BAR;
}

export interface BarInputs {
  /** Index of the bar within its segment: every segment starts again at bar 0. */
  barIndex: number;
  start: number;
  /** End of the bar; the last bar of a segment is cut short at the segment's end. */
  end: number;
  segmentKey: string;
  segmentEnd: number;
  seed: number;
  intensity: number;
  mood: Mood;
}

/** Bars shorter than this at the end of a segment are not played (too short to hear as a bar). */
const MIN_BAR = 0.05;

const layoutCache = new WeakMap<ProjectDoc, Map<number, BarInputs[]>>();

/**
 * Lay the bars out over the timeline. The bar grid restarts at every segment
 * boundary, so a new mood or a transition takes effect exactly at its marker
 * and always on a downbeat. A bar's intensity is the mean of the curve over
 * that bar, so its notes depend only on its own stretch of curve.
 */
export function layoutBars(doc: ProjectDoc, tempo: number): BarInputs[] {
  let byTempo = layoutCache.get(doc);
  if (!byTempo) {
    byTempo = new Map();
    layoutCache.set(doc, byTempo);
  }
  const hit = byTempo.get(tempo);
  if (hit) return hit;

  const len = barSeconds(tempo);
  const bars: BarInputs[] = [];
  for (const seg of deriveSegments(doc)) {
    for (let k = 0; ; k++) {
      const start = seg.start + k * len;
      if (start >= seg.end - MIN_BAR) break;
      const end = Math.min(start + len, seg.end);
      bars.push({
        barIndex: k,
        start,
        end,
        segmentKey: seg.key,
        segmentEnd: seg.end,
        seed: seg.seed,
        intensity: meanOver(doc.curve, start, end),
        mood: seg.mood,
      });
    }
  }
  byTempo.set(tempo, bars);
  return bars;
}

export function notesFor(bar: BarInputs): BarNotes {
  return generateBar(bar.barIndex, bar.seed, bar.intensity, bar.mood);
}

/** Index of the first bar that ends after time t. */
function firstBarEndingAfter(bars: BarInputs[], t: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].end > t) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export type TimedEvent =
  | { kind: 'note'; time: number; layer: LayerName; mood: Mood; midi: number; dur: number; vel: number; drum?: Drum }
  | { kind: 'accent'; time: number; mood: Mood; chord: number[] }
  | { kind: 'riser'; time: number; dur: number }
  | { kind: 'fill'; time: number; vel: number };

/** Chord (as MIDI notes) that the music is on at time t, for accent stabs. */
function chordNotesAt(doc: ProjectDoc, bars: BarInputs[], t: number): { mood: Mood; chord: number[] } {
  const bar = bars[Math.min(bars.length - 1, firstBarEndingAfter(bars, t))];
  const mood = bar ? bar.mood : moodAt(doc, t);
  const cfg = moodConfig(mood);
  const chord = chordAt(cfg, bar ? bar.barIndex : 0);
  return { mood, chord: chord.tones.slice(0, 4).map((x) => cfg.tonic + chord.root + x) };
}

/**
 * All sound-producing events with from <= time < to, in seconds. Riser
 * events are reported at the moment the riser *starts*.
 *
 * Pass includeRunning when playback (re)starts at `from`, e.g. after a seek:
 * long notes and risers that began earlier and are still going are then
 * reported at `from`, shortened to what remains, so that dropping the
 * playhead into the middle of a held chord does not give silence.
 */
export function eventsInWindow(
  doc: ProjectDoc,
  tempo: number,
  from: number,
  to: number,
  includeRunning = false,
): TimedEvent[] {
  const out: TimedEvent[] = [];
  const beat = beatSeconds(tempo);
  const end = Math.min(to, doc.duration);
  if (end <= from) return out;

  const bars = layoutBars(doc, tempo);
  // No note is longer than a bar, so looking one bar back finds everything still sounding.
  const first = Math.max(0, firstBarEndingAfter(bars, from) - (includeRunning ? 1 : 0));
  for (let i = first; i < bars.length && bars[i].start < end; i++) {
    const bar = bars[i];
    const notes = notesFor(bar);
    for (const layer of LAYER_NAMES) {
      for (const n of notes[layer]) {
        let time = bar.start + n.t * beat;
        if (time >= end || time >= bar.end) continue;
        // a note stops at the end of its segment rather than being held into the next mood
        let dur = Math.min(n.dur * beat, Math.max(0.05, bar.segmentEnd - time));
        if (time < from) {
          const remaining = time + dur - from;
          if (!includeRunning || n.drum || remaining < 0.3) continue;
          time = from;
          dur = remaining;
        }
        out.push({ kind: 'note', time, layer, mood: bar.mood, midi: n.midi, dur, vel: n.vel, drum: n.drum });
      }
    }
  }

  for (const m of doc.markers) {
    if (m.type === 'accent') {
      if (m.t >= from && m.t < end) out.push({ kind: 'accent', time: m.t, ...chordNotesAt(doc, bars, m.t) });
    } else if (m.type === 'transition') {
      const cfg = MARKERS.transition;
      const riserStart = Math.max(0, m.t - cfg.riserBeats * beat);
      if (riserStart >= from && riserStart < end) {
        out.push({ kind: 'riser', time: riserStart, dur: m.t - riserStart });
      } else if (includeRunning && riserStart < from && m.t - from > 0.1) {
        out.push({ kind: 'riser', time: from, dur: m.t - from });
      }
      const hits = Math.round(cfg.fillBeats * 4);
      for (let k = 0; k < hits; k++) {
        const time = m.t - (hits - k) * (beat / 4);
        if (time >= from && time < end && time >= 0) {
          out.push({ kind: 'fill', time, vel: cfg.fillGain * (0.4 + (0.6 * (k + 1)) / hits) });
        }
      }
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

/** 0 while inside a silence marker, 1 otherwise. */
export function duckAt(doc: ProjectDoc, t: number): number {
  for (const m of doc.markers) {
    if (m.type === 'silence' && t >= m.t && t < m.t + (m.length ?? 0)) return MARKERS.silence.duckLevel;
  }
  return 1;
}
