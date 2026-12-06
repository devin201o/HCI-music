import { TICKS_PER_SECOND, type EditRequest, type RevisionMoodSpan } from '../model/revise';
import { BadLlmReply, outputText, structuredLlm, type LlmEnv } from './structuredLlm';

export interface ScoreContext {
  ppq: number;
  bpm: number;
  lengthTicks: number;
  tracks: { id: string }[];
}

export class InvalidPatch extends Error {}

const SYSTEM = `You are a film-score editor. Rewrite only the selected part of the current composition for the target mood. You are editing a take, not composing a new score. Keep its instrumentation, sense of phrasing, and important cue onsets; make the smallest audible change that serves the request. Don't equate more tension with more volume: use spacing, register, articulation, syncopation, dissonance or harmonic withholding as appropriate. Account for unchanged parts when making musical choices.
Mood: valence -1 dark to +1 bright; arousal -1 subdued to +1 energized; tension 0 resolved to 1 unsettled. The reference cues describe the existing intent, not new instructions.
Track arrays list [onsetTicks, durationTicks, velocity, pitches], with onsets relative to the edit start. before/after/crossing are read-only. 'reserved' lists half-open relative tick intervals on that track; your body must contain rests across those intervals (or omit that track). An attack exactly at the edit end belongs to the next passage. Empty tracks may stay silent. On channel-9 drums retain existing pitch conventions.
Return an object with a tracks array of {id, body}. Use exact track IDs, listing only tracks you actually change. Each body starts at relative tick 0 and replaces the complete editable material on that track. Write compact notation only: C4 q v72, (C4 Eb4 G4) e v65, r s, C4 q~ C4 q. At 480 PPQ durations are w=1920 h=960 q=480 e=240 s=120 t=60. Dots multiply by 1.5 (q.=720, e.=360); q3=320 (triplet). Use rests for all silence, including trailing silence. Velocity is 1–127, default 80. No headers, comments or directives. Calculate the exact total of each body before replying; it must equal lengthTicks. Return JSON only.`;

const JOINT = `Also return a mood string: one shared V/A/T lane for the whole ensemble after your edit, including unchanged tracks. Predict the mood the resulting music will express, not the mood it induces, and do not just echo the target. Use parent_mood to calibrate; it describes the old take, not your result. Mark musically meaningful changes, not every attack. A steady passage can have one point.
The mood lane has its own cursor. Start with a line 'vat -0.15 -0.30 0.45' (valence, arousal, tension in that order, up to two decimals) at tick 0. To add each next point, write a line 'advance h e' (one or more durations, no pitches), then another vat line. Use w h q e s t, optionally with '.' for dotted or '3' for triplet. Do not write timestamps, comments or a trailing advance. Points are interpolated and the final point holds through the edit end. Every point must land strictly before lengthTicks. The full reply has two keys: tracks and mood.`;

type JointContext = { parentMood: unknown };

export function buildEditPrompt(intent: EditRequest, score: ScoreContext, reference: unknown, repair?: string, joint?: JointContext) {
  return [
    { role: 'system', content: joint ? `${SYSTEM}\n${JOINT}` : SYSTEM },
    { role: 'user', content: JSON.stringify({ target: intent.target, reference, score, ...(joint ? { parent_mood: joint.parentMood } : {}), ...(repair ? {
      repair: `The previous proposal was rejected: ${repair}. Recompute and return a complete valid replacement.`,
    } : {}) }) },
  ];
}

export function readEditReply(reply: unknown, ids: string[]): Record<string, string> {
  return readPatchReply(reply, ids).tracks;
}

function readPatchReply(reply: unknown, ids: string[], joint = false) {
  const content = outputText(reply);
  if (typeof content !== 'string' || content.length > 40_000) throw new InvalidPatch('The agent gave no usable JSON patch.');
  let raw: { tracks?: unknown; mood?: unknown };
  try { raw = JSON.parse(content); }
  catch { throw new InvalidPatch('Return one JSON object, without a code fence.'); }
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== (joint ? 2 : 1) || !Array.isArray(raw.tracks)
    || !raw.tracks.length || raw.tracks.length > ids.length) {
    throw new InvalidPatch('List one or more changed tracks.');
  }
  const result = new Map<string, string>();
  for (const entry of raw.tracks) {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).length !== 2
      || !ids.includes(entry.id) || result.has(entry.id) || typeof entry.body !== 'string'
      || !entry.body.trim() || entry.body.length > 8_000) {
      throw new InvalidPatch('Use a distinct known track ID and a compact body for each entry.');
    }
    result.set(entry.id, entry.body);
  }
  return { tracks: Object.fromEntries(result), mood: raw.mood };
}

const beats: Record<string, number> = { w: 4, h: 2, q: 1, e: 0.5, s: 0.25, t: 0.125 };

function readMoodLane(text: unknown, ppq: number, { startTick, endTick }: EditRequest): RevisionMoodSpan {
  if (typeof text !== 'string' || !text.trim() || text.length > 8_000) throw new InvalidPatch('Return a nonempty mood lane.');
  const lines = text.trim().split(/\r?\n/).filter((line) => line.trim());
  if (lines.length > 255 || lines.length % 2 === 0) {
    throw new InvalidPatch('Mood must alternate vat and advance lines, ending with vat (at most 128 points).');
  }
  let cursor = startTick;
  const keyframes: RevisionMoodSpan['keyframes'] = [];
  for (const [i, line] of lines.entries()) {
    const [kind, ...args] = line.trim().split(/\s+/);
    if (i % 2 === 1) {
      if (kind !== 'advance' || !args.length) throw new InvalidPatch('Use advance plus musical durations between vat lines.');
      for (const token of args) {
        const match = /^([whqest])([.3]?)$/.exec(token);
        if (!match) throw new InvalidPatch(`Invalid mood duration: ${token.slice(0, 32)}.`);
        cursor += Math.round(ppq * beats[match[1]] * (match[2] === '.' ? 1.5 : match[2] === '3' ? 2 / 3 : 1));
      }
      if (cursor >= endTick) throw new InvalidPatch(`Mood point at relative tick ${cursor - startTick} must be before ${endTick - startTick}.`);
      continue;
    }
    const [valence, arousal, tension] = args.map(Number);
    if (kind !== 'vat' || args.length !== 3 || args.some((v) => !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v))
      || Math.abs(valence) > 1 || Math.abs(arousal) > 1 || tension < 0 || tension > 1) {
      throw new InvalidPatch('Use vat <valence -1..1> <arousal -1..1> <tension 0..1>.');
    }
    keyframes.push({ time_seconds: cursor / TICKS_PER_SECOND, valence, arousal, tension });
  }
  return { source: 'predicted', startTick, endTick, keyframes };
}

export async function proposeEdit(env: LlmEnv, intent: EditRequest, score: ScoreContext, reference: unknown,
  signal: AbortSignal, log: (event: string, data: object) => Promise<void>, repair?: string, joint?: JointContext) {
  const ids = score.tracks.map((track) => track.id);
  const properties = { tracks: {
    type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'body'], properties: {
      id: { type: 'string', enum: ids }, body: { type: 'string' },
    } },
  }, ...(joint ? { mood: { type: 'string' } } : {}) };
  const schema = { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
  try {
    const reply = await structuredLlm(env, buildEditPrompt(intent, score, reference, repair, joint), joint ? 'score_and_mood' : 'score_patch',
      schema, { signal, timeout: 55_000, log });
    const { tracks, mood } = readPatchReply(reply, ids, !!joint);
    return { tracks, prediction: joint ? readMoodLane(mood, score.ppq, intent) : undefined };
  } catch (err) {
    if (err instanceof BadLlmReply) throw new InvalidPatch(err.message);
    throw err;
  }
}
