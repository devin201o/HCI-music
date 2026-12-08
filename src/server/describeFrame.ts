/**
 * Describe a still from the video so it can steer a paint as scene context. Runs on the dev server
 * only (vite.config.ts), so the API key never reaches the browser.
 */
import { outputText, structuredLlm, type LlmEnv } from './structuredLlm';

/** One short phrase, so the scene stays a hint next to the user's own direction. */
export const MAX_FRAME_WORDS = 10;
/** Words a cut phrase must not end on. */
const DANGLING = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'of', 'with', 'in', 'on', 'at', 'to', 'by', 'for', 'from', 'under', 'over', 'near']);
export const MAX_FRAME_BYTES = 1_500_000;
const FRAME = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

const SYSTEM = [
  'You describe a still frame from a film for a composer who is scoring that moment.',
  'Describe the context in the frame: the setting, who or what is there, what is happening, and the visible atmosphere (light, colour, weather, pace).',
  'State only what is visible. Do not name real people, guess at the plot, or suggest music.',
  `Answer with one short phrase of at most ${MAX_FRAME_WORDS} words, not a full sentence, with no preamble or final period.`,
  'For example: "rain-soaked city street at night, lone figure walking".',
].join('\n');

const SCHEMA = {
  type: 'object',
  properties: { description: { type: 'string' } },
  required: ['description'],
  additionalProperties: false,
};

/** Throws a readable Error unless the input is a base64 data URL image of a sensible size. */
export function checkFrame(image: unknown): string {
  if (typeof image !== 'string' || !FRAME.test(image)) throw new Error('Expected a JPEG, PNG or WebP data URL.');
  if (image.length > MAX_FRAME_BYTES) throw new Error('The frame is too large.');
  return image;
}

export function parseDescription(reply: unknown): string {
  const content = outputText(reply);
  if (typeof content !== 'string' || !content.trim()) throw new Error('The model sent no description.');
  let text: unknown;
  try { text = (JSON.parse(content) as { description?: unknown }).description; }
  catch { throw new Error('The model did not answer in JSON.'); }
  if (typeof text !== 'string' || !text.trim()) throw new Error('The model sent no description.');
  // One phrase only: keep the first sentence, at most MAX_FRAME_WORDS words, without a loose end.
  const clean = text.replace(/\s+/g, ' ').trim();
  const sentence = /^.+?[.!?;:](?=\s|$)/.exec(clean)?.[0] ?? clean;
  const words = sentence.split(' ').slice(0, MAX_FRAME_WORDS);
  const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}'-]/gu, '');
  while (words.length > 1 && (DANGLING.has(bare(words.at(-1)!)) || !bare(words.at(-1)!))) words.pop();
  const phrase = words.join(' ').replace(/[\s.,;:!?…—-]+$/u, '');
  if (!phrase) throw new Error('The model sent no description.');
  return phrase;
}

export async function describeFrame(image: string, env: LlmEnv): Promise<string> {
  const reply = await structuredLlm(env, [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: [{ type: 'text', text: 'Describe this frame.' }, { type: 'image', url: image }] },
  ], 'frame_description', SCHEMA, { timeout: 30_000 });
  return parseDescription(reply);
}
