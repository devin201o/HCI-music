import { createHash } from 'node:crypto';
import type { Context } from '@earendil-works/chord/context';
import { defineDoc, defineDocFamily, defineExtension, defineTask, defineTool, GenerationTask, hook, hookTask,
  type AfterToolsDecision, type ConversationId, type DocumentReader } from '@earendil-works/pi-durable';
import { arr, int, nullable, num, obj, str } from '@earendil-works/pi-schema';
import { BASE_REVISION, type EditRequest } from '../../model/revise';
import { applyReplacements, checkDraft, DraftEditError, draftLayout, type Prediction } from './phraseDraft';

export const scoreHash = (text: string) => createHash('sha256').update(text).digest('hex');
type Intent = Omit<EditRequest, 'target'> & { target: { v: number; a: number; t: number } };
type Reply = { text: string; error: boolean };
export type Job = {
  intent: Intent;
  phase: 'revising' | 'rendering' | 'ready' | 'cancelled' | 'failed';
  createdAt: number;
  deadline: number;
  text: string;
  version: number;
  prediction: Prediction[];
  sealed: { hash: string; version: number; at: number } | null;
  receipts: Record<string, Reply>;
  lintFailures: number;
  error: string;
};
export const Ledger = defineDoc<{ sessions: Record<string, ConversationId | null> }>({
  kind: 'arc.revise.sessions', version: 1, scope: 'session', initial: () => ({ sessions: {} }), checkpointWhen: () => true,
});
export const SessionState = defineDoc<{
  closed: boolean; active: string | null; parent: string; requests: string[]; cancelled: string[];
}>({
  kind: 'arc.revise.session', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ closed: false, active: null, parent: BASE_REVISION, requests: [], cancelled: [] }), checkpointWhen: () => true,
});
export const ScoreJob = defineDocFamily<Job, Job>({
  kind: 'arc.revise.job', version: 1, family: true, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: job => job, checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 16,
});

const response = ({ text, error }: Reply, terminate = false) => ({
  output: [{ type: 'text' as const, text }], isError: error, ...(terminate && { control: { terminate: true as const } }),
});
const reject = (text: string) => response({ text, error: true });
const inactive = () => reject('No writable goal. The draft was sealed, cancelled, or timed out.');
const stale = (version: number) => reject(`Stale version; current draft is ${version}. Read it before editing.`);
const nowActive = async (api: DocumentReader, cid: ConversationId, ctx: Context) => {
  const session = await api.snapshot(SessionState, cid, ctx);
  if (!session?.active || session.closed) return undefined;
  return api.snapshot(ScoreJob, cid, session.active, ctx);
};

export const SCORE_INSTRUCTIONS = `You revise a private PhraseSlice score for each paint stroke. The selected parent score is authoritative, not earlier messages. Always read the current draft before editing. Read only the current passage and nearby cues. Read output labels * mark writable instrument lines; omit line numbers and markers from replacement text. Keep track labels, slice clocks, and original reference cues unchanged. Make concise musical edits that serve the target while honoring the phrase gesture and cue timing. Valence is expressed positivity, arousal is energy, and tension is unsettledness; the axes are independent. Don't copy the original mood or merely restate the target: predict V/A/T for the score you actually write.
Each instrument line fills its exact slice. Tempo 120, PPQ 480. w=1920, h=960, q=480, e=240, s=120, t=60 ticks; dotted durations multiply by 1.5. A positive integer followed by ticks (e.g. 180ticks) is an exact duration. Tokens: E4 q v84, (C4 E4 G4) h v90, r e. A trailing ~ on a sounding duration sustains shared pitches into the next adjacent token, keeping original attack velocity. In a tie keep the same pitches or the intended shared tones; no extra attacks. Notes crossing either paint edge must keep their original attack and release, pitch and velocity. Notes attacking at the exclusive end are outside. Change at least one sounding note wholly within the paint. Prefer manageable exact edits to regenerating the passage. An edit with lint errors is saved privately; use the diagnostics to repair only what is wrong. After editing, call goal_complete with the current version to validate and freeze it. Prose alone never completes the goal.`;

const EndRound = defineTask<null, { phase: 'end' }, AfterToolsDecision>({
  name: 'arc.revise.end-round', version: 1, initial: () => ({ phase: 'end' }),
  phases: { end: (_task, runtime, ctx) => runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: { terminate: true } } }), ctx) },
  abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx),
});

export function scoreExtension(seed: string) {
  const parentText = async (api: DocumentReader, cid: ConversationId, job: Readonly<Job>, ctx: Context) => {
    if (job.intent.baseRevision === BASE_REVISION) return seed;
    const parent = await api.snapshot(ScoreJob, cid, job.intent.baseRevision, ctx);
    if (!parent?.sealed) throw new Error('The immutable parent is missing.');
    return parent.text;
  };
  const read = defineTool({
    name: 'read', description: 'Read the virtual phraseslices_score.txt for this goal. startLine=0 starts just before the paint. Use the returned nextLine to continue. Only * lines can be edited.',
    parameters: obj({ startLine: int({ minimum: 0 }) }), executionMode: 'sequential', replay: 'safe',
    execute: async ({ startLine }, api, ctx) => {
      const job = await nowActive(api, api.conversationId, ctx);
      if (!job || job.phase !== 'revising' || api.now() >= job.deadline) return inactive();
      const { parts, clocks, excerptStart } = draftLayout(job.text, job.intent);
      const lines = job.text.split('\n');
      const from = startLine || excerptStart;
      if (from > lines.length) return reject(`Start line is past EOF (${lines.length} lines).`);
      const shown: string[] = [];
      let size = 0, line = from;
      while (line <= lines.length && shown.length < 100 && size < 16_000) {
        const content = lines[line - 1];
        shown.push(`${line}${parts.has(line) ? '*' : ' '} | ${content.slice(0, 12_000)}`);
        size += Math.min(content.length, 12_000);
        line++;
      }
      return response({ error: false, text: `phraseslices_score.txt version ${job.version}, lines ${from}-${line - 1}/${lines.length}; nextLine ${line > lines.length ? 'EOF' : line}\nWritable slices (start tick, end tick, header line, phrase): ${JSON.stringify(clocks.map(s => [s.startTick, s.endTick, s.line, s.phrase]))}\nPrediction: ${JSON.stringify(job.prediction)}\n${shown.join('\n')}` });
    },
  });
  const edit = defineTool({
    name: 'edit', description: 'Batch exact unique replacements against expectedVersion in phraseslices_score.txt. Only change marked part bodies. Set prediction to null to keep it, or replace it with ordered {tick,v,a,t} anchors (first at paint start; use only writable slice starts). After applying, returns the new version and lint diagnostics.',
    parameters: obj({ expectedVersion: int({ minimum: 1 }), replacements: arr(obj({ oldText: str({ minLength: 1, maxLength: 16_000 }), newText: str({ maxLength: 16_000 }) }), { maxItems: 48 }),
      prediction: nullable(arr(obj({ tick: int(), v: num(), a: num(), t: num() }), { maxItems: 96 })) }),
    executionMode: 'sequential', replay: 'safe',
    execute: async ({ expectedVersion, replacements, prediction }, api, ctx) => {
      const cid = api.conversationId, job = await nowActive(api, cid, ctx);
      if (!job) return inactive();
      const receipt = job.receipts[api.taskId];
      if (receipt) return response(receipt);
      if (job.phase !== 'revising' || api.now() >= job.deadline) return inactive();
      if (job.version !== expectedVersion) return stale(job.version);
      const { parts, clocks } = draftLayout(job.text, job.intent);
      let text: string;
      try { text = applyReplacements(job.text, replacements, parts); }
      catch (err) { if (err instanceof DraftEditError) return reject(err.message); throw err; }
      const points = prediction ?? job.prediction;
      const diagnostics = checkDraft(text, await parentText(api, cid, job, ctx), job.intent, points, clocks);
      const version = job.version + 1;
      const reply = { text: JSON.stringify({ saved: true, version, diagnostics: diagnostics.slice(0, 12), count: diagnostics.length }), error: diagnostics.length > 0 };
      return api.commit(async tx => {
        const state = await tx.doc(SessionState, cid);
        if (state.closed || state.active !== job.intent.requestId) return inactive();
        const current = await tx.doc(ScoreJob, cid, state.active, job);
        if (current.receipts[api.taskId]) return response(current.receipts[api.taskId]);
        if (current.phase !== 'revising' || api.now() >= current.deadline) return inactive();
        if (current.version !== expectedVersion) return stale(current.version);
        current.text = text;
        current.prediction = points;
        current.version = version;
        current.receipts[api.taskId] = reply;
        if (diagnostics.length) current.lintFailures++;
        return response(reply);
      }, ctx);
    },
  });
  const complete = defineTool({
    name: 'goal_complete', description: 'Run the hard lint gate on expectedVersion and seal exactly that version for rendering. No effect if the draft is invalid.',
    parameters: obj({ expectedVersion: int({ minimum: 1 }) }), executionMode: 'sequential', replay: 'safe',
    execute: async ({ expectedVersion }, api, ctx) => {
      const cid = api.conversationId, job = await nowActive(api, cid, ctx);
      if (!job) return inactive();
      const receipt = job.receipts[api.taskId];
      if (receipt) return response(receipt, !receipt.error);
      if (job.phase !== 'revising' || api.now() >= job.deadline) return inactive();
      if (job.version !== expectedVersion) return stale(job.version);
      const { clocks } = draftLayout(job.text, job.intent);
      const diagnostics = checkDraft(job.text, await parentText(api, cid, job, ctx), job.intent, job.prediction, clocks);
      const hash = scoreHash(job.text);
      const reply = diagnostics.length
        ? { text: JSON.stringify({ sealed: false, version: job.version, diagnostics: diagnostics.slice(0, 12), count: diagnostics.length }), error: true }
        : { text: `Sealed version ${job.version}. The host will render it; do not make further edits.`, error: false };
      return api.commit(async tx => {
        const state = await tx.doc(SessionState, cid);
        if (state.closed || state.active !== job.intent.requestId || state.parent !== job.intent.baseRevision) return inactive();
        const current = await tx.doc(ScoreJob, cid, state.active, job);
        if (current.receipts[api.taskId]) {
          const saved = current.receipts[api.taskId];
          return response(saved, !saved.error);
        }
        if (current.phase !== 'revising' || api.now() >= current.deadline) return inactive();
        if (current.version !== expectedVersion) return stale(current.version);
        current.receipts[api.taskId] = reply;
        if (diagnostics.length) current.lintFailures++;
        else {
          current.sealed = { hash, version: current.version, at: api.now() };
          current.phase = 'rendering';
        }
        return response(reply, !reply.error);
      }, ctx);
    },
  });
  return defineExtension({ name: 'arc-revise', tools: [read, edit, complete], tasks: [EndRound],
    hooks: [hook(GenerationTask, { afterTools: async (_assistant, _results, api, ctx) => {
      const job = await nowActive(api, api.conversationId, ctx);
      if (!job || job.phase !== 'revising' || api.now() >= job.deadline) return { tasks: [hookTask(EndRound, null)] };
    } })],
  });
}
