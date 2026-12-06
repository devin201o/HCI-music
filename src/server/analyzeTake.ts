import { createHash } from 'node:crypto';
import { TICKS_PER_SECOND, type RevisionMoodSpan } from '../model/revise';
import { parseTrajectory, type MoodFrame, type MoodTrajectory } from '../model/trajectory';
import type { ScoreContext } from './reviseAgent';
import { outputText, structuredLlm, type LlmEnv } from './structuredLlm';

export const CONTEXT_SECONDS = 6;
const axes = ['valence', 'arousal', 'tension'] as const;
const seconds = (tick: number) => tick / TICKS_PER_SECOND;
type Bounds = Pick<RevisionMoodSpan, 'startTick' | 'endTick'>;

export function sampleMoodFrame(frames: MoodFrame[], time: number): MoodFrame {
  const index = frames.findIndex((frame) => frame.time_seconds >= time);
  const first = frames[0], last = frames.at(-1)!;
  const edge = index === 0 ? first : index < 0 ? last : frames[index];
  if (edge.time_seconds === time) return edge;
  const prev = index > 0 ? frames[index - 1] : edge;
  const fraction = prev === edge ? 0 : (time - prev.time_seconds) / (edge.time_seconds - prev.time_seconds);
  const value = (axis: typeof axes[number]) => Math.round((prev[axis] + (edge[axis] - prev[axis]) * fraction) * 100) / 100;
  return { time_seconds: time, valence: value('valence'), arousal: value('arousal'), tension: value('tension'),
    description: 'Sampled from the existing curve; not a new assessment.' };
}

/** Demonstrations come from the effective parent curve, not from masked originals or target paints. */
export function surroundingMood(reference: MoodTrajectory, assessments: readonly RevisionMoodSpan[], from: number, to: number) {
  if (from >= to) return [];
  const boundaries = [...new Set([from, to, ...assessments.flatMap((span) => [seconds(span.startTick), seconds(span.endTick)])
    .filter((s) => s > from && s < to)])].sort((a, b) => a - b);
  return boundaries.slice(0, -1).map((start, i) => {
    const end = boundaries[i + 1];
    const span = [...assessments].reverse().find((s) => seconds(s.startTick) <= start && start < seconds(s.endTick));
    const frames = span?.keyframes ?? reference.keyframes;
    return { start_seconds: start, end_seconds_exclusive: end, source: span ? `${span.source} take` : 'original reference',
      keyframes: [sampleMoodFrame(frames, start), ...frames.filter((f) => f.time_seconds > start && f.time_seconds < end)],
      end_left_limit: sampleMoodFrame(frames, end) };
  });
}

const fields = {
  time_seconds: { type: 'number' }, valence: { type: 'number' }, arousal: { type: 'number' }, tension: { type: 'number' },
  description: { type: 'string' }, musical_evidence: { type: 'string' },
  uncertain_axes: { type: 'array', items: { type: 'string', enum: axes } },
};
const schema = { type: 'object', required: ['keyframes', 'limitations'], additionalProperties: false, properties: {
  keyframes: { type: 'array', items: { type: 'object', required: Object.keys(fields), additionalProperties: false, properties: fields } },
  limitations: { type: 'array', items: { type: 'string' } },
} };
const INSTRUCTIONS = `Assess the emotions expressed by the rendered music, not the feelings it induces. Listen to the WAV and use the revised score as supporting evidence. Absolute score time equals clip time plus audio_origin_seconds. Score note groups are [onset ticks relative to edit start, duration ticks, velocity, pitches]; 960 ticks = 1 second.
Prior assessments on either side are worked examples for calibrating the three axes in this score. They belong to the current parent take. Do not copy them into the edit, assume their evidence is audible, or force a smooth join. Do not generate or change music. Describe discrepancies between audible and symbolic evidence in limitations.
Valence [-1,1] is expressed positivity, not how enjoyable the passage is. Arousal [-1,1] is activation, not simply loudness or tempo. Tension [0,1] is unsettledness or anticipation, independent of valence and arousal. Return only increasing keyframes in [edit_start_seconds, edit_end_seconds_exclusive). Include the exact start, every 3 seconds from that start, and additional significant changes between them. Never put a keyframe at the exclusive end. Use at most two decimals for mood values. Give concise observable evidence and name uncertain axes. Do not treat your estimates as human ratings.`;

export function parseAssessment(input: unknown, bounds: Bounds): RevisionMoodSpan {
  const start = seconds(bounds.startTick), end = seconds(bounds.endTick);
  if (!input || typeof input !== 'object') throw new Error('Expected a mood assessment object.');
  const data = input as { keyframes?: unknown; limitations?: unknown };
  if (!Array.isArray(data.keyframes) || data.keyframes.length > 128) throw new Error('Expected at most 128 mood keyframes.');
  if (!Array.isArray(data.limitations) || data.limitations.some((x) => typeof x !== 'string')) throw new Error('Expected an array of limitations.');
  const { keyframes, limitations } = parseTrajectory({ ...data, duration_seconds: end });
  if (keyframes[0].time_seconds !== start || keyframes.at(-1)!.time_seconds >= end) {
    throw new Error(`Assessment must start at ${start} s and keep all keyframes before ${end} s.`);
  }
  for (let t = start; t < end; t += 3) {
    if (!keyframes.some((f) => f.time_seconds === t)) throw new Error(`Missing required keyframe at ${t} s.`);
  }
  for (const frame of keyframes) {
    if (!frame.description || !frame.musical_evidence || !frame.uncertain_axes
      || frame.uncertain_axes.some((axis) => !axes.some((known) => known === axis))) {
      throw new Error('Each keyframe needs a description, musical evidence, and valid uncertainty axes.');
    }
    for (const axis of axes) frame[axis] = Math.round(frame[axis] * 100) / 100;
  }
  return { source: 'assessed', startTick: bounds.startTick, endTick: bounds.endTick, keyframes, limitations };
}

export async function analyzeTake(env: LlmEnv, bounds: Bounds, score: ScoreContext, wav: Buffer,
  neighbors: { audioOrigin: number; audioEnd: number; before: unknown; after: unknown },
  signal: AbortSignal, log: (event: string, data: object) => Promise<void>) {
  const prompt = `${INSTRUCTIONS}\n\n${JSON.stringify({ audio_origin_seconds: neighbors.audioOrigin, audio_end_seconds: neighbors.audioEnd,
    edit_start_seconds: seconds(bounds.startTick), edit_end_seconds_exclusive: seconds(bounds.endTick),
    before: neighbors.before, after: neighbors.after, score })}`;
  const result = await structuredLlm(env, [{ role: 'user', content: [{ type: 'text', text: prompt },
    { type: 'input_audio', input_audio: { data: wav.toString('base64'), format: 'wav' } }] }], 'assessed_trajectory', schema,
  { signal, timeout: 95_000, log, reasoning: 'low', media: { bytes: wav.length, sha256: createHash('sha256').update(wav).digest('hex') } });
  const answer = outputText(result);
  if (typeof answer !== 'string' || !answer || answer.length > 120_000) throw new Error('Gemini did not return a usable assessment.');
  return parseAssessment(JSON.parse(answer), bounds);
}
