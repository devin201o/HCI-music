import { bpmToMicroseconds, findProgram, parseCompactLine, parseDuration, parseKeySignature, readMidi, textToMidi } from "./midi.js";

export interface PhraseSliceReference {
  line: number;
  /** Original JSON payload, retained separately from the parsed object. */
  raw: string;
  data: Record<string, unknown>;
}

export interface PhraseSliceInstrument {
  name: string;
  line: number;
  channel: number;
  program?: number;
  volume?: number;
  pan?: number;
  trackName?: string;
}

export interface PhraseSlicePart {
  instrument: string;
  line: number;
  body: string;
}

export interface PhraseSliceRange {
  startSeconds: number;
  endSeconds: number;
  /** Null if the timestamp cannot be represented as an exact tick. */
  startTick: number | null;
  endTick: number | null;
}

export interface PhraseSlice extends PhraseSliceRange {
  line: number;
  frames: PhraseSliceReference[];
  parts: PhraseSlicePart[];
}

export interface PhraseSlicePhrase {
  name: string;
  line: number;
  length: string[];
  slices: PhraseSlice[];
}

export interface PhraseSliceScore {
  tempo: number;
  ppq: number;
  meter: [number, number];
  key?: string;
  velocity: number;
  instruments: PhraseSliceInstrument[];
  trajectory: PhraseSliceReference[];
  phrases: PhraseSlicePhrase[];
}

export interface PhraseSliceNote {
  instrument: string;
  channel: number;
  pitch: number;
  velocity: number;
  startTick: number;
  endTick: number;
}

export interface PhraseSliceDiagnostic {
  code: "syntax" | "clock" | "phrase-duration" | "part-duration" | "missing-part" | "duplicate-part"
    | "unknown-instrument" | "invalid-part" | "tie" | "invalid-interval" | "setup-changed"
    | "reference-changed" | "protected-note-removed" | "protected-note-added" | "no-sounding-change";
  message: string;
  line?: number;
  phrase?: string;
  slice?: PhraseSliceRange;
  instrument?: string;
  expectedTicks?: number;
  actualTicks?: number;
  note?: PhraseSliceNote;
  source?: "parent";
}

export class PhraseSliceError extends Error {
  readonly diagnostics: PhraseSliceDiagnostic[];

  constructor(diagnostics: PhraseSliceDiagnostic[]) {
    super(diagnostics[0]?.message ?? "Invalid PhraseSlice score");
    this.name = "PhraseSliceError";
    this.diagnostics = diagnostics;
  }
}

export type PhraseSliceInput = string | PhraseSliceScore;

export interface PhraseSliceRevision {
  parent: PhraseSliceInput;
  /** Half-open writable interval in ticks, on the parent's PPQ grid. */
  interval: { startTick: number; endTick: number };
  /** Also reject an edit with no change to the sounding notes. */
  requireChange?: boolean;
}

const DECIMAL = "\\d+(?:\\.\\d+)?";
const LITERAL = new RegExp(`^${DECIMAL}$`);
const SLICE = new RegExp(`^slice\\s+(${DECIMAL})s\\s*\\.\\.\\s*(${DECIMAL})s$`);
const REFERENCE = /^(?:;\s*#\s*)?@(trajectory|frame)(?:\s+|$)(.*)$/;

function rational(value: string): [bigint, bigint] {
  const [whole, fraction = ""] = value.split(".");
  return [BigInt(whole + fraction), 10n ** BigInt(fraction.length)];
}

function secondsToTicks(secondsLiteral: string, tempoLiteral: string, ppq: number): number | null {
  const [seconds, timeScale] = rational(secondsLiteral);
  const [tempo, tempoScale] = rational(tempoLiteral);
  const numerator = seconds * tempo * BigInt(ppq);
  const denominator = 60n * timeScale * tempoScale;
  const ticks = numerator / denominator;
  return numerator % denominator === 0n && ticks <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(ticks) : null;
}

function range(slice: PhraseSlice): PhraseSliceRange {
  const { startSeconds, endSeconds, startTick, endTick } = slice;
  return { startSeconds, endSeconds, startTick, endTick };
}

function boundedInteger(value: string, minimum: number, maximum: number): number | null {
  if (!/^\d+$/.test(value)) return null;
  const int = Number(value);
  return int >= minimum && int <= maximum ? int : null;
}

/** Parse the score structure and retain reference records. Use lintPhraseSlice to check durations and ties. */
export function parsePhraseSlice(text: string): PhraseSliceScore {
  const score: PhraseSliceScore = {
    tempo: 120, ppq: 480, meter: [4, 4], velocity: 80, instruments: [], trajectory: [], phrases: [],
  };
  let tempoLiteral = "120";
  let instrument: PhraseSliceInstrument | undefined;
  let phrase: PhraseSlicePhrase | undefined;
  let slice: PhraseSlice | undefined;
  const names = new Set<string>();
  const globals = new Set<string>();
  let trackKeys = new Set<string>();

  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = i + 1;
    const trimmed = raw.trim();
    function fail(message: string, name?: string): never {
      throw new PhraseSliceError([{
        code: "syntax", message, line, phrase: phrase?.name, slice: slice && range(slice), instrument: name,
      }]);
    }

    const reference = REFERENCE.exec(trimmed);
    if (reference) {
      const [, kind, payload] = reference;
      const inSlice = kind === "frame";
      if (inSlice && !slice) fail("@frame must be inside a slice");
      if (!inSlice && phrase) fail("@trajectory must precede the phrases");
      let data: unknown;
      try { data = JSON.parse(payload); } catch { fail(`invalid JSON in @${kind}`); }
      if (typeof data !== "object" || data === null || Array.isArray(data)) fail(`@${kind} requires a JSON object`);
      (inSlice ? slice!.frames : score.trajectory).push({ line, raw: payload, data: data as Record<string, unknown> });
      continue;
    }

    if (!trimmed || trimmed.startsWith(";") || trimmed.startsWith("#")) continue;
    const content = trimmed.split(/\s+[;#]/, 1)[0].trimEnd();
    if (content.startsWith("[")) {
      const header = /^\[([^\[\]]+)\]$/.exec(content);
      if (!header || !header[1].trim()) fail("expected an instrument declaration [Name]");
      const name = header[1].trim();
      if (phrase) fail("instruments must be declared before the phrases", name);
      if (names.has(name)) fail(`duplicate instrument ${JSON.stringify(name)}`, name);
      names.add(name);
      instrument = { name, line, channel: score.instruments.length % 16 };
      trackKeys = new Set();
      score.instruments.push(instrument);
      continue;
    }

    if (content.startsWith("@")) {
      if (phrase) fail("setup directives must precede the phrases");
      const directive = /^@(\S+)\s+(.+)$/.exec(content);
      if (!directive) fail("expected a directive and value");
      const [, key, value] = directive;
      if (["tempo", "ppq", "time", "timesig", "time_signature", "key", "velocity"].includes(key)) {
        const canonical = key === "timesig" || key === "time_signature" ? "time" : key;
        if (globals.has(canonical)) fail(`duplicate @${canonical}`);
        globals.add(canonical);
        switch (canonical) {
          case "tempo": {
            const bpm = Number(value);
            if (!LITERAL.test(value) || !Number.isFinite(bpm) || bpm <= 0) fail("@tempo must be a positive decimal BPM");
            const microseconds = bpmToMicroseconds(bpm);
            if (microseconds < 1 || microseconds > 0xffffff) fail("@tempo is outside the MIDI tempo range");
            score.tempo = bpm;
            tempoLiteral = value;
            break;
          }
          case "ppq": {
            const ppq = boundedInteger(value, 1, 0x7fff);
            if (ppq === null) fail("@ppq must be an integer in 1..32767");
            score.ppq = ppq;
            break;
          }
          case "time": {
            const meter = /^(\d+)\s*\/\s*(\d+)$/.exec(value);
            if (!meter) fail("@time must be a time signature such as 4/4");
            const numerator = boundedInteger(meter[1], 1, 255);
            const denominator = boundedInteger(meter[2], 1, 2 ** 30);
            if (numerator === null || denominator === null || !Number.isInteger(Math.log2(denominator))) {
              fail("@time requires a numerator in 1..255 and a power-of-two denominator");
            }
            score.meter = [numerator, denominator];
            break;
          }
          case "key":
            if (!parseKeySignature(value)) fail(`invalid @key ${JSON.stringify(value)}`);
            score.key = value;
            break;
          case "velocity": {
            const velocity = boundedInteger(value, 1, 127);
            if (velocity === null) fail("@velocity must be an integer in 1..127");
            score.velocity = velocity;
            break;
          }
        }
      } else if (["channel", "program", "volume", "pan", "name"].includes(key)) {
        if (!instrument) fail(`@${key} requires an instrument declaration`);
        if (trackKeys.has(key)) fail(`duplicate @${key}`, instrument.name);
        trackKeys.add(key);
        if (key === "name") {
          instrument.trackName = value;
        } else if (key === "program") {
          const program = /^\d+$/.test(value) ? boundedInteger(value, 0, 127) : findProgram(value);
          if (program === null) fail(`invalid @program ${JSON.stringify(value)}`, instrument.name);
          instrument.program = program;
        } else if (key === "channel" || key === "volume" || key === "pan") {
          const max = key === "channel" ? 15 : 127;
          const setting = boundedInteger(value, 0, max);
          if (setting === null) fail(`@${key} must be an integer in 0..${max}`, instrument.name);
          instrument[key] = setting;
        }
      } else {
        fail(`unknown directive @${key}`);
      }
      continue;
    }

    if (/^phrase\b/.test(content)) {
      const header = /^phrase\s+(.+?)\s+length\s*=\s*(\S.*)$/.exec(content);
      if (!header) fail("expected 'phrase NAME length=DURATION ...'");
      phrase = { name: header[1].trim(), line, length: header[2].split(/\s+/), slices: [] };
      score.phrases.push(phrase);
      slice = undefined;
      continue;
    }
    if (/^slice\b/.test(content)) {
      const header = SLICE.exec(content);
      if (!header) fail("expected 'slice STARTs..ENDs'");
      if (!phrase) fail("slice must be inside a phrase");
      const [, start, end] = header;
      const startSeconds = Number(start);
      const endSeconds = Number(end);
      if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) fail("slice times must be finite");
      slice = {
        line, startSeconds, endSeconds,
        startTick: secondsToTicks(start, tempoLiteral, score.ppq),
        endTick: secondsToTicks(end, tempoLiteral, score.ppq),
        parts: [], frames: [],
      };
      phrase.slices.push(slice);
      continue;
    }
    const part = /^([^:]+):\s*(.*)$/.exec(content);
    if (!part || !slice) fail("expected an instrument part inside a slice");
    slice.parts.push({ instrument: part[1].trim(), line, body: part[2] });
  }
  return score;
}

function lintScore(score: PhraseSliceScore): PhraseSliceDiagnostic[] {
  const diagnostics: PhraseSliceDiagnostic[] = [];
  if (!score.instruments.length) diagnostics.push({ code: "syntax", message: "no instrument declarations" });
  if (!score.phrases.length) diagnostics.push({ code: "syntax", message: "no phrases" });

  const instruments = new Set(score.instruments.map(track => track.name));
  const ties = new Map<string, { pitches: Set<number>; phrase: string; slice: PhraseSliceRange; line: number }>();
  let cursor: number | null = 0;
  for (const phrase of score.phrases) {
    let expectedPhrase: number | undefined;
    let phraseTicks: number | undefined = 0;
    try {
      expectedPhrase = phrase.length.reduce((sum, token) => sum + parseDuration(token, score.ppq), 0);
    } catch (error) {
      diagnostics.push({ code: "syntax", phrase: phrase.name, line: phrase.line, message: errorMessage(error) });
    }

    for (const slice of phrase.slices) {
      const context = { phrase: phrase.name, slice: range(slice) };
      const { startTick, endTick } = slice;
      let expectedTicks: number | undefined;
      if (startTick === null || endTick === null) {
        diagnostics.push({ ...context, code: "clock", line: slice.line, message: "slice boundaries must land on exact ticks" });
      } else if (endTick <= startTick) {
        diagnostics.push({ ...context, code: "clock", line: slice.line, message: "slice must have positive duration" });
      } else {
        expectedTicks = endTick - startTick;
      }
      if (cursor !== null && startTick !== null && startTick !== cursor) {
        diagnostics.push({ ...context, code: "clock", line: slice.line,
          message: `slice starts at tick ${startTick}; expected ${cursor} (gap or overlap)` });
      }
      cursor = endTick;
      phraseTicks = phraseTicks === undefined || expectedTicks === undefined ? undefined : phraseTicks + expectedTicks;

      const seen = new Set<string>();
      for (const part of slice.parts) {
        const name = part.instrument;
        const location = { ...context, instrument: name, line: part.line };
        if (!instruments.has(name)) {
          diagnostics.push({ ...location, code: "unknown-instrument", message: `undeclared instrument ${JSON.stringify(name)}` });
          continue;
        }
        if (seen.has(name)) {
          diagnostics.push({ ...location, code: "duplicate-part", message: `duplicate part for ${name}` });
          continue;
        }
        seen.add(name);
        let actualTicks = 0;
        try {
          for (const token of parseCompactLine(part.body, score.ppq, score.velocity)) {
            actualTicks += token.ticks;
            const previous = ties.get(name);
            const pitches = new Set(token.pitches);
            if (!token.rest && (!pitches.size || pitches.size !== token.pitches.length)) {
              throw new Error("a chord must contain distinct pitches");
            }
            if (!token.rest && (token.velocity < 1 || token.velocity > 127)) {
              throw new Error("note velocity must be in 1..127");
            }
            if ((token.rest && token.tie) || (previous && !token.pitches.some(pitch => previous.pitches.has(pitch)))) {
              diagnostics.push({ ...location, code: "tie", message: "tie needs an adjacent matching pitch on the same instrument" });
            }
            if (token.tie && !token.rest) ties.set(name, { pitches, ...context, line: part.line });
            else ties.delete(name);
          }
          if (expectedTicks !== undefined && actualTicks !== expectedTicks) {
            diagnostics.push({ ...location, code: "part-duration", expectedTicks, actualTicks,
              message: `expected ${expectedTicks} ticks, got ${actualTicks}` });
          }
        } catch (error) {
          ties.delete(name);
          diagnostics.push({ ...location, code: "invalid-part", message: errorMessage(error) });
        }
      }
      for (const name of instruments) {
        if (seen.has(name)) continue;
        ties.delete(name);
        diagnostics.push({ ...context, instrument: name, line: slice.line, code: "missing-part", expectedTicks, actualTicks: 0,
          message: `missing part for ${name}; use explicit rests for silence` });
      }
    }

    if (!phrase.slices.length || (phraseTicks !== undefined && expectedPhrase !== undefined && phraseTicks !== expectedPhrase)) {
      diagnostics.push({ code: "phrase-duration", phrase: phrase.name, line: phrase.line,
        expectedTicks: expectedPhrase, actualTicks: phraseTicks,
        message: `slices fill ${phraseTicks ?? "an invalid number of"} ticks; phrase declares ${expectedPhrase ?? "an invalid number of"} ticks` });
    }
  }
  for (const [instrument, { phrase, slice, line }] of ties) {
    diagnostics.push({ code: "tie", instrument, phrase, slice, line, message: "dangling tie at the end of the score" });
  }
  return diagnostics;
}

function flatten(score: PhraseSliceScore): string {
  const lines = [`@tempo ${score.tempo}`, `@time ${score.meter.join("/")}`, `@ppq ${score.ppq}`, `@velocity ${score.velocity}`];
  if (score.key !== undefined) lines.push(`@key ${score.key}`);
  const parts = new Map(score.instruments.map(track => [track.name, [] as string[]]));
  for (const phrase of score.phrases) {
    for (const slice of phrase.slices) {
      for (const part of slice.parts) parts.get(part.instrument)!.push(part.body);
    }
  }
  // No synthetic rests or track headers between slices: the underlying compiler
  // sees one continuous token stream per instrument and carries ties across them.
  for (const track of score.instruments) {
    lines.push(`[${track.name}]`, `@channel ${track.channel}`);
    if (track.trackName !== undefined) lines.push(`@name ${track.trackName}`);
    if (track.program !== undefined) lines.push(`@program ${track.program}`);
    if (track.volume !== undefined) lines.push(`@volume ${track.volume}`);
    if (track.pan !== undefined) lines.push(`@pan ${track.pan}`);
    for (const body of parts.get(track.name)!) lines.push(body);
  }
  return lines.join("\n");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function endOfScore(score: PhraseSliceScore): number {
  return score.phrases.at(-1)?.slices.at(-1)?.endTick ?? 0;
}

function musicalNotes(score: PhraseSliceScore): PhraseSliceNote[] {
  const notes: PhraseSliceNote[] = [];
  const { tracks } = readMidi(textToMidi(flatten(score)));
  for (const [i, track] of score.instruments.entries()) {
    const active = new Map<number, PhraseSliceNote>();
    for (const event of tracks[i + 1]) {
      if (event.type !== "noteOn" && event.type !== "noteOff") continue;
      const pitch = event.note!;
      if (event.type === "noteOn" && event.velocity! > 0) {
        active.set(pitch, { instrument: track.name, channel: event.channel!, pitch, velocity: event.velocity!,
          startTick: event.tick, endTick: event.tick });
      } else {
        const note = active.get(pitch);
        if (!note) continue;
        note.endTick = event.tick;
        notes.push(note);
        active.delete(pitch);
      }
    }
  }
  return notes;
}

function referenceEntries(score: PhraseSliceScore): (Pick<PhraseSliceDiagnostic, "line" | "phrase" | "slice"> & { key: string })[] {
  return [
    ...score.trajectory.map(record => ({ key: JSON.stringify(["trajectory", record.raw, record.data]), line: record.line })),
    ...score.phrases.flatMap(phrase => phrase.slices.flatMap(slice => slice.frames.map(record => ({
      key: JSON.stringify(["frame", slice.startTick, record.raw, record.data]),
      line: record.line, phrase: phrase.name, slice: range(slice),
    })))),
  ];
}

function trackSetup(track: PhraseSliceInstrument) {
  return [track.name, track.trackName ?? track.name, track.channel, track.program, track.volume, track.pan];
}

function noteKey(note: PhraseSliceNote): string {
  return JSON.stringify([note.instrument, note.channel, note.pitch, note.velocity, note.startTick, note.endTick]);
}

/** Multiset subtraction: changing either note endpoint is a removal and an addition. */
function excessNotes(notes: PhraseSliceNote[], other: PhraseSliceNote[]): PhraseSliceNote[] {
  const counts = new Map<string, number>();
  for (const note of other) {
    const key = noteKey(note);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return notes.filter(note => {
    const key = noteKey(note);
    const count = counts.get(key) ?? 0;
    if (count === 0) return true;
    counts.set(key, count - 1);
    return false;
  });
}

function noteLocation(score: PhraseSliceScore, note: PhraseSliceNote) {
  for (const phrase of score.phrases) {
    const slice = phrase.slices.find(s => s.startTick! <= note.startTick && note.startTick < s.endTick!);
    if (slice) {
      return { phrase: phrase.name, slice: range(slice), line: slice.parts.find(p => p.instrument === note.instrument)?.line };
    }
  }
  return {};
}

function lintRevision(score: PhraseSliceScore, revision: PhraseSliceRevision): PhraseSliceDiagnostic[] {
  const previous = validate(revision.parent);
  if (!previous.score || previous.diagnostics.length) {
    return previous.diagnostics.map(diagnostic => ({ ...diagnostic, source: "parent" }));
  }
  const parent = previous.score;
  const { startTick, endTick } = revision.interval;
  if (!Number.isSafeInteger(startTick) || !Number.isSafeInteger(endTick) || startTick < 0
    || endTick <= startTick || endTick > endOfScore(parent)) {
    return [{ code: "invalid-interval", message: "edit interval must be a nonempty half-open tick range within the parent score" }];
  }

  const issues: PhraseSliceDiagnostic[] = [];
  const setup = (s: PhraseSliceScore) => [s.ppq, s.tempo, s.meter, s.key, s.velocity, endOfScore(s)];
  if (JSON.stringify(setup(parent)) !== JSON.stringify(setup(score))) {
    issues.push({ code: "setup-changed", message: "score duration, PPQ, tempo, meter, key, and default velocity must match the parent" });
  }
  for (let i = 0; i < Math.max(parent.instruments.length, score.instruments.length); i++) {
    const before = parent.instruments[i];
    const after = score.instruments[i];
    if (!before || !after || JSON.stringify(trackSetup(before)) !== JSON.stringify(trackSetup(after))) {
      issues.push({ code: "setup-changed", instrument: after?.name ?? before?.name, line: after?.line,
        message: `track ${i + 1} setup or identity differs from the parent` });
    }
  }

  const original = referenceEntries(parent);
  const edited = referenceEntries(score);
  const changed = original.findIndex((record, i) => record.key !== edited[i]?.key);
  if (changed !== -1 || original.length !== edited.length) {
    const index = changed === -1 ? original.length : changed;
    const record = edited[index] ?? original[index];
    issues.push({ phrase: record?.phrase, slice: record?.slice, code: "reference-changed", line: record?.line,
      message: `original reference record ${index + 1} was changed, moved, added, or removed` });
  }

  const protectedNote = (note: PhraseSliceNote) => note.startTick < startTick || note.startTick >= endTick || note.endTick > endTick;
  const before = musicalNotes(parent);
  const after = musicalNotes(score);
  const protectedBefore = before.filter(protectedNote);
  const protectedAfter = after.filter(protectedNote);
  for (const note of excessNotes(protectedBefore, protectedAfter)) {
    issues.push({ ...noteLocation(parent, note), code: "protected-note-removed", source: "parent", instrument: note.instrument, note,
      message: `protected pitch ${note.pitch} at ticks ${note.startTick}..${note.endTick} was removed or changed` });
  }
  for (const note of excessNotes(protectedAfter, protectedBefore)) {
    issues.push({ ...noteLocation(score, note), code: "protected-note-added", instrument: note.instrument, note,
      message: `unexpected protected pitch ${note.pitch} at ticks ${note.startTick}..${note.endTick}` });
  }
  if (revision.requireChange) {
    const withinBefore = before.filter(note => !protectedNote(note));
    const withinAfter = after.filter(note => !protectedNote(note));
    if (!excessNotes(withinBefore, withinAfter).length && !excessNotes(withinAfter, withinBefore).length) {
      issues.push({ code: "no-sounding-change", message: "the edit must change at least one sounding note within the interval" });
    }
  }
  return issues;
}

function validate(input: PhraseSliceInput, revision?: PhraseSliceRevision): {
  score?: PhraseSliceScore; diagnostics: PhraseSliceDiagnostic[];
} {
  try {
    const score = typeof input === "string" ? parsePhraseSlice(input) : input;
    const diagnostics = lintScore(score);
    return { score, diagnostics: !diagnostics.length && revision ? lintRevision(score, revision) : diagnostics };
  } catch (error) {
    if (error instanceof PhraseSliceError) return { diagnostics: error.diagnostics };
    throw error;
  }
}

/** Return structured parse, timing, tie, or revision diagnostics; [] means the score is valid. */
export function lintPhraseSlice(input: PhraseSliceInput, revision?: PhraseSliceRevision): PhraseSliceDiagnostic[] {
  return validate(input, revision).diagnostics;
}

/** Validate PhraseSlice, then delegate to the compact-text MIDI compiler. */
export function compilePhraseSlice(input: PhraseSliceInput, revision?: PhraseSliceRevision): Uint8Array {
  const { score, diagnostics } = validate(input, revision);
  if (!score || diagnostics.length) throw new PhraseSliceError(diagnostics);
  return textToMidi(flatten(score));
}
