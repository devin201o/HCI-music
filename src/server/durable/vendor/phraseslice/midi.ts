/** An invalid input score. Line numbers are 1-based when available. */
export class ParseError extends Error {
  readonly lineNumber?: number;

  constructor(message: string, lineNumber?: number) {
    super(lineNumber === undefined ? message : `line ${lineNumber}: ${message}`);
    this.name = "ParseError";
    this.lineNumber = lineNumber;
  }
}

// ---------------------------------------------------------------------------
// General MIDI instruments
// ---------------------------------------------------------------------------

const GM_INSTRUMENTS = [
  "Acoustic Grand Piano", "Bright Acoustic Piano", "Electric Grand Piano",
  "Honky-tonk Piano", "Electric Piano 1", "Electric Piano 2", "Harpsichord",
  "Clavinet",
  "Celesta", "Glockenspiel", "Music Box", "Vibraphone", "Marimba",
  "Xylophone", "Tubular Bells", "Dulcimer",
  "Drawbar Organ", "Percussive Organ", "Rock Organ", "Church Organ",
  "Reed Organ", "Accordion", "Harmonica", "Tango Accordion",
  "Acoustic Guitar (nylon)", "Acoustic Guitar (steel)", "Electric Guitar (jazz)",
  "Electric Guitar (clean)", "Electric Guitar (muted)", "Overdriven Guitar",
  "Distortion Guitar", "Guitar Harmonics",
  "Acoustic Bass", "Electric Bass (finger)", "Electric Bass (pick)",
  "Fretless Bass", "Slap Bass 1", "Slap Bass 2", "Synth Bass 1", "Synth Bass 2",
  "Violin", "Viola", "Cello", "Contrabass", "Tremolo Strings",
  "Pizzicato Strings", "Orchestral Harp", "Timpani",
  "String Ensemble 1", "String Ensemble 2", "Synth Strings 1",
  "Synth Strings 2", "Choir Aahs", "Voice Oohs", "Synth Voice", "Orchestra Hit",
  "Trumpet", "Trombone", "Tuba", "Muted Trumpet", "French Horn",
  "Brass Section", "Synth Brass 1", "Synth Brass 2",
  "Soprano Sax", "Alto Sax", "Tenor Sax", "Baritone Sax", "Oboe",
  "English Horn", "Bassoon", "Clarinet",
  "Piccolo", "Flute", "Recorder", "Pan Flute", "Blown Bottle",
  "Shakuhachi", "Whistle", "Ocarina",
  "Lead 1 (square)", "Lead 2 (sawtooth)", "Lead 3 (calliope)", "Lead 4 (chiff)",
  "Lead 5 (charang)", "Lead 6 (voice)", "Lead 7 (fifths)", "Lead 8 (bass + lead)",
  "Pad 1 (new age)", "Pad 2 (warm)", "Pad 3 (polysynth)", "Pad 4 (choir)",
  "Pad 5 (bowed)", "Pad 6 (metallic)", "Pad 7 (halo)", "Pad 8 (sweep)",
  "FX 1 (rain)", "FX 2 (soundtrack)", "FX 3 (crystal)", "FX 4 (atmosphere)",
  "FX 5 (brightness)", "FX 6 (goblins)", "FX 7 (echoes)", "FX 8 (sci-fi)",
  "Sitar", "Banjo", "Shamisen", "Koto", "Kalimba", "Bagpipe", "Fiddle", "Shanai",
  "Tinkle Bell", "Agogo", "Steel Drums", "Woodblock", "Taiko Drum",
  "Melodic Tom", "Synth Drum", "Reverse Cymbal",
  "Guitar Fret Noise", "Breath Noise", "Seashore", "Bird Tweet",
  "Telephone Ring", "Helicopter", "Applause", "Gunshot",
] as const;

function programName(program: number): string {
  return program >= 0 && program < GM_INSTRUMENTS.length
    ? GM_INSTRUMENTS[program]
    : `Program ${program}`;
}

export function findProgram(name: string): number | null {
  const query = name.trim().toLowerCase();
  for (let index = 0; index < GM_INSTRUMENTS.length; index += 1) {
    if (GM_INSTRUMENTS[index].toLowerCase() === query) return index;
  }
  for (let index = 0; index < GM_INSTRUMENTS.length; index += 1) {
    if (GM_INSTRUMENTS[index].toLowerCase().includes(query)) return index;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Score parsing helpers
// ---------------------------------------------------------------------------

const NOTE_OFFSETS: Record<string, number> = {
  C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11,
};
const DURATION_BASE: Record<string, number> = {
  w: 4, h: 2, q: 1, e: 0.5, s: 0.25, t: 0.125,
};
const PITCH_RE = /^([A-Ga-g])([#b]?)(-?\d+)$/;
const DURATION_RE = /^([whqest])(\.?)(?:(\d+))?$/;
const VELOCITY_RE = /^v(\d{1,3})$/;
const TIME_SIG_RE = /^(\d+)\s*\/\s*(\d+)$/;
const INTEGER_RE = /^[+-]?\d+$/;

/** Round to the nearest integer, resolving ties toward the even integer. */
function roundHalfEven(value: number): number {
  const lower = Math.floor(value);
  const fraction = value - lower;
  if (fraction < 0.5) return lower;
  if (fraction > 0.5) return lower + 1;
  return lower % 2 === 0 ? lower : lower + 1;
}

function parseInteger(value: string, description: string): number {
  if (!INTEGER_RE.test(value)) throw new ParseError(`bad ${description} ${JSON.stringify(value)}`);
  return Number(value);
}

function parsePitch(token: string): number {
  const match = PITCH_RE.exec(token);
  if (!match) throw new ParseError(`bad pitch ${JSON.stringify(token)}`);
  const letter = match[1].toUpperCase();
  const accidental = match[2];
  const octave = Number(match[3]);
  let semitone = NOTE_OFFSETS[letter];
  if (accidental === "#") semitone += 1;
  if (accidental === "b") semitone -= 1;
  const midi = (octave + 1) * 12 + semitone;
  if (midi < 0 || midi > 127) {
    throw new ParseError(`pitch ${JSON.stringify(token)} out of MIDI range`);
  }
  return midi;
}

export function parseDuration(token: string, ppq: number): number {
  // Revise extension: a host-inserted slice can split a tuplet at an exact tick.
  const exact = /^([1-9]\d*)ticks$/.exec(token);
  if (exact) {
    const ticks = Number(exact[1]);
    if (Number.isSafeInteger(ticks) && ticks <= 0x0fffffff) return ticks;
    throw new ParseError(`bad tick duration ${JSON.stringify(token)}`);
  }
  const match = DURATION_RE.exec(token);
  if (!match) throw new ParseError(`bad duration ${JSON.stringify(token)}`);
  let beats = DURATION_BASE[match[1]];
  if (match[2]) beats *= 1.5;
  if (match[3] !== undefined) {
    const tuplet = Number(match[3]);
    if (tuplet < 2) throw new ParseError(`bad tuplet in ${JSON.stringify(token)}`);
    beats *= (tuplet - 1) / tuplet;
  }
  return Math.max(1, roundHalfEven(beats * ppq));
}

interface NoteEvent {
  time: number;
  order: number;
  kind: "on" | "off";
  channel: number;
  note: number;
  velocity: number;
}

interface TrackBuffer {
  name: string;
  channel: number;
  program: number | null;
  volume: number | null;
  pan: number | null;
  cursor: number;
  events: NoteEvent[];
}

interface MidiMessage {
  tick: number;
  /** 0xFF for meta messages, otherwise a channel status byte. */
  status: number;
  /** Meta: [type, ...payload]. Channel: message data bytes. */
  data: number[];
}

interface ParsedScore {
  format: 0 | 1;
  ppq: number;
  tracks: MidiMessage[][];
}

function newTrack(name: string, channel: number): TrackBuffer {
  return {
    name,
    channel,
    program: null,
    volume: null,
    pan: null,
    cursor: 0,
    events: [],
  };
}

function splitTie(token: string): [string, boolean] {
  return token.endsWith("~") ? [token.slice(0, -1), true] : [token, false];
}

function consumeModifiers(
  tokens: string[],
  start: number,
  defaultVelocity: number,
): { velocity: number; tie: boolean; position: number } {
  let velocity = defaultVelocity;
  let tie = false;
  let position = start;
  while (position < tokens.length) {
    const token = tokens[position];
    const velocityMatch = VELOCITY_RE.exec(token);
    if (velocityMatch) {
      velocity = Number(velocityMatch[1]);
      position += 1;
      continue;
    }
    if (token === "~") {
      tie = true;
      position += 1;
      continue;
    }
    break;
  }
  return { velocity, tie, position };
}

function emitChord(
  track: TrackBuffer,
  pitches: number[],
  ticks: number,
  velocity: number,
  tie: boolean,
  tied: Map<number, Array<[number, number]>>,
  trackIndex: number,
): void {
  const start = track.cursor;
  const end = start + ticks;
  const previous = tied.get(trackIndex);
  tied.delete(trackIndex);

  for (const pitch of pitches) {
    let extended = false;
    if (previous?.some(([pitchValue]) => pitchValue === pitch)) {
      for (let index = track.events.length - 1; index >= 0; index -= 1) {
        const event = track.events[index];
        if (
          event.kind === "off" &&
          event.time === start &&
          event.note === pitch &&
          event.channel === track.channel
        ) {
          event.time = end;
          extended = true;
          break;
        }
      }
    }
    if (!extended) {
      track.events.push({
        time: start,
        order: track.events.length,
        kind: "on",
        channel: track.channel,
        note: pitch,
        velocity,
      });
      track.events.push({
        time: end,
        order: track.events.length,
        kind: "off",
        channel: track.channel,
        note: pitch,
        velocity: 0,
      });
    }
  }

  track.cursor = end;
  if (tie) tied.set(trackIndex, pitches.map((pitch) => [pitch, velocity]));
}

interface CompactEvent {
  rest: boolean;
  pitches: number[];
  ticks: number;
  velocity: number;
  tie: boolean;
}

/** Tokenize a compact track line without applying events to the track cursor. */
export function* parseCompactLine(line: string, ppq: number, defaultVelocity: number): Generator<CompactEvent> {
  const tokens = line.split(/\s+/).filter(Boolean);
  let position = 0;
  while (position < tokens.length) {
    const token = tokens[position++];
    const rest = token === "r" || token === "R";
    const chord = token.startsWith("(");
    let pitches: number[] = [];
    if (chord) {
      let fragment = token.slice(1);
      const parts: string[] = [];
      while (!fragment.endsWith(")")) {
        if (fragment) parts.push(fragment);
        if (position >= tokens.length) throw new ParseError("unterminated chord '('");
        fragment = tokens[position++];
      }
      if (fragment.length > 1) parts.push(fragment.slice(0, -1));
      pitches = parts.map(parsePitch);
    } else if (!rest) {
      pitches = [parsePitch(token)];
    }
    if (position >= tokens.length) {
      const label = chord ? "chord" : rest ? "rest" : `note ${JSON.stringify(token)}`;
      throw new ParseError(`${label} missing duration`);
    }
    const [duration, inlineTie] = splitTie(tokens[position++]);
    const ticks = parseDuration(duration, ppq);
    if (rest) {
      yield { rest, pitches, ticks, velocity: 0, tie: inlineTie };
      continue;
    }
    const modifiers = consumeModifiers(tokens, position, defaultVelocity);
    position = modifiers.position;
    yield { rest, pitches, ticks, velocity: modifiers.velocity, tie: inlineTie || modifiers.tie };
  }
}

export function bpmToMicroseconds(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm <= 0) throw new ParseError(`bad tempo ${JSON.stringify(bpm)}`);
  return roundHalfEven(60_000_000 / bpm);
}

const MAJOR_KEYS: Record<string, number> = {
  Cb: -7, Gb: -6, Db: -5, Ab: -4, Eb: -3, Bb: -2, F: -1,
  C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, "F#": 6, "C#": 7,
};
const MINOR_KEYS: Record<string, number> = {
  Abm: -7, Ebm: -6, Bbm: -5, Fm: -4, Cm: -3, Gm: -2, Dm: -1,
  Am: 0, Em: 1, Bm: 2, "F#m": 3, "C#m": 4, "G#m": 5, "D#m": 6, "A#m": 7,
};

export function parseKeySignature(value: string): { sf: number; minor: boolean } | null {
  if (Object.hasOwn(MAJOR_KEYS, value)) return { sf: MAJOR_KEYS[value], minor: false };
  if (Object.hasOwn(MINOR_KEYS, value)) return { sf: MINOR_KEYS[value], minor: true };
  return null;
}

function keySignatureName(sf: number, minor: boolean): string | null {
  const table = minor
    ? Object.entries(MINOR_KEYS)
    : Object.entries(MAJOR_KEYS);
  const found = table.find(([, value]) => value === sf);
  return found ? found[0] : null;
}

function createMeta(type: number, payload: number[] = []): { status: number; data: number[] } {
  return { status: 0xff, data: [type, ...payload] };
}

/** Conductor messages: always tempo and meter, optional key signature. */
function buildConductor(
  tempoBpm: number | null,
  timeSignature: [number, number] | null,
  keySignature: { sf: number; minor: boolean } | null,
): MidiMessage[] {
  const messages: MidiMessage[] = [];
  const tempo = bpmToMicroseconds(tempoBpm ?? 120);
  messages.push({
    tick: 0,
    ...createMeta(0x51, [(tempo >> 16) & 0xff, (tempo >> 8) & 0xff, tempo & 0xff]),
  });
  const [numerator, denominator] = timeSignature ?? [4, 4];
  const denominatorPower = denominator > 0 && (denominator & (denominator - 1)) === 0
    ? Math.log2(denominator)
    : 2;
  messages.push({
    tick: 0,
    ...createMeta(0x58, [numerator & 0xff, denominatorPower, 24, 8]),
  });
  if (keySignature) {
    const sf = keySignature.sf < 0 ? keySignature.sf + 256 : keySignature.sf;
    messages.push({
      tick: 0,
      ...createMeta(0x59, [sf, keySignature.minor ? 1 : 0]),
    });
  }
  messages.push({ tick: 0, ...createMeta(0x2f) });
  return messages;
}

function finalizeTrack(track: TrackBuffer): MidiMessage[] {
  const messages: MidiMessage[] = [];
  if (track.name) {
    messages.push({
      tick: 0,
      ...createMeta(0x03, Array.from(new TextEncoder().encode(track.name))),
    });
  }
  if (track.program !== null) {
    messages.push({ tick: 0, status: 0xc0 | track.channel, data: [track.program] });
  }
  if (track.volume !== null) {
    messages.push({
      tick: 0,
      status: 0xb0 | track.channel,
      data: [7, Math.max(0, Math.min(127, track.volume))],
    });
  }
  if (track.pan !== null) {
    messages.push({
      tick: 0,
      status: 0xb0 | track.channel,
      data: [10, Math.max(0, Math.min(127, track.pan))],
    });
  }

  const kindOrder: Record<NoteEvent["kind"], number> = { off: 0, on: 2 };
  const notes = [...track.events].sort((left, right) =>
    left.time - right.time ||
    kindOrder[left.kind] - kindOrder[right.kind] ||
    left.order - right.order,
  );
  for (const event of notes) {
    messages.push({
      tick: event.time,
      status: event.kind === "on" ? 0x90 | event.channel : 0x80 | event.channel,
      data: [event.note, event.kind === "on" ? event.velocity : 0],
    });
  }
  // Keep trailing rests, including tracks that are silent for the entire score.
  messages.push({ tick: track.cursor, ...createMeta(0x2f) });
  return messages;
}

function looksLikeLegacy(text: string): boolean {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    return /^(note_on|note_off|control_change|program_change|MetaMessage)\b/.test(line);
  }
  return false;
}

function parseLegacy(text: string): ParsedScore {
  const messages: MidiMessage[] = [];
  let tick = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const parts = line.split(/\s+/);
    const head = parts[0];
    if (!["note_on", "note_off", "control_change", "program_change", "MetaMessage"].includes(head)) {
      continue;
    }
    if (head === "MetaMessage") continue;

    const values = new Map<string, string>();
    try {
      for (const part of parts.slice(1)) {
        const separator = part.indexOf("=");
        if (separator < 0) throw new Error(`missing '=' in ${JSON.stringify(part)}`);
        values.set(part.slice(0, separator), part.slice(separator + 1));
      }
      const field = (name: string): number => {
        const value = values.get(name);
        if (value === undefined) throw new Error(`missing ${name}`);
        return parseInteger(value, name);
      };
      const channel = field("channel");
      const delta = field("time");
      if (channel < 0 || channel > 15) throw new Error(`channel ${channel} out of range`);
      if (delta < 0) throw new Error(`negative time ${delta}`);
      tick += delta;

      if (head === "note_on" || head === "note_off") {
        const note = field("note");
        const velocity = field("velocity");
        if (note < 0 || note > 127 || velocity < 0 || velocity > 127) {
          throw new Error("note or velocity out of range");
        }
        messages.push({
          tick,
          status: (head === "note_on" ? 0x90 : 0x80) | channel,
          data: [note, velocity],
        });
      } else if (head === "control_change") {
        const control = field("control");
        const value = field("value");
        if (control < 0 || control > 127 || value < 0 || value > 127) {
          throw new Error("controller or value out of range");
        }
        messages.push({ tick, status: 0xb0 | channel, data: [control, value] });
      } else {
        const program = field("program");
        if (program < 0 || program > 127) throw new Error(`program ${program} out of range`);
        messages.push({ tick, status: 0xc0 | channel, data: [program] });
      }
    } catch (error) {
      throw new ParseError(
        `bad legacy line ${JSON.stringify(line)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  messages.push({ tick, ...createMeta(0x2f) });
  return { format: 0, ppq: 480, tracks: [messages] };
}

function parseV2(text: string): ParsedScore {
  let ppq = 480;
  let tempoBpm: number | null = null;
  let timeSignature: [number, number] | null = null;
  let keySignature: { sf: number; minor: boolean } | null = null;
  let defaultVelocity = 80;

  const tracks: TrackBuffer[] = [];
  let current: TrackBuffer | null = null;
  const tied = new Map<number, Array<[number, number]>>();

  const newTrackBuffer = (name: string): TrackBuffer => {
    const track = newTrack(name, tracks.length % 16);
    tracks.push(track);
    return track;
  };

  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const lineNumber = index + 1;
    const leftTrimmed = raw.trimStart();
    if (!leftTrimmed || leftTrimmed.startsWith(";") || leftTrimmed.startsWith("#")) continue;

    const line = raw.split(/\s+[;#]/, 1)[0].trim();
    if (!line) continue;

    if (line.startsWith("@")) {
      const match = /^@(\S+)(?:\s+(.*))?$/.exec(line);
      if (!match) throw new ParseError("bad directive", lineNumber);
      const key = match[1].toLowerCase();
      const value = (match[2] ?? "").trim();

      try {
        switch (key) {
          case "ppq":
            ppq = parseInteger(value, "PPQ");
            if (ppq <= 0 || ppq > 0x7fff) throw new Error("PPQ out of range");
            break;
          case "tempo": {
            const tempo = Number(value);
            if (!Number.isFinite(tempo) || tempo <= 0) throw new Error(`bad tempo ${JSON.stringify(value)}`);
            tempoBpm = tempo;
            break;
          }
          case "time":
          case "timesig":
          case "time_signature": {
            const timeMatch = TIME_SIG_RE.exec(value);
            if (!timeMatch) throw new Error(`bad time signature ${JSON.stringify(value)}`);
            timeSignature = [Number(timeMatch[1]), Number(timeMatch[2])];
            break;
          }
          case "key": {
            const parsed = parseKeySignature(value);
            keySignature = parsed;
            break;
          }
          case "velocity":
            defaultVelocity = Math.max(0, Math.min(127, parseInteger(value, "velocity")));
            break;
          case "channel":
          case "program":
          case "volume":
          case "pan":
          case "name": {
            if (current === null) current = newTrackBuffer("");
            if (key === "channel") {
              const channel = parseInteger(value, "channel");
              if (channel < 0 || channel > 15) throw new Error(`channel ${channel} out of range`);
              current.channel = channel;
            } else if (key === "program") {
              if (INTEGER_RE.test(value)) {
                const program = Number(value);
                if (program < 0 || program > 127) throw new Error(`program ${program} out of range`);
                current.program = program;
              } else {
                const program = findProgram(value);
                if (program === null) throw new Error(`unknown instrument ${JSON.stringify(value)}`);
                current.program = program;
              }
            } else if (key === "volume") {
              current.volume = parseInteger(value, "volume");
            } else if (key === "pan") {
              current.pan = parseInteger(value, "pan");
            } else {
              current.name = value;
            }
            break;
          }
          default:
            throw new Error(`unknown directive @${key}`);
        }
      } catch (error) {
        if (error instanceof ParseError) throw new ParseError(error.message, lineNumber);
        throw new ParseError(error instanceof Error ? error.message : String(error), lineNumber);
      }
      continue;
    }

    if (line.startsWith("[") && line.endsWith("]")) {
      current = newTrackBuffer(line.slice(1, -1).trim());
      continue;
    }

    if (current === null) current = newTrackBuffer("Track 1");
    const activeTrack = current;
    try {
      const trackIndex = tracks.indexOf(activeTrack);
      for (const event of parseCompactLine(line, ppq, defaultVelocity)) {
        if (event.rest) activeTrack.cursor += event.ticks;
        else emitChord(activeTrack, event.pitches, event.ticks, Math.min(127, event.velocity), event.tie, tied, trackIndex);
      }
    } catch (error) {
      if (error instanceof ParseError && error.lineNumber !== undefined) throw error;
      throw new ParseError(error instanceof Error ? error.message : String(error), lineNumber);
    }
  }

  if (tracks.length === 0) throw new ParseError("no notes or tracks found");

  return {
    format: 1,
    ppq,
    tracks: [
      buildConductor(tempoBpm, timeSignature, keySignature),
      ...tracks.map(finalizeTrack),
    ],
  };
}

// ---------------------------------------------------------------------------
// Standard MIDI File writing
// ---------------------------------------------------------------------------

function encodeVariableLength(value: number): number[] {
  let remaining = Math.max(0, Math.floor(value));
  const bytes = [remaining & 0x7f];
  remaining = Math.floor(remaining / 128);
  while (remaining > 0) {
    bytes.unshift((remaining & 0x7f) | 0x80);
    remaining = Math.floor(remaining / 128);
  }
  return bytes;
}

function encodeTrack(messages: MidiMessage[]): number[] {
  const bytes: number[] = [];
  let previousTick = 0;
  for (const message of messages) {
    if (message.tick < previousTick) {
      throw new Error(`MIDI events out of order at tick ${message.tick}`);
    }
    bytes.push(...encodeVariableLength(message.tick - previousTick));
    previousTick = message.tick;
    if (message.status === 0xff) {
      const [type, ...payload] = message.data;
      bytes.push(0xff, type, ...encodeVariableLength(payload.length), ...payload);
    } else {
      bytes.push(message.status, ...message.data);
    }
  }
  return bytes;
}

function writeMidi(score: ParsedScore): Uint8Array {
  const trackBytes = score.tracks.map(encodeTrack);
  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06,
    (score.format >> 8) & 0xff, score.format & 0xff,
    (score.tracks.length >> 8) & 0xff, score.tracks.length & 0xff,
    (score.ppq >> 8) & 0xff, score.ppq & 0xff,
  ];
  const output = [...header];
  for (const bytes of trackBytes) {
    output.push(
      0x4d, 0x54, 0x72, 0x6b, // MTrk
      (bytes.length >>> 24) & 0xff,
      (bytes.length >>> 16) & 0xff,
      (bytes.length >>> 8) & 0xff,
      bytes.length & 0xff,
    );
    for (const byte of bytes) output.push(byte);
  }
  return Uint8Array.from(output);
}

/** Convert a compact or legacy score into a Standard MIDI File. */
export function textToMidi(score: string): Uint8Array {
  const parsed = looksLikeLegacy(score) ? parseLegacy(score) : parseV2(score);
  return writeMidi(parsed);
}

// ---------------------------------------------------------------------------
// Standard MIDI File reading
// ---------------------------------------------------------------------------

class ByteReader {
  private readonly bytes: Uint8Array;
  offset: number;
  readonly end: number;

  constructor(bytes: Uint8Array, offset = 0, end = bytes.length) {
    this.bytes = bytes;
    this.offset = offset;
    this.end = end;
  }

  get remaining(): number {
    return this.end - this.offset;
  }

  readUint8(): number {
    if (this.offset >= this.end) throw new Error("unexpected end of MIDI data");
    return this.bytes[this.offset++];
  }

  peekUint8(): number {
    if (this.offset >= this.end) throw new Error("unexpected end of MIDI data");
    return this.bytes[this.offset];
  }

  readUint16(): number {
    return (this.readUint8() << 8) | this.readUint8();
  }

  readUint32(): number {
    return (
      this.readUint8() * 0x1000000 +
      (this.readUint8() << 16) +
      (this.readUint8() << 8) +
      this.readUint8()
    );
  }

  readBytes(length: number): Uint8Array {
    if (length < 0 || this.offset + length > this.end) {
      throw new Error("unexpected end of MIDI data");
    }
    const result = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return result;
  }

  readVariableLength(): number {
    let value = 0;
    for (let count = 0; count < 4; count += 1) {
      const byte = this.readUint8();
      value = (value << 7) | (byte & 0x7f);
      if ((byte & 0x80) === 0) return value;
    }
    throw new Error("invalid variable-length quantity");
  }
}

interface ParsedEvent {
  tick: number;
  type: string;
  channel?: number;
  note?: number;
  velocity?: number;
  program?: number;
  control?: number;
  value?: number;
  tempo?: number;
  numerator?: number;
  denominator?: number;
  key?: number;
  scale?: number;
  text?: string;
}

interface ParsedMidi {
  format: number;
  ppq: number;
  tracks: ParsedEvent[][];
}

function parseMetaEvent(
  metaType: number,
  payload: Uint8Array,
  tick: number,
): ParsedEvent | null {
  if (metaType === 0x03) {
    return { tick, type: "trackName", text: new TextDecoder().decode(payload) };
  }
  if (metaType === 0x51 && payload.length >= 3) {
    return {
      tick,
      type: "setTempo",
      tempo: (payload[0] << 16) | (payload[1] << 8) | payload[2],
    };
  }
  if (metaType === 0x58 && payload.length >= 2) {
    return {
      tick,
      type: "timeSignature",
      numerator: payload[0],
      denominator: 2 ** payload[1],
    };
  }
  if (metaType === 0x59 && payload.length >= 2) {
    const key = payload[0] > 127 ? payload[0] - 256 : payload[0];
    return { tick, type: "keySignature", key, scale: payload[1] };
  }
  if (metaType === 0x2f) return { tick, type: "endOfTrack" };
  return null;
}

function parseTrack(bytes: Uint8Array, start: number, end: number): ParsedEvent[] {
  const reader = new ByteReader(bytes, start, end);
  const events: ParsedEvent[] = [];
  let tick = 0;
  let runningStatus = 0;

  while (reader.remaining > 0) {
    tick += reader.readVariableLength();
    let status: number;
    const next = reader.peekUint8();
    if (next & 0x80) {
      status = reader.readUint8();
      if (status < 0xf0) runningStatus = status;
    } else {
      if (!runningStatus) throw new Error("missing MIDI running status");
      status = runningStatus;
    }

    if (status === 0xff) {
      const metaType = reader.readUint8();
      const payload = reader.readBytes(reader.readVariableLength());
      const event = parseMetaEvent(metaType, payload, tick);
      if (event) events.push(event);
      if (metaType === 0x2f) break;
      continue;
    }

    if (status === 0xf0 || status === 0xf7) {
      reader.readBytes(reader.readVariableLength());
      continue;
    }

    if (status >= 0xf0) {
      const dataLength = status === 0xf2 ? 2 : status === 0xf1 || status === 0xf3 ? 1 : 0;
      reader.readBytes(dataLength);
      continue;
    }

    const type = status & 0xf0;
    const channel = status & 0x0f;
    const first = reader.readUint8();
    if (type === 0xc0 || type === 0xd0) {
      if (type === 0xc0) {
        events.push({ tick, type: "programChange", channel, program: first });
      } else {
        events.push({ tick, type: "channelAftertouch", channel, value: first });
      }
      continue;
    }

    const second = reader.readUint8();
    if (type === 0x80) {
      events.push({ tick, type: "noteOff", channel, note: first, velocity: second });
    } else if (type === 0x90) {
      events.push({ tick, type: "noteOn", channel, note: first, velocity: second });
    } else if (type === 0xb0) {
      events.push({ tick, type: "controlChange", channel, control: first, value: second });
    } else if (type === 0xa0) {
      events.push({ tick, type: "polyAftertouch", channel, note: first, velocity: second });
    } else if (type === 0xe0) {
      events.push({ tick, type: "pitchBend", channel, value: first | (second << 7) });
    }
  }

  return events;
}

export function readMidi(midi: Uint8Array): ParsedMidi {
  if (midi.length < 14) throw new Error("invalid MIDI file: too short");
  if (
    midi[0] !== 0x4d || midi[1] !== 0x54 || midi[2] !== 0x68 || midi[3] !== 0x64
  ) {
    throw new Error("invalid MIDI file: missing MThd header");
  }

  const reader = new ByteReader(midi);
  reader.readBytes(4);
  const headerLength = reader.readUint32();
  if (headerLength < 6 || reader.offset + headerLength > midi.length) {
    throw new Error("invalid MIDI file: bad header length");
  }
  const headerEnd = reader.offset + headerLength;
  const format = reader.readUint16();
  const trackCount = reader.readUint16();
  const division = reader.readUint16();
  if (division & 0x8000) throw new Error("invalid MIDI file: SMPTE timing is not supported");
  reader.offset = headerEnd;

  const tracks: ParsedEvent[][] = [];
  for (let index = 0; index < trackCount; index += 1) {
    if (reader.remaining < 8) throw new Error("invalid MIDI file: missing track chunk");
    const id = String.fromCharCode(
      reader.readUint8(), reader.readUint8(), reader.readUint8(), reader.readUint8(),
    );
    if (id !== "MTrk") throw new Error(`invalid MIDI file: expected MTrk, found ${JSON.stringify(id)}`);
    const length = reader.readUint32();
    if (length > reader.remaining) throw new Error("invalid MIDI file: truncated track");
    const start = reader.offset;
    const end = start + length;
    tracks.push(parseTrack(midi, start, end));
    reader.offset = end;
  }

  return { format, ppq: division, tracks };
}

// ---------------------------------------------------------------------------
// MIDI -> text formatting
// ---------------------------------------------------------------------------

const DURATION_NAMES: Array<[string, number]> = [
  ["w", 4], ["h.", 3], ["h", 2],
  ["q.", 1.5], ["q", 1],
  ["e.", 0.75], ["e", 0.5],
  ["s.", 0.375], ["s", 0.25],
  ["t", 0.125],
];

function ticksToDuration(ticks: number, ppq: number): string {
  if (ticks <= 0) return "t";
  const beats = ticks / ppq;
  let bestName = DURATION_NAMES[0][0];
  let bestDistance = Infinity;
  for (const [name, value] of DURATION_NAMES) {
    const distance = Math.abs(value - beats);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestName = name;
    }
  }
  return bestName;
}

const PITCH_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

function midiToPitch(note: number): string {
  return `${PITCH_NAMES[note % 12]}${Math.floor(note / 12) - 1}`;
}

interface DecodedNote {
  start: number;
  end: number;
  pitch: number;
  velocity: number;
}

function formatTempo(tempo: number): string {
  const bpm = 60_000_000 / tempo;
  const rounded = Math.round(bpm * 1000) / 1000;
  return String(rounded);
}

/** Convert Standard MIDI File bytes into a compact text score. */
export function midiToText(midi: Uint8Array): string {
  const parsed = readMidi(midi);
  const ppq = parsed.ppq;
  const lines: string[] = [];

  let tempo: number | null = null;
  let timeSignature: [number, number] | null = null;
  let keySignature: { sf: number; minor: boolean } | null = null;

  for (const track of parsed.tracks) {
    for (const event of track) {
      if (event.type === "setTempo" && tempo === null && event.tempo !== undefined) {
        tempo = event.tempo;
      } else if (event.type === "timeSignature" && timeSignature === null) {
        timeSignature = [event.numerator ?? 4, event.denominator ?? 4];
      } else if (event.type === "keySignature" && keySignature === null) {
        keySignature = { sf: event.key ?? 0, minor: event.scale === 1 };
      }
    }
  }

  if (tempo !== null) lines.push(`@tempo ${formatTempo(tempo)}`);
  if (timeSignature) lines.push(`@time ${timeSignature[0]}/${timeSignature[1]}`);
  if (keySignature) {
    const name = keySignatureName(keySignature.sf, keySignature.minor);
    if (name) lines.push(`@key ${name}`);
  }
  lines.push(`@ppq ${ppq}`, "");

  for (let trackIndex = 0; trackIndex < parsed.tracks.length; trackIndex += 1) {
    const events = parsed.tracks[trackIndex];
    let name = "";
    let channel = 0;
    let program: number | null = null;
    let volume: number | null = null;
    let pan: number | null = null;
    let lastTick = 0;
    const openNotes = new Map<string, DecodedNote[]>();
    const notes: DecodedNote[] = [];

    const closeNote = (key: string, tick: number): void => {
      const queue = openNotes.get(key);
      if (!queue?.length) return;
      const note = queue.shift() as DecodedNote;
      if (!queue.length) openNotes.delete(key);
      note.end = tick;
      notes.push(note);
    };

    for (const event of events) {
      const tick = event.tick;
      lastTick = tick;
      if (event.type === "trackName") {
        name = event.text ?? "";
      } else if (event.type === "programChange") {
        program = event.program ?? null;
        channel = event.channel ?? channel;
      } else if (event.type === "controlChange") {
        channel = event.channel ?? channel;
        if (event.control === 7) volume = event.value ?? null;
        else if (event.control === 10) pan = event.value ?? null;
      } else if (event.type === "noteOn" && (event.velocity ?? 0) > 0) {
        channel = event.channel ?? channel;
        const key = `${channel}:${event.note}`;
        const queue = openNotes.get(key) ?? [];
        queue.push({
          start: tick,
          end: tick,
          pitch: event.note ?? 0,
          velocity: event.velocity ?? 0,
        });
        openNotes.set(key, queue);
      } else if (
        event.type === "noteOff" ||
        (event.type === "noteOn" && (event.velocity ?? 0) === 0)
      ) {
        closeNote(`${event.channel ?? channel}:${event.note}`, tick);
      }
    }

    for (const queue of openNotes.values()) {
      for (const note of queue) {
        note.end = Math.max(note.start, lastTick);
        notes.push(note);
      }
    }

    if (notes.length === 0) continue;

    lines.push(`[${name || `Track ${trackIndex}`}]`);
    lines.push(`@channel ${channel}`);
    if (program !== null) lines.push(`@program ${program}     ; ${programName(program)}`);
    if (volume !== null) lines.push(`@volume ${volume}`);
    if (pan !== null) lines.push(`@pan ${pan}`);

    notes.sort((left, right) => left.start - right.start || left.pitch - right.pitch);

    const tokens: string[] = [];
    let cursor = 0;
    let index = 0;
    while (index < notes.length) {
      const start = notes[index].start;
      if (start > cursor) tokens.push(`r ${ticksToDuration(start - cursor, ppq)}`);

      const chord: DecodedNote[] = [];
      while (index < notes.length && notes[index].start === start) {
        chord.push(notes[index]);
        index += 1;
      }

      const durationTicks = Math.max(0, Math.min(...chord.map((note) => note.end - note.start)));
      const duration = ticksToDuration(durationTicks, ppq);
      const averageVelocity = Math.floor(
        chord.reduce((sum, note) => sum + note.velocity, 0) / chord.length,
      );
      const velocity = averageVelocity !== 80 ? ` v${averageVelocity}` : "";
      if (chord.length === 1) {
        tokens.push(`${midiToPitch(chord[0].pitch)} ${duration}${velocity}`);
      } else {
        const pitches = chord.map((note) => midiToPitch(note.pitch)).join(" ");
        tokens.push(`(${pitches}) ${duration}${velocity}`);
      }
      cursor = start + durationTicks;
    }

    for (let offset = 0; offset < tokens.length; offset += 6) {
      lines.push(`  ${tokens.slice(offset, offset + 6).join("  ")}`);
    }
    lines.push("");
  }

  return `${lines.join("\n").replace(/\s+$/, "")}\n`;
}
