/**
 * Ask an LLM where a typed mood (a word or a short phrase) sits in the mood space. Runs on the dev
 * server only (vite.config.ts), so the API key never reaches the browser. Works with any
 * OpenAI-compatible chat-completions API: OpenAI or OpenRouter.
 * ponytail: dev-server proxy only; move to a real backend or serverless function when deployed.
 */
import { MOOD_POINTS } from '../config/moodSpace';
import type { MoodPoint } from '../config/moodSpace';
import { lookupMoodWord } from '../config/moodWords';
import { clamp } from '../model/types';

export interface PlacedMood extends MoodPoint {
  name: string;
  reason: string;
}

export interface LlmEnv {
  key: string;
  baseUrl: string;
  model: string;
}

const EXAMPLES = ['nostalgic', 'dreamy', 'grief', 'eerie', 'angry', 'playful', 'determined', 'mysterious'];

const fmt = (p: MoodPoint) => `v ${p.v}, a ${p.a}, t ${p.t}`;

const SYSTEM = [
  'You place moods for a film-scoring tool in a 3D mood space. Reply with JSON only.',
  'v (valence): -1 = sad, dark, negative ... 1 = happy, bright, positive.',
  'a (arousal): -1 = still, calm, slow ... 1 = energetic, intense, fast.',
  't (tension): 0 = settled, resolved, safe ... 1 = unsettled, threatening, unresolved.',
  'Reference points (keep new moods consistent with these):',
  ...Object.entries(MOOD_POINTS).map(([m, p]) => `- ${m}: ${fmt(p)}`),
  ...EXAMPLES.map((w) => `- ${w}: ${fmt(lookupMoodWord(w)!)}`),
  'The input may be a word or a short scene description; place the overall feeling the music should have.',
  'name: a short label for the mood (1 to 3 words, lowercase). reason: one short sentence on why.',
].join('\n');

const SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    v: { type: 'number' },
    a: { type: 'number' },
    t: { type: 'number' },
    reason: { type: 'string' },
  },
  required: ['name', 'v', 'a', 't', 'reason'],
  additionalProperties: false,
};

export function buildRequest(text: string, model: string) {
  return {
    model,
    temperature: 0,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: text.slice(0, 80) },
    ],
    response_format: { type: 'json_schema', json_schema: { name: 'mood_point', strict: true, schema: SCHEMA } },
  };
}

/** Read a chat-completions reply into a clamped point. Throws a readable Error if it is not one. */
export function parseReply(reply: unknown, fallbackName: string): PlacedMood {
  const content = (reply as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('The model sent no answer.');
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(content);
  } catch {
    // some models ignore response_format and wrap the JSON in prose
    const m = /\{[\s\S]*\}/.exec(content);
    if (!m) throw new Error('The model did not answer in JSON.');
    raw = JSON.parse(m[0]);
  }
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : NaN);
  const v = num(raw.v);
  const a = num(raw.a);
  const t = num(raw.t);
  if ([v, a, t].some(Number.isNaN)) throw new Error('The model did not give a valid point.');
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 24) : fallbackName;
  return {
    name,
    v: clamp(v, -1, 1),
    a: clamp(a, -1, 1),
    t: clamp(t, 0, 1),
    reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 200) : '',
  };
}

export async function placeMood(text: string, env: LlmEnv): Promise<PlacedMood> {
  const res = await fetch(`${env.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.key}` },
    body: JSON.stringify(buildRequest(text, env.model)),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`LLM request failed (${res.status}).`);
  return parseReply(await res.json(), text.trim().slice(0, 24));
}
