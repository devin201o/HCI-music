import { createHash } from 'node:crypto';
import type { Context } from '@earendil-works/chord/context';
import { defineDoc, defineDocFamily, defineExtension, defineTask, defineTool, GenerationTask, hook, hookTask,
  type AfterToolsDecision, type ConversationId, type DocumentReader } from '@earendil-works/pi-durable';
import { arr, int, obj, oneOf, str } from '@earendil-works/pi-schema';
import { BASE_REVISION, type EditRequest } from '../../model/revise';
import { moodLines, ORIGINAL_SCORE_FILE, parseMoodLine, SCORE_FILE } from '../../model/scoreMood';
import { ACTUALIZE_TENSION_GOAL } from '../../model/tensionCurve';
import { applyReplacements, checkDraft, DraftEditError, draftLayout, sealDraftText } from './phraseDraft';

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
  sealed: { hash: string; version: number; at: number } | null;
  receipts: Record<string, Reply>;
  lintFailures: number;
  error: string;
};
export const Ledger = defineDoc<{ sessions: Record<string, ConversationId | null>; originalHash?: string }>({
  kind: 'arc.revise.sessions', version: 1, scope: 'session', initial: () => ({ sessions: {} }), checkpointWhen: () => true,
});
export const SessionState = defineDoc<{
  closed: boolean; active: string | null; parent: string; requests: string[]; cancelled: string[]; replay?: true;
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

export const SCORE_INSTRUCTIONS = `You revise a private PhraseSlice score for each paint stroke. The selected parent score is authoritative, not earlier messages. Always read ${SCORE_FILE} before editing. ${ORIGINAL_SCORE_FILE} is the read-only original, available when you need to compare. Read only the current passage and nearby cues. A * marks writable instrument bodies, the current @mood line, and a temporary @user_request line when present; omit line numbers and markers from replacement text. Keep track labels, slice clocks, original cues, and inherited @mood records unchanged.
Make concise musical edits that serve the target while honoring the phrase gesture and cue timing. Valence is expressed positivity, arousal is energy, and tension is unsettledness; the axes are independent. Put the revised V/A/T into the marked ;# @mood line: keep startTick and endTick, and fill anchors with ordered {"tick":...,"v":...,"a":...,"t":...} objects. V/A are in [-1,1], T in [0,1]. For Paint mood, start at the paint start, use only writable slice starts, and predict V/A/T for the actual music rather than copying the target. For ${ACTUALIZE_TENSION_GOAL}, write notes that realize the user's @user_request drawing; the written T curve must match it, including its end knot (left limit). Drawn ticks are also allowed as anchors. Keep V/A close to the selected take and report your prediction for those axes. The request comment is temporary: leave it for goal_complete to remove, or replace just its text with an empty string. @frame records are the base curve and original cues; later @mood lines override earlier ones only within their half-open bounds.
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
    name: 'read', description: `Read ${SCORE_FILE} (current draft) or ${ORIGINAL_SCORE_FILE} (immutable baseline). Name a file explicitly. startLine=0 starts just before the paint and includes the relevant @mood lines and temporary @user_request from the same draft. Use nextLine to continue. Only * lines can be edited.`,
    parameters: obj({ filename: oneOf([SCORE_FILE, ORIGINAL_SCORE_FILE]), startLine: int({ minimum: 0 }) }), executionMode: 'sequential', replay: 'safe',
    execute: async ({ filename, startLine }, api, ctx) => {
      const job = await nowActive(api, api.conversationId, ctx);
      if (!job || job.phase !== 'revising' || api.now() >= job.deadline) return inactive();
      const original = filename === ORIGINAL_SCORE_FILE;
      const source = original ? seed : job.text;
      const { parts, clocks, moodLine, requestLine, excerptStart } = draftLayout(source, job.intent);
      const lines = source.split('\n');
      const from = startLine || excerptStart;
      if (from > lines.length) return reject(`Start line is past EOF (${lines.length} lines).`);
      const numbered = (line: number, raw: string) => `${line}${!original && (parts.has(line) || line === moodLine || (line === requestLine && raw)) ? '*' : ' '} | ${raw}`;
      const mood: string[] = [];
      const included = new Set<number>();
      let size = 0, line = from;
      if (!original && !startLine) {
        // Repeat actual lines from the end of this same file, in file order; reserve space for notes.
        const request = requestLine === undefined ? '' : lines[requestLine - 1];
        if (request) size += request.length;
        for (const entry of moodLines(source).reverse()) {
          if (entry.line !== moodLine) {
            const span = parseMoodLine(entry.raw);
            if (span.endTick <= job.intent.startTick || span.startTick >= job.intent.endTick) continue;
            if (size + entry.raw.length > 9000) {
              mood.unshift(`More overlapping @mood lines are available from line ${entry.line}.`);
              break;
            }
          }
          mood.unshift(numbered(entry.line, entry.raw));
          if (entry.line === moodLine && requestLine !== undefined && request) {
            mood.unshift(numbered(requestLine, request));
            included.add(requestLine);
          }
          included.add(entry.line);
          size += entry.raw.length;
        }
      }
      const shown: string[] = [];
      while (line <= lines.length && shown.length < 100 && size < 16_000) {
        const content = lines[line - 1].slice(0, 12_000);
        if (!included.has(line)) {
          shown.push(numbered(line, content));
          size += content.length;
        }
        line++;
      }
      const header = `${filename} ${original ? 'reference' : `version ${job.version}`}, lines ${from}-${line - 1}/${lines.length}; nextLine ${line > lines.length ? 'EOF' : line}`;
      const writable = original ? [] : [`Writable slices (start tick, end tick, header line, phrase): ${JSON.stringify(clocks.map(s => [s.startTick, s.endTick, s.line, s.phrase]))}`];
      return response({ error: false, text: [header, ...writable, ...(mood.length ? ['Mood and request lines from this file (newest @mood wins):', ...mood] : []), ...shown].join('\n') });
    },
  });
  const edit = defineTool({
    name: 'edit', description: `Batch exact unique text replacements against expectedVersion in ${SCORE_FILE}. Edit marked part bodies and @mood anchors, leaving bounds unchanged. The marked @user_request comment, if present, may be left intact or cleared (replace its text with an empty string). The original file cannot be edited. Returns the new version and lint diagnostics.`,
    parameters: obj({ expectedVersion: int({ minimum: 1 }), replacements: arr(obj({ oldText: str({ minLength: 1, maxLength: 16_000 }), newText: str({ maxLength: 16_000 }) }), { minItems: 1, maxItems: 48 }) }),
    executionMode: 'sequential', replay: 'safe',
    execute: async ({ expectedVersion, replacements }, api, ctx) => {
      const cid = api.conversationId, job = await nowActive(api, cid, ctx);
      if (!job) return inactive();
      const receipt = job.receipts[api.taskId];
      if (receipt) return response(receipt);
      if (job.phase !== 'revising' || api.now() >= job.deadline) return inactive();
      if (job.version !== expectedVersion) return stale(job.version);
      const { parts, clocks, moodLine, requestLine } = draftLayout(job.text, job.intent);
      let text: string;
      try { text = applyReplacements(job.text, replacements, parts, moodLine, requestLine); }
      catch (err) { if (err instanceof DraftEditError) return reject(err.message); throw err; }
      const diagnostics = checkDraft(text, await parentText(api, cid, job, ctx), job.intent, clocks);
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
        current.version = version;
        current.receipts[api.taskId] = reply;
        if (diagnostics.length) current.lintFailures++;
        return response(reply);
      }, ctx);
    },
  });
  const complete = defineTool({
    name: 'goal_complete', description: 'Lint expectedVersion, remove any temporary @user_request comment, and seal the actualized score for rendering. No effect if the draft is invalid.',
    parameters: obj({ expectedVersion: int({ minimum: 1 }) }), executionMode: 'sequential', replay: 'safe',
    execute: async ({ expectedVersion }, api, ctx) => {
      const cid = api.conversationId, job = await nowActive(api, cid, ctx);
      if (!job) return inactive();
      const receipt = job.receipts[api.taskId];
      if (receipt) return response(receipt, !receipt.error);
      if (job.phase !== 'revising' || api.now() >= job.deadline) return inactive();
      if (job.version !== expectedVersion) return stale(job.version);
      const { clocks, requestLine } = draftLayout(job.text, job.intent);
      const diagnostics = checkDraft(job.text, await parentText(api, cid, job, ctx), job.intent, clocks);
      const sealed = diagnostics.length ? undefined : {
        text: sealDraftText(job.text, requestLine), version: job.version,
      };
      const hash = sealed && scoreHash(sealed.text);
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
        if (sealed && hash) {
          current.text = sealed.text;
          current.sealed = { hash, version: sealed.version, at: api.now() };
          current.phase = 'rendering';
        } else current.lintFailures++;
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
