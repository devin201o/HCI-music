export interface MoodFrame {
  time_seconds: number;
  valence: number;
  arousal: number;
  tension: number;
  description?: string;
  musical_evidence?: string;
  uncertain_axes?: string[];
}
export interface MoodTrajectory {
  duration_seconds: number;
  keyframes: MoodFrame[];
  summary?: string;
  limitations?: string[];
}

const record = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const inRange = (x: unknown, lo: number, hi: number): x is number =>
  typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
const strings = (x: unknown) => Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : undefined;

export function parseTrajectory(input: unknown): MoodTrajectory {
  if (!record(input) || !inRange(input.duration_seconds, 0, 3600) || !input.duration_seconds)
    throw new Error('Expected duration_seconds greater than 0 and at most 3600 (timeline limit).');
  const duration_seconds = input.duration_seconds;
  if (!Array.isArray(input.keyframes) || !input.keyframes.length)
    throw new Error('Expected a nonempty keyframes array.');
  let previous = -1;
  const keyframes = input.keyframes.map((f: unknown, i: number): MoodFrame => {
    const at = `Keyframe ${i + 1}`;
    if (!record(f) || !inRange(f.time_seconds, 0, duration_seconds) || f.time_seconds <= previous)
      throw new Error(`${at}: timestamps must be increasing and within the duration.`);
    if (!inRange(f.valence, -1, 1) || !inRange(f.arousal, -1, 1) || !inRange(f.tension, 0, 1))
      throw new Error(`${at}: expected valence/arousal in [-1, 1] and tension in [0, 1].`);
    previous = f.time_seconds;
    return { time_seconds: previous, valence: f.valence, arousal: f.arousal, tension: f.tension,
      description: typeof f.description === 'string' ? f.description : undefined,
      musical_evidence: typeof f.musical_evidence === 'string' ? f.musical_evidence : undefined,
      uncertain_axes: strings(f.uncertain_axes) };
  });
  return { duration_seconds, keyframes, summary: typeof input.summary === 'string' ? input.summary : undefined,
    limitations: strings(input.limitations) };
}

/** Read the reference records directly from a PhraseSlice score; no MIDI parser is needed in the UI. */
export function parsePhraseSliceTrajectory(source: string): MoodTrajectory {
  let header: Record<string, unknown> | undefined;
  const keyframes: unknown[] = [];
  for (const [i, line] of source.split(/\r?\n/).entries()) {
    const match = /^(?:;\s*#\s*)?@(trajectory|frame)(?:\s+|$)(.*)$/.exec(line.trim());
    if (!match) continue;
    const [, kind, payload] = match;
    let data: unknown;
    try { data = JSON.parse(payload); }
    catch { throw new Error(`Line ${i + 1}: invalid @${kind} record.`); }
    if (!record(data)) throw new Error(`Line ${i + 1}: expected an @${kind} object.`);
    if (kind === 'trajectory') {
      if (header) throw new Error(`Line ${i + 1}: duplicate @trajectory.`);
      header = data;
    } else {
      if (!header) throw new Error(`Line ${i + 1}: @frame requires a preceding @trajectory.`);
      keyframes.push(data);
    }
  }
  if (!header) throw new Error('The PhraseSlice score is missing @trajectory.');
  return parseTrajectory({ ...header, keyframes });
}
