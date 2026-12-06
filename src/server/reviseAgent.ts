import type { EditRequest } from '../model/revise';
import type { LlmEnv } from './placeMood';
import { errorDetails } from './reviseAudit';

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

export function buildEditPrompt(intent: EditRequest, score: ScoreContext, reference: unknown, repair?: string) {
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: JSON.stringify({ target: intent.target, reference, score, ...(repair ? {
      repair: `The previous proposal was rejected: ${repair}. Recompute and return a complete valid replacement.`,
    } : {}) }) },
  ];
}

export function readEditReply(reply: unknown, ids: string[]): Record<string, string> {
  const content = (reply as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.length > 40_000) throw new InvalidPatch('The agent gave no usable JSON patch.');
  let raw: { tracks?: unknown };
  try { raw = JSON.parse(content); }
  catch { throw new InvalidPatch('Return one JSON object, without a code fence.'); }
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== 1 || !Array.isArray(raw.tracks)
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
  return Object.fromEntries(result);
}

export async function proposeEdit(env: LlmEnv, intent: EditRequest, score: ScoreContext, reference: unknown,
  signal: AbortSignal, log: (event: string, data: object) => Promise<void>, repair?: string) {
  const ids = score.tracks.map((track) => track.id);
  const endpoint = new URL(`${env.baseUrl.replace(/\/$/, '')}/chat/completions`);
  const payload = {
    model: env.model,
    messages: buildEditPrompt(intent, score, reference, repair),
    response_format: { type: 'json_schema', json_schema: { name: 'score_patch', strict: true, schema: {
      type: 'object', additionalProperties: false, required: ['tracks'], properties: { tracks: {
        type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'body'], properties: {
          id: { type: 'string', enum: ids }, body: { type: 'string' },
        } },
      } },
    } } },
  };
  // Keep the full payload and exact returned body, including rejected and repair attempts.
  // No authorization headers or provider credentials belong in this record.
  await log('llm.request', { method: 'POST', url: endpoint.origin + endpoint.pathname, payload });
  let response: Response;
  let raw = '';
  const at = performance.now();
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.key}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]),
      body: JSON.stringify(payload),
    });
    const reader = response.body?.getReader();
    if (reader) {
      const decoder = new TextDecoder();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        raw += decoder.decode(chunk.value, { stream: true });
      }
      raw += decoder.decode();
    }
  } catch (err) {
    await log('llm.transport_error', { elapsedMs: Math.round(performance.now() - at), rawPartial: raw, error: errorDetails(err) });
    throw err;
  }
  await log('llm.response', { status: response.status, elapsedMs: Math.round(performance.now() - at),
    contentType: response.headers.get('content-type'), providerRequestId: response.headers.get('x-request-id'), raw });
  if (!response.ok) throw new Error(`The revision model returned HTTP ${response.status}. Check LLM settings and access.`);
  let reply: unknown;
  try { reply = JSON.parse(raw); }
  catch { throw new InvalidPatch('The provider response was not valid JSON.'); }
  return readEditReply(reply, ids);
}
