import { isDeepStrictEqual } from 'node:util';
import { SCORE_END_TICK, TICKS_PER_SECOND, type Paint, type RevisionMoodSpan } from '../../model/revise';
import { parseCompactLine, readMidi } from './vendor/phraseslice/midi';
import { compilePhraseSlice, lintPhraseSlice, parsePhraseSlice, type PhraseSlice } from './vendor/phraseslice/phrase-slice';

type Interval = Pick<Paint, 'startTick' | 'endTick'>;
export type Prediction = { tick: number; v: number; a: number; t: number };
export type Replacement = { oldText: string; newText: string };

export class DraftEditError extends Error {}
const pitch = (p: number) => `${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][p % 12]}${Math.floor(p / 12) - 1}`;
const duration = (ticks: number) => ({ 60: 't', 120: 's', 180: 's.', 240: 'e', 360: 'e.', 480: 'q', 720: 'q.', 960: 'h', 1440: 'h.', 1920: 'w' } as Record<number, string>)[ticks] ?? `${ticks}ticks`;
const writable = (slice: PhraseSlice, { startTick, endTick }: Interval) => slice.startTick! >= startTick && slice.endTick! <= endTick;
const prefix = (line: string) => /^\s*[^:]+:\s*/.exec(line)![0];

/** A cut only adds a slice header and splits compact tokens. Existing note attacks and cue lines survive. */
export function splitAtPaintEdges(parent: string, interval: Interval) {
  const score = parsePhraseSlice(parent);
  const lines = parent.split('\n');
  const rate = score.ppq * score.tempo / 60;
  const splits = score.phrases.flatMap(p => p.slices).flatMap(slice => {
    const start = slice.startTick!, end = slice.endTick!;
    const edges = [start, ...[interval.startTick, interval.endTick].filter(t => start < t && t < end), end];
    if (edges.length === 2) return [];
    const bodies = slice.parts.map(part => {
      const chunks: string[][] = edges.slice(1).map(() => []);
      let cursor = start;
      for (const event of parseCompactLine(part.body, score.ppq, score.velocity)) {
        const stop = cursor + event.ticks;
        for (let i = 0; i < chunks.length; i++) {
          const left = Math.max(edges[i], cursor), right = Math.min(edges[i + 1], stop);
          if (left >= right) continue;
          const length = duration(right - left);
          const notes = event.pitches.map(pitch);
          const chord = notes.length === 1 ? notes[0] : `(${notes.join(' ')})`;
          const tie = event.tie || right < stop ? '~' : '';
          chunks[i].push(event.rest ? `r ${length}` : `${chord} ${length}${tie} v${event.velocity}`);
        }
        cursor = stop;
      }
      return chunks;
    });
    return [{ slice, edges, bodies }];
  });
  for (const { slice, edges, bodies } of splits.reverse()) {
    const at = slice.line - 1;
    const header = lines[at];
    const indent = /^\s*/.exec(header)![0];
    const original = /slice\s+([\d.]+)s\s*\.\.\s*([\d.]+)s/.exec(header)!;
    const times = edges.map((tick, i) => i === 0 ? original[1] : i === edges.length - 1 ? original[2] : String(tick / rate));
    const partEnd = Math.max(...slice.parts.map(p => p.line), ...slice.frames.map(f => f.line));
    const firstLines = lines.slice(at, partEnd);
    const headers = times.slice(1).map((end, i) => `${indent}slice ${times[i]}s..${end}s`);
    firstLines[0] = headers[0] + header.slice(original.index + original[0].length);
    for (const [i, part] of slice.parts.entries()) {
      const line = part.line - 1;
      firstLines[line - at] = prefix(lines[line]) + bodies[i][0].join(' ');
    }
    const rest = headers.slice(1).flatMap((newHeader, i) => [newHeader, ...slice.parts.map((part, j) =>
      prefix(lines[part.line - 1]) + bodies[j][i + 1].join(' '))]);
    lines.splice(at, partEnd - at, ...firstLines, ...rest);
  }
  const draft = splits.length ? lines.join('\n') : parent;
  if (draft !== parent && (lintPhraseSlice(draft, { parent, interval }).length ||
    JSON.stringify(soundEvents(compilePhraseSlice(draft))) !== JSON.stringify(soundEvents(compilePhraseSlice(parent))))) {
    throw new Error('Could not split paint edges without changing sounding events.');
  }
  return draft;
}

function soundEvents(midi: Uint8Array) {
  const { ppq, tracks } = readMidi(midi);
  // Ignore encoding and the end-of-track meta at the last note vs. the end of trailing rests.
  return [ppq, tracks.map(track => track.filter(e => e.type !== 'endOfTrack')
    .map(e => JSON.stringify(e)).sort())];
}

export function validateSeed(source: string, midi: Uint8Array, trajectory: unknown) {
  const score = parsePhraseSlice(source);
  if (score.tempo * score.ppq / 60 !== TICKS_PER_SECOND || score.phrases.at(-1)?.slices.at(-1)?.endTick !== SCORE_END_TICK) {
    throw new Error('PhraseSlice baseline has a different clock.');
  }
  if (JSON.stringify(soundEvents(compilePhraseSlice(score))) !== JSON.stringify(soundEvents(midi))) {
    throw new Error('PhraseSlice seed does not match the original MIDI.');
  }
  const frames = score.phrases.flatMap(p => p.slices.flatMap(s => s.frames.map(f => f.data)));
  if (score.trajectory.length !== 1 || !isDeepStrictEqual({ ...score.trajectory[0].data, keyframes: frames }, trajectory)) {
    throw new Error('PhraseSlice references do not match the original trajectory.');
  }
}

export function draftLayout(source: string, interval: Interval) {
  const score = parsePhraseSlice(source);
  const parts = new Set<number>();
  const clocks: { line: number; startTick: number; endTick: number; phrase: string }[] = [];
  for (const phrase of score.phrases) for (const slice of phrase.slices) {
    if (!writable(slice, interval)) continue;
    clocks.push({ line: slice.line, startTick: slice.startTick!, endTick: slice.endTick!, phrase: phrase.name });
    slice.parts.forEach(p => parts.add(p.line));
  }
  return { parts, clocks, excerptStart: Math.max(1, (clocks[0]?.line ?? 1) - 12) };
}

export function applyReplacements(source: string, replacements: readonly Replacement[], allowedLines: ReadonlySet<number>) {
  const matches = replacements.map(({ oldText, newText }, i) => {
    const at = oldText && source.indexOf(oldText);
    if (typeof at !== 'number' || at < 0 || source.indexOf(oldText, at + 1) !== -1) {
      throw new DraftEditError(`Replacement ${i + 1}: oldText must match exactly once. Copy raw text without line numbers or markers.`);
    }
    return { at, end: at + oldText.length, newText };
  }).sort((a, b) => a.at - b.at);
  let previousEnd = 0, after = '';
  for (const { at, end, newText } of matches) {
    if (at < previousEnd) throw new DraftEditError('Replacements overlap; submit non-overlapping matches.');
    after += source.slice(previousEnd, at) + newText;
    previousEnd = end;
  }
  after += source.slice(previousEnd);
  if (after.length > 256_000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(after)) throw new DraftEditError('Draft contains control characters or exceeds its size limit.');
  const original = source.split('\n'), edited = after.split('\n');
  if (original.length !== edited.length) throw new DraftEditError('Do not add or remove lines; edit existing part bodies only.');
  for (const [i, line] of original.entries()) {
    if (line === edited[i]) continue;
    if (!allowedLines.has(i + 1) || !edited[i].startsWith(prefix(line))) {
      throw new DraftEditError(`Line ${i + 1}: only the marked instrument bodies are writable; keep labels, clocks, and references unchanged.`);
    }
    if (edited[i].length > 4096) throw new DraftEditError(`Line ${i + 1}: part body is too long.`);
  }
  return after;
}

export function checkDraft(text: string, parent: string, intent: Interval, prediction: readonly Prediction[], clocks: readonly { startTick: number }[]) {
  const issues = [...lintPhraseSlice(text, { parent, interval: intent, requireChange: true })];
  const moodErrors: { code: 'prediction'; message: string }[] = [];
  const validStarts = new Set(clocks.map(c => c.startTick));
  if (prediction[0]?.tick !== intent.startTick) moodErrors.push({ code: 'prediction', message: `Prediction needs an anchor at start tick ${intent.startTick}.` });
  for (const [i, p] of prediction.entries()) {
    if (!validStarts.has(p.tick) || p.tick >= intent.endTick || (i && p.tick <= prediction[i - 1].tick)) {
      moodErrors.push({ code: 'prediction', message: `Prediction ${i + 1}: tick ${p.tick} must be a unique ascending slice start within the paint.` });
    }
    if (![p.v, p.a, p.t].every(Number.isFinite) || Math.abs(p.v) > 1 || Math.abs(p.a) > 1 || p.t < 0 || p.t > 1) {
      moodErrors.push({ code: 'prediction', message: `Prediction ${i + 1}: V/A must be finite in [-1,1] and T in [0,1].` });
    }
  }
  return [...issues, ...moodErrors];
}

export function predictionSpan(intent: Interval, points: readonly Prediction[]): RevisionMoodSpan {
  return { source: 'predicted', startTick: intent.startTick, endTick: intent.endTick,
    keyframes: points.map(p => ({ time_seconds: p.tick / TICKS_PER_SECOND, valence: p.v, arousal: p.a, tension: p.t })) };
}
