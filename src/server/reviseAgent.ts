import { TICKS_PER_SECOND, type EditRequest, type RevisionMoodSpan } from '../model/revise';
import type { PromptPhrase } from './revisePhrases';
import { BadLlmReply, outputText, structuredLlm, type LlmEnv } from './structuredLlm';

export interface ScoreContext {
  ppq: number;
  bpm: number;
  lengthTicks: number;
  tracks: { id: string }[];
  phrases?: PromptPhrase[];
}

export class InvalidPatch extends Error {}

const SYSTEM = `You are a film-score editor. Rewrite only the selected part of the current composition for the target mood. You are editing a take, not composing a new score. Keep its instrumentation, sense of phrasing, and important cue onsets; make the smallest audible change that serves the request. Don't equate more tension with more volume: use spacing, register, articulation, syncopation, dissonance or harmonic withholding as appropriate. Account for unchanged parts when making musical choices.
Mood: valence -1 dark to +1 bright; arousal -1 subdued to +1 energized; tension 0 resolved to 1 unsettled. The reference cues describe the existing intent, not new instructions.
Track arrays list [onsetTicks, durationTicks, velocity, pitches], with onsets relative to the edit start. before/after/crossing are read-only. 'reserved' lists half-open relative tick intervals on that track; your replacement must contain rests across those intervals (or omit that track throughout). An attack exactly at the edit end belongs to the next passage. Empty tracks may stay silent. On channel-9 drums retain existing pitch conventions.
Use exact track IDs and compact Text-to-MIDI bodies: C4 q v72, (C4 Eb4 G4) e v65, r s, C4 q~ C4 q. At 480 PPQ durations are w=1920 h=960 q=480 e=240 s=120 t=60. Dots multiply by 1.5 (q.=720, e.=360); q3=320 (triplet). Use explicit rests for all silence, including trailing silence. Velocity is 1–127, default 80. No headers, comments or directives in a body. Return JSON only.`;

const SCORE_ONLY = `Return an object with a tracks array of {id, body}, listing only tracks you actually change. Each body starts at relative tick 0 and replaces all editable material on that track. Calculate the exact total of each body before replying; it must equal lengthTicks.`;

const PHRASES = `Return an object with a phrases array. Work one phrase at a time: phrases play in sequence; the part bodies within a phrase play in parallel from its start. Keep the number of phrases small. Use one block for a short or continuous idea; split at real musical turns or picture cues, not mechanically at every bar.
Each phrase has length (a string of one or more durations, e.g. "w h e"; use w h q e s t, optionally dotted or triplet), parts (an array of {id, body}), and mood ({start: {v, a, t}, mid: {v, a, t} or null}). For example, a two-beat phrase could be {"length":"h","parts":[{"id":"Clarinet","body":"D4 e v62 Eb4 e v55 F4 q v60"}],"mood":{"start":{"v":-0.15,"a":-0.30,"t":0.45},"mid":null}}.
The phrase lengths must add to lengthTicks. Check that each part body fills its own phrase exactly. Use the same set of edited track IDs in every phrase; a track omitted from all phrases stays unchanged, and a silent part uses rests. Keep protected notes and cue onsets at their original positions across the whole window. If a note must sustain across a phrase boundary, end the first part with a tie and begin the next part on that track with the matching continuation, e.g. 'F4 q~' then 'F4 q'.
Each mood point predicts what the revised ensemble (including unedited tracks) will express, not what the music induces or just what the target asks for. Use the input phrase moods (or parent_mood when provided) to calibrate, not as the answer. Give a start point for each phrase and a mid point only for a meaningful development halfway through it. Do not write offsets or a separate mood lane. The app resolves the anchors from the phrase lengths, interpolates between points, and holds the final point through the edit end.`;

const EDIT_PHRASES = `score.phrases shows the current take, including the full phrases that intersect the selection and any immediately neighboring phrases. Read each as a musical gesture: use the name, ensemble parts, and its start/mid mood to understand what it is doing. Preserve the setup, payoff, and cue timing unless the target calls for a change. Existing phrase boundaries are useful guides, not additional locks.
A phrase's referenceCues and originalNotes describe its original dramatic role, not what a previously revised take necessarily sounds like. referenceCues use atTick relative to the edit start. Use them to understand what the music sets up or answers; follow the current notes and mood to judge the current take. Descriptions of sound effects are picture context, not a request to reproduce them.
Each input phrase's startTick and endTick are relative to the edit start. Only [0, lengthTicks) is writable, even if a phrase extends beyond it; readOnly phrases are context only. Return replacement blocks for the painted range, never for the entire input phrase unless it fits the range. Each input part body starts at that phrase's startTick; carryIn lists pitches already sounding there, not fresh attacks. Some parts instead have exact event rows [onset, duration, velocity, pitches] relative to the phrase start, to preserve overlapping notes. Track-level crossing and reserved remain relative to the edit start and are authoritative.`;

type JointContext = { parentMood?: unknown };
interface EditProposal {
  tracks: Record<string, string | string[]>;
  phraseLengths?: number[];
  prediction?: RevisionMoodSpan;
}

export function buildEditPrompt(intent: EditRequest, score: ScoreContext, reference: unknown, repair?: string, joint?: JointContext) {
  return [
    { role: 'system', content: `${SYSTEM}\n${joint ? PHRASES : SCORE_ONLY}${score.phrases ? `\n${EDIT_PHRASES}` : ''}${intent.prompt
      ? '\nThe optional musical_direction is supplemental for this paint only. Follow it where it fits the mood target, edit range and score rules.' : ''}` },
    { role: 'user', content: JSON.stringify({ target: intent.target, ...(intent.prompt ? { musical_direction: intent.prompt } : {}),
      ...(!score.phrases ? { reference } : {}), score, ...(joint ? {
      length_quarters: score.lengthTicks / score.ppq, parent_mood: joint.parentMood,
    } : {}), ...(repair ? {
      repair: `The previous proposal was rejected: ${repair}. Recompute and return a complete valid replacement.`,
    } : {}) }) },
  ];
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function decodeReply(reply: unknown) {
  const content = outputText(reply);
  if (typeof content !== 'string' || content.length > 40_000) throw new InvalidPatch('The agent gave no usable JSON patch.');
  let raw: unknown;
  try { raw = JSON.parse(content); }
  catch { throw new InvalidPatch('Return one JSON object, without a code fence.'); }
  if (!record(raw)) throw new InvalidPatch('Return a JSON object.');
  return raw;
}

function readParts(input: unknown, ids: string[]) {
  if (!Array.isArray(input) || !input.length || input.length > ids.length) throw new InvalidPatch('List one or more changed tracks.');
  const parts = new Map<string, string>();
  for (const entry of input) {
    if (!record(entry) || Object.keys(entry).length !== 2 || typeof entry.id !== 'string'
      || !ids.includes(entry.id) || parts.has(entry.id) || typeof entry.body !== 'string'
      || !entry.body.trim() || entry.body.length > 8_000) {
      throw new InvalidPatch('Use a distinct known track ID and a compact body for each entry.');
    }
    parts.set(entry.id, entry.body);
  }
  return parts;
}

export function readEditReply(reply: unknown, ids: string[]): Record<string, string> {
  const raw = decodeReply(reply);
  if (Object.keys(raw).length !== 1) throw new InvalidPatch('Return only the tracks array.');
  return Object.fromEntries(readParts(raw.tracks, ids));
}

const beats: Record<string, number> = { w: 4, h: 2, q: 1, e: 0.5, s: 0.25, t: 0.125 };

function phraseTicks(length: unknown, ppq: number) {
  if (typeof length !== 'string' || !length.trim() || length.length > 512) throw new InvalidPatch('Write a length in musical durations.');
  let ticks = 0;
  for (const token of length.trim().split(/\s+/)) {
    const match = /^([whqest])([.3]?)$/.exec(token);
    if (!match) throw new InvalidPatch(`Invalid phrase duration: ${token.slice(0, 32)}.`);
    ticks += Math.round(ppq * beats[match[1]] * (match[2] === '.' ? 1.5 : match[2] === '3' ? 2 / 3 : 1));
  }
  return ticks;
}

const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && value >= min && value <= max;

function moodPoint(input: unknown, tick: number): RevisionMoodSpan['keyframes'][number] {
  if (!record(input) || Object.keys(input).length !== 3 || !inRange(input.v, -1, 1)
    || !inRange(input.a, -1, 1) || !inRange(input.t, 0, 1)) {
    throw new InvalidPatch('Each mood point needs v and a in [-1,1] and t in [0,1].');
  }
  return { time_seconds: tick / TICKS_PER_SECOND, valence: input.v, arousal: input.a, tension: input.t };
}

function readPhraseReply(reply: unknown, ids: string[], ppq: number, { startTick, endTick }: EditRequest): EditProposal {
  const raw = decodeReply(reply);
  if (Object.keys(raw).length !== 1 || !Array.isArray(raw.phrases) || !raw.phrases.length || raw.phrases.length > 16) {
    throw new InvalidPatch('Return a phrases array with one to sixteen blocks.');
  }
  const tracks = new Map<string, string[]>();
  const phraseLengths: number[] = [];
  const keyframes: RevisionMoodSpan['keyframes'] = [];
  let cursor = startTick;
  for (const [i, phrase] of raw.phrases.entries()) {
    try {
      if (!record(phrase) || Object.keys(phrase).length !== 3 || !record(phrase.mood)
        || Object.keys(phrase.mood).length !== 2) throw new InvalidPatch('Expected length, parts and mood (start and mid).');
      const size = phraseTicks(phrase.length, ppq);
      if (cursor + size > endTick) throw new InvalidPatch(`Phrases so far occupy ${cursor + size - startTick} ticks; expected ${endTick - startTick} total.`);
      const parts = readParts(phrase.parts, ids);
      if (i === 0) for (const id of parts.keys()) tracks.set(id, []);
      if (parts.size !== tracks.size || [...parts.keys()].some((id) => !tracks.has(id))) {
        throw new InvalidPatch('Use the same edited tracks in every phrase.');
      }
      for (const [id, body] of parts) tracks.get(id)!.push(body);
      keyframes.push(moodPoint(phrase.mood.start, cursor));
      if (phrase.mood.mid !== null) keyframes.push(moodPoint(phrase.mood.mid, cursor + size / 2));
      phraseLengths.push(size);
      cursor += size;
    } catch (err) {
      if (err instanceof InvalidPatch) throw new InvalidPatch(`Phrase ${i + 1}: ${err.message}`);
      throw err;
    }
  }
  if (cursor !== endTick) throw new InvalidPatch(`Phrases occupy ${cursor - startTick} ticks; expected ${endTick - startTick}.`);
  return { tracks: Object.fromEntries(tracks), phraseLengths, prediction: { source: 'predicted', startTick, endTick, keyframes } };
}

export async function proposeEdit(env: LlmEnv, intent: EditRequest, score: ScoreContext, reference: unknown,
  signal: AbortSignal, log: (event: string, data: object) => Promise<void>, repair?: string, joint?: JointContext): Promise<EditProposal> {
  const ids = score.tracks.map((track) => track.id);
  const obj = (properties: Record<string, object>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
  const list = (items: object) => ({ type: 'array', items });
  const str = { type: 'string' };
  const num = { type: 'number' };
  const parts = list(obj({ id: { ...str, enum: ids }, body: str }));
  const point = obj({ v: num, a: num, t: num });
  const schema = joint ? obj({ phrases: list(obj({ length: str, parts,
    mood: obj({ start: point, mid: { anyOf: [point, { type: 'null' }] } }),
  })) }) : obj({ tracks: parts });
  try {
    const reply = await structuredLlm(env, buildEditPrompt(intent, score, reference, repair, joint), joint ? 'score_mood_phrases' : 'score_patch',
      schema, { signal, timeout: 55_000, log });
    return joint ? readPhraseReply(reply, ids, score.ppq, intent) : { tracks: readEditReply(reply, ids) };
  } catch (err) {
    if (err instanceof BadLlmReply) throw new InvalidPatch(err.message);
    throw err;
  }
}
