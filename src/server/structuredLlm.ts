import { errorDetails } from './reviseAudit';

export interface LlmEnv { key: string; baseUrl: string; model: string }
type AudioPart = { type: 'input_audio'; input_audio: { data: string; format: 'wav' } };
/** A data: URL image. Sent as input_image on Responses routes and image_url on chat completions. */
type ImagePart = { type: 'image'; url: string };
type Part = { type: 'text'; text: string } | AudioPart | ImagePart;
type Message = { role: string; content: string | Part[] };
type Log = (event: string, data: object) => Promise<void>;
export class BadLlmReply extends Error {}

export function outputText(reply: unknown): unknown {
  const result = reply as { choices?: { message?: { content?: unknown } }[];
    output?: { type?: string; content?: { type?: string; text?: string }[] }[] } | null;
  if (Array.isArray(result?.output)) {
    return result.output.filter((item) => item.type === 'message')
      .flatMap((item) => item.content ?? []).filter((part) => part.type === 'output_text').map((part) => part.text).join('');
  }
  return result?.choices?.[0]?.message?.content;
}

export function checkModel(model: string) {
  if (/(?:^|\/)gpt-/i.test(model) && !model.startsWith('chatgpt/')) {
    throw new Error('GPT model IDs must use the chatgpt/ prefix.');
  }
}

/** Responses for ChatGPT routes, chat completions for the OpenRouter routes (including WAV input). */
export async function structuredLlm(env: LlmEnv, messages: Message[], name: string, schema: object,
  options: { signal?: AbortSignal; timeout: number; log?: Log; media?: object; reasoning?: 'low' }) {
  checkModel(env.model);
  const responses = env.model.startsWith('chatgpt/');
  const url = new URL(`${env.baseUrl.replace(/\/$/, '')}/${responses ? 'responses' : 'chat/completions'}`);
  const format = { name, strict: true, schema };
  const part = (p: Part) => p.type === 'image'
    ? (responses ? { type: 'input_image', image_url: p.url } : { type: 'image_url', image_url: { url: p.url } })
    : p.type === 'text' && responses ? { type: 'input_text', text: p.text } : p;
  const wire = (input: Message[]) => input.map((msg) => typeof msg.content === 'string' ? msg : { ...msg, content: msg.content.map(part) });
  const payload = (input: Message[]) => responses
    ? { model: env.model, input: wire(input), text: { format: { type: 'json_schema', ...format } } }
    : { model: env.model, messages: wire(input), response_format: { type: 'json_schema', json_schema: format },
        ...(options.reasoning ? { reasoning: { effort: options.reasoning } } : {}) };
  const recorded = messages.map((msg) => ({ ...msg, content: typeof msg.content === 'string' ? msg.content
    : msg.content.map((part): Part => part.type === 'input_audio' ? { ...part, input_audio: { format: 'wav' as const, data: '[audio omitted]' } }
      : part.type === 'image' ? { ...part, url: '[image omitted]' } : part) }));
  await options.log?.('llm.request', { method: 'POST', url: url.origin + url.pathname, payload: payload(recorded), media: options.media });
  let response: Response;
  let raw = '';
  const at = performance.now();
  try {
    const timeout = AbortSignal.timeout(options.timeout);
    response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.key}` },
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      body: JSON.stringify(payload(messages)),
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
    await options.log?.('llm.transport_error', { elapsedMs: Math.round(performance.now() - at), rawPartial: raw, error: errorDetails(err) });
    throw err;
  }
  await options.log?.('llm.response', { status: response.status, elapsedMs: Math.round(performance.now() - at),
    contentType: response.headers.get('content-type'), providerRequestId: response.headers.get('x-request-id'), raw });
  if (!response.ok) throw new Error(`The model returned HTTP ${response.status}. Check model settings and access.`);
  try { return JSON.parse(raw) as unknown; }
  catch { throw new BadLlmReply('The provider response was not valid JSON.'); }
}
