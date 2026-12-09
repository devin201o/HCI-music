import type { Context } from '@earendil-works/chord/context';
import type { AssistantMessage, Message } from '@earendil-works/pi-ai';
import type { Conversation, ConversationView, EntryId } from '@earendil-works/pi-durable';
import type { TranscriptFrame, TranscriptRow } from '../../model/reviseTranscript';

export type SendTranscript = (frame: TranscriptFrame) => Promise<void>;
const bound = (text: string, max = 20_000) => text.length <= max ? text : `${text.slice(0, max)}\n… (truncated)`;

function rows(message: Message, key: string): TranscriptRow[] {
  if (message.role === 'user' || message.role === 'toolResult') {
    const text = bound(typeof message.content === 'string' ? message.content : message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'));
    return message.role === 'user' ? [{ id: key, kind: 'paint', text }]
      : [{ id: key, kind: 'result', callId: message.toolCallId, name: message.toolName, text, failed: message.isError }];
  }
  if (message.role !== 'assistant') return []; // Never expose system prompts, reasoning, or provider metadata.
  return message.content.flatMap<TranscriptRow>((part, index) => {
    if (part.type === 'text' && part.text) return [{ id: `${key}:${index}`, kind: 'agent', text: bound(part.text) }];
    if (part.type === 'toolCall') return [{ id: `call:${part.id}`, kind: 'call', name: part.name,
      args: bound(JSON.stringify(part.arguments, null, 2) || '{}'), interrupted: message.stopReason === 'aborted' || message.stopReason === 'error' }];
    return [];
  });
}

// Pi Durable 1.8 commits streamed text and parsed argument deltas to this document.
type Live = { run?: unknown; generation?: { message?: AssistantMessage };
  tools?: { callId: string; status: NonNullable<TranscriptFrame['tools']>[number]['status']; output?: string }[] };

export async function streamConversation(conversation: Conversation, context: Context, send: SendTranscript) {
  const watch = await conversation.watch(context, { min: 60, max: 120 });
  let last: EntryId | undefined, initial = true, signature = '';
  const update = async (value: ConversationView) => {
    const reset = initial || (last !== undefined && value.before !== undefined && value.before > last);
    const entries = value.entries.filter(e => reset || last === undefined || e.id > last)
      .flatMap(e => e.model?.flatMap((m, i) => rows(m, `${e.id}:${i}`)) ?? []);
    last = value.entries.at(-1)?.id ?? value.before ?? last;
    initial = false;
    const live = value.docs['pi.live'] as Live | undefined;
    const draft = live?.generation?.message ? rows(live.generation.message, 'partial') : [];
    const tools = live?.tools?.map(slot => ({ id: `call:${slot.callId}`, status: slot.status,
      output: slot.output ? bound(slot.output) : undefined })) ?? [];
    const progress = { busy: !!live?.run, draft, tools };
    const next = JSON.stringify(progress);
    if (!reset && !entries.length && next === signature) return;
    signature = next;
    await send({ entries, ...progress, ...(reset ? { reset, earlier: value.before !== undefined } : {}) });
  };
  try {
    // Queue the initial send before starting watch callbacks so the client never sees deltas before its snapshot.
    const first = update(watch.value);
    watch.start(async call => { await first; if (call.kind === 'value') await update(call.value); });
    await first;
    await watch.closed;
  } finally { await watch.stop(); }
}
