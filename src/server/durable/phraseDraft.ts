import { SCORE_END_TICK, TICKS_PER_SECOND, type Paint } from '../../model/revise';
import { formatMoodLine, MOOD_PREFIX, moodLines, parseScoreMood } from '../../model/scoreMood';
import { formatTensionRequest, TENSION_REQUEST_PREFIX, tensionAtTick } from '../../model/tensionCurve';
import { parseCompactLine, readMidi } from './vendor/phraseslice/midi';
import { compilePhraseSlice, lintPhraseSlice, parsePhraseSlice, type PhraseSlice } from './vendor/phraseslice/phrase-slice';

type Interval = Pick<Paint, 'startTick' | 'endTick'>;
type DraftGoal = Interval & Pick<Paint, 'tensionCurve'>;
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

export function validateSeed(source: string, midi: Uint8Array) {
  const score = parsePhraseSlice(source);
  if (parseScoreMood(source).spans.length) throw new Error('The original PhraseSlice score must not contain paint spans.');
  if (score.tempo * score.ppq / 60 !== TICKS_PER_SECOND || score.phrases.at(-1)?.slices.at(-1)?.endTick !== SCORE_END_TICK) {
    throw new Error('PhraseSlice baseline has a different clock.');
  }
  if (JSON.stringify(soundEvents(compilePhraseSlice(score))) !== JSON.stringify(soundEvents(midi))) {
    throw new Error('PhraseSlice seed does not match the original MIDI.');
  }
}

/** Reserve the current mood line and, for a drawing, a temporary request comment. */
export function openDraft(parent: string, goal: DraftGoal) {
  const text = splitAtPaintEdges(parent, goal);
  const request = goal.tensionCurve ? `${formatTensionRequest(goal.tensionCurve)}\n` : '';
  return `${text}${text.endsWith('\n') ? '' : '\n'}${request}${formatMoodLine(goal)}\n`;
}

export function sealDraftText(text: string, requestLine?: number) {
  if (requestLine === undefined) return text;
  return text.split('\n').filter((line, i) => i + 1 !== requestLine && !line.startsWith(TENSION_REQUEST_PREFIX)).join('\n');
}

export function draftLayout(source: string, interval: DraftGoal) {
  const score = parsePhraseSlice(source);
  const parts = new Set<number>();
  const clocks: { line: number; startTick: number; endTick: number; phrase: string }[] = [];
  let firstOverlapping: number | undefined;
  for (const phrase of score.phrases) for (const slice of phrase.slices) {
    if (slice.startTick! < interval.endTick && interval.startTick < slice.endTick!) firstOverlapping ??= slice.line;
    if (!writable(slice, interval)) continue;
    clocks.push({ line: slice.line, startTick: slice.startTick!, endTick: slice.endTick!, phrase: phrase.name });
    slice.parts.forEach(p => parts.add(p.line));
  }
  const moodLine = moodLines(source).at(-1)?.line;
  const requestLine = interval.tensionCurve && moodLine !== undefined ? moodLine - 1 : undefined;
  return { parts, clocks, moodLine, requestLine, excerptStart: Math.max(1, (firstOverlapping ?? 1) - 12) };
}

export function applyReplacements(source: string, replacements: readonly Replacement[], allowedLines: ReadonlySet<number>, moodLine?: number, requestLine?: number) {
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
  if (original.length !== edited.length) throw new DraftEditError('Do not add or remove lines; replace the marked lines in place.');
  for (const [i, line] of original.entries()) {
    if (line === edited[i]) continue;
    if (i + 1 === requestLine) {
      if (edited[i] !== '') throw new DraftEditError(`Line ${i + 1}: leave the @user_request comment intact or replace its text with an empty string.`);
      continue;
    }
    if (i + 1 === moodLine) {
      if (!edited[i].startsWith(MOOD_PREFIX) || edited[i].length > 8192) {
        throw new DraftEditError(`Line ${i + 1}: keep the @mood prefix and fit the record on this line.`);
      }
      continue;
    }
    if (!allowedLines.has(i + 1) || !edited[i].startsWith(prefix(line))) {
      throw new DraftEditError(`Line ${i + 1}: only the marked instrument bodies and current @mood line are writable; keep labels, clocks, and references unchanged.`);
    }
    if (edited[i].length > 4096) throw new DraftEditError(`Line ${i + 1}: part body is too long.`);
  }
  return after;
}

export function checkDraft(text: string, parent: string, intent: DraftGoal, clocks: readonly { startTick: number }[]) {
  const issues = lintPhraseSlice(text, { parent, interval: intent, requireChange: true });
  const before = moodLines(parent), after = moodLines(text);
  const current = after.at(-1);
  let message: string | undefined;
  // The base @frame records are protected by the music lint. Unchanged inherited spans plus
  // exactly one last span with the paint's bounds prove the effective mood outside is unchanged.
  if (!current || after.length !== before.length + 1 || before.some(({ raw }, i) => raw !== after[i].raw)) {
    message = 'Keep the inherited @mood records unchanged and fill exactly one new record.';
  } else {
    try {
      const span = parseScoreMood(text).spans.at(-1)!;
      if (span.startTick !== intent.startTick || span.endTick !== intent.endTick) {
        message = `The current @mood must keep the paint bounds [${intent.startTick}, ${intent.endTick}).`;
      } else {
        const requested = intent.tensionCurve;
        const prediction = span.keyframes.map(frame => ({ tick: Math.round(frame.time_seconds * TICKS_PER_SECOND), t: frame.tension }));
        const allowed = new Set([...clocks.map(c => c.startTick), ...(requested?.map(point => point.tick) ?? [])]);
        const invalid = prediction.find(({ tick }) => !allowed.has(tick));
        if (invalid) message = `@mood anchor at tick ${invalid.tick} is not a writable slice start${requested ? ' or drawn knot' : ''}.`;
        else if (requested) {
          // Both curves are linear between knots; their max difference is at a knot of either curve.
          // The final knot tests the left limit of the exclusive end, not the inherited right side.
          const knots = new Set([...requested, ...prediction].map(point => point.tick));
          for (const tick of [...knots].sort((a, b) => a - b)) {
            const want = tensionAtTick(requested, tick), actual = tensionAtTick(prediction, tick);
            if (Math.abs(want - actual) > 1e-10) {
              message = `Drawn tension at tick ${tick} must be ${want}; @mood gives ${actual}. Copy the drawing's T knots and keep any intermediate T values on its line.`;
              break;
            }
          }
        }
      }
    } catch (error) { message = error instanceof Error ? error.message : String(error); }
  }
  return message ? [...issues, { code: 'mood' as const, line: current?.line, message }] : issues;
}
