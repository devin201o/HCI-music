import { BACKGROUND_CONTEXT as ctx, withAbortSignal } from '@earendil-works/chord/context';
import { createModels, createProvider, type Models } from '@earendil-works/pi-ai/models';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { ConversationBusy, createRegistry, Harness, type Conversation, type ConversationId, type ModelRef } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { BASE_REVISION, REVISE_API, type EditRequest, type EditStatus } from '../../model/revise';
import { REPLAY_ADDENDUM_HINT, REPLAY_HINT, REPLAY_TENSION_CURVE, REPLAY_TENSION_HINT, REPLAY_TENSION_RANGE,
  REPLAY_VIDEO_KEY, replayRecipe, snapReplayPaint } from '../../model/reviseReplay';
import { parseScoreMood, SCORE_FILE } from '../../model/scoreMood';
import { ACTUALIZE_TENSION_GOAL, formatTensionRequest, sameTensionCurve } from '../../model/tensionCurve';
import { ReviseHttpError } from '../reviseJobs';
import type { LlmEnv } from '../structuredLlm';
import { DEMO_REPLAY_MODEL, DEMO_SEED_HASH, REPLAY_TAKES, demoReplayProvider } from './demoReplay';
import { openDraft } from './phraseDraft';
import { checkWav, renderScore, renderedTake, type RenderWav } from './renderScore';
import { Ledger, ScoreJob, SCORE_INSTRUCTIONS, scoreExtension, scoreHash, SessionState, type Job } from './scoreTools';
import { streamConversation, type SendTranscript } from './transcript';

const MAX_TURNS = 14;
const EDIT_MS = 215_000;
const cancelled = { phase: 'cancelled' } as const;
const running = (phase: Job['phase']) => phase === 'revising' || phase === 'rendering';
const missingParent = () => new ReviseHttpError(409, 'That take is no longer available. Reload the video to start again.');
const busy = () => new ReviseHttpError(409, 'Finish or cancel the previous revision first.');
const sameIntent = (a: EditRequest, b: EditRequest) => a.sessionId === b.sessionId && a.requestId === b.requestId &&
  a.baseRevision === b.baseRevision && a.replayVideoKey === b.replayVideoKey &&
  a.startTick === b.startTick && a.endTick === b.endTick && a.prompt === b.prompt &&
  a.target.v === b.target.v && a.target.a === b.target.a && a.target.t === b.target.t && sameTensionCurve(a.tensionCurve, b.tensionCurve);

type Log = (event: string, data: object) => void;
interface Options {
  directory: string;
  seed: string;
  models: Models;
  model: ModelRef;
  render: RenderWav;
  demoAudio?: string;
  log?: Log;
  editMs?: number;
}

export function gatewayModels({ key, model: id, baseUrl }: LlmEnv) {
  const provider = 'arc-gateway';
  const models = createModels();
  models.setProvider(demoReplayProvider());
  if (id) models.setProvider(createProvider({ id: provider, baseUrl, auth: { apiKey: {
    name: 'Gateway key', resolve: async () => key ? { auth: { apiKey: key } } : undefined,
  } }, api: openAIResponsesApi(), models: [{ id, provider, name: id, baseUrl, api: 'openai-responses', reasoning: true,
    input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 8192 }] }));
  return { models, model: { provider, modelId: id } };
}

function toStatus(job: Readonly<Job>): EditStatus {
  const { phase, intent, text, error } = job;
  if (phase === 'failed') return { phase, error };
  if (phase !== 'ready') return { phase };
  const { sessionId, requestId } = intent;
  return { phase, revision: requestId, audioUrl: `${REVISE_API}/takes/${sessionId}/${requestId}.wav`, mood: parseScoreMood(text) };
}

/** SQL owns all revision state. The process owns only waiters and interruptible render workers. */
export class DurableReviseJobs {
  static async open(config: Options) {
    const options = { ...config, seed: config.seed.replace(/\r\n/g, '\n') };
    const registry = createRegistry();
    const extension = scoreExtension(options.seed);
    registry.install(extension);
    await mkdir(options.directory, { recursive: true, mode: 0o700 });
    const harness = await Harness.open(await openNodeSqliteStorage(join(options.directory, 'revise.sqlite')), {
      models: options.models, registry, settings: { retry: { maxRetries: 0 } },
      // Report kind only; provider errors can include upstream request metadata.
      onReport: report => options.log?.('durable.report', { kind: report.kind }),
    }, ctx);
    const service = new DurableReviseJobs(harness, options, extension);
    try {
      const originalHash = scoreHash(options.seed);
      await harness.commit(async tx => {
        const ledger = await tx.doc(Ledger);
        if (ledger.originalHash && ledger.originalHash !== originalHash) {
          throw new Error('The original score has changed. Use a fresh Durable Revise directory for a different baseline.');
        }
        ledger.originalHash ??= originalHash;
      }, ctx);
      harness.resume();
      await service.recover();
      return service;
    } catch (err) { await service.close(); throw err; }
  }

  private readonly shutdown = new AbortController();
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly workers = new Map<string, { requestId: string; stop: AbortController; done: Promise<void> }>();
  private admitting = 0;
  private closing?: Promise<void>;
  private readonly takes: string;
  private constructor(private readonly harness: Harness, private readonly options: Options,
    private readonly extension: ReturnType<typeof scoreExtension>) {
    this.takes = join(options.directory, 'takes');
  }

  private locked<T>(sessionId: string, op: () => Promise<T>) {
    const before = this.locks.get(sessionId) ?? Promise.resolve();
    const result = before.catch(() => {}).then(op);
    this.locks.set(sessionId, result);
    void result.finally(() => { if (this.locks.get(sessionId) === result) this.locks.delete(sessionId); }).catch(() => {});
    return result;
  }

  private async locate(id: string) {
    return (await this.harness.snapshot(Ledger, ctx))?.sessions[id];
  }

  async requireReplay(recipe: keyof typeof REPLAY_TAKES) {
    if (!this.options.demoAudio || scoreHash(this.options.seed) !== DEMO_SEED_HASH) {
      throw new ReviseHttpError(503, 'The replay requires the original demo score and its bundled audio.');
    }
    const take = REPLAY_TAKES[recipe];
    const wav = join(this.options.demoAudio, take.wav);
    try { await checkWav(wav); }
    catch { throw new ReviseHttpError(503, `The bundled replay WAV (${take.wav}) is missing or invalid.`); }
    return { wav, hash: take.hash };
  }

  private async conversation(sessionId: string, cid: ConversationId | null | undefined, replay: boolean) {
    if (cid === null) return undefined;
    if (cid) {
      const existing = await this.harness.conversation(cid, ctx);
      if (!existing) throw new Error('Missing Revise conversation.');
      return existing;
    }
    return this.harness.createConversation({ ownership: { kind: 'ownerless' },
      agent: { model: replay ? DEMO_REPLAY_MODEL : this.options.model, thinkingLevel: 'low', maxTurns: MAX_TURNS,
        extensions: [this.extension], instructions: SCORE_INSTRUCTIONS },
      init: async (tx, id) => {
        const ledger = await tx.doc(Ledger);
        if (Object.values(ledger.sessions).filter(Boolean).length >= 256) throw new ReviseHttpError(429, 'Revise session limit reached. Close other editing sessions.');
        const state = await tx.doc(SessionState, id);
        if (replay) state.replay = true;
        ledger.sessions[sessionId] = id;
      },
    }, ctx);
  }

  async streamTranscript(sessionId: string, signal: AbortSignal, send: SendTranscript) {
    const retired = new AbortController();
    const context = withAbortSignal(AbortSignal.any([signal, this.shutdown.signal, retired.signal]), ctx);
    const ledger = await this.harness.watchDoc(Ledger, context);
    if (!ledger) return;
    try {
      // Viewing the transcript before the first paint must not allocate a conversation.
      if (ledger.value.sessions[sessionId] === undefined) await send({ reset: true, entries: [] });
      const cid = await new Promise<ConversationId | undefined>(resolve => {
        const check = (id: ConversationId | null | undefined) => {
          if (id === null) { resolve(undefined); retired.abort(); }
          else if (id !== undefined) resolve(id);
        };
        ledger.start(async call => { if (call.kind === 'value') check(call.value.sessions[sessionId]); });
        check(ledger.value.sessions[sessionId]);
        void ledger.closed.then(() => resolve(undefined));
      });
      if (cid !== undefined && !context.abortSignal?.aborted) {
        const conversation = await this.harness.conversation(cid, context);
        if (conversation) await streamConversation(conversation, context, send);
      }
    } finally {
      await ledger.stop();
      if (retired.signal.aborted && !signal.aborted) await send({ entries: [], ended: true });
    }
  }

  private job(cid: ConversationId, requestId: string) { return this.harness.snapshot(ScoreJob, cid, requestId, ctx); }
  private state(cid: ConversationId) { return this.harness.snapshot(SessionState, cid, ctx); }

  async submit(intent: EditRequest): Promise<EditStatus> {
    const { sessionId, requestId, baseRevision } = intent;
    return this.locked(sessionId, async () => {
      this.shutdown.signal.throwIfAborted();
      const cid = await this.locate(sessionId);
      if (cid === null) return cancelled;
      const replay = intent.replayVideoKey !== undefined;
      if (replay) {
        if (intent.replayVideoKey !== REPLAY_VIDEO_KEY) throw new ReviseHttpError(409, 'Load the original demo clip to use replay.');
        const recipe = replayRecipe(intent);
        if (recipe === 'tension') {
          if (baseRevision !== BASE_REVISION || intent.prompt?.trim() || intent.startTick !== REPLAY_TENSION_RANGE.startTick
            || intent.endTick !== REPLAY_TENSION_RANGE.endTick || !sameTensionCurve(intent.tensionCurve, REPLAY_TENSION_CURVE)) {
            throw new ReviseHttpError(409, REPLAY_TENSION_HINT);
          }
        } else {
          const snapped = snapReplayPaint(intent, baseRevision, Infinity);
          if (intent.startTick !== snapped?.startTick || intent.endTick !== snapped?.endTick) {
            throw new ReviseHttpError(409, recipe === 'addendum' ? REPLAY_ADDENDUM_HINT : REPLAY_HINT);
          }
        }
        await this.requireReplay(recipe);
      }
      if (!cid && baseRevision !== BASE_REVISION) throw missingParent();
      const convo = (await this.conversation(sessionId, cid, replay))!;
      const existing = await this.job(convo.id, requestId);
      if (existing) {
        if (!sameIntent(existing.intent, intent)) throw new ReviseHttpError(409, 'Request ID already used for a different edit.');
        return toStatus(existing);
      }
      const session = await this.state(convo.id);
      if (!!session?.replay !== replay) throw new ReviseHttpError(409, 'Reload to switch between replay and live revisions.');
      if (session?.cancelled.includes(requestId)) return cancelled;
      if (session?.active || this.workers.has(sessionId)) throw busy();
      const parent = baseRevision === BASE_REVISION ? undefined : await this.job(convo.id, baseRevision);
      if (baseRevision !== BASE_REVISION && parent?.phase !== 'ready') throw missingParent();
      const text = openDraft(parent?.text ?? this.options.seed, intent);
      const now = Date.now();
      const job: Job = { intent, text, version: 1, createdAt: now, deadline: now + (this.options.editMs ?? EDIT_MS),
        phase: 'revising', receipts: {}, sealed: null, lintFailures: 0, error: '' };
      if (this.workers.size + this.admitting >= 2) throw new ReviseHttpError(429, 'The revision service is busy. Try again in a moment.');
      this.admitting++;
      return convo.commit(async tx => {
        const state = await tx.doc(SessionState, convo.id);
        if (state.closed || state.cancelled.includes(requestId)) return cancelled;
        if (state.active) throw busy();
        if (state.requests.length >= 32) throw new ReviseHttpError(429, 'This session reached its edit limit. Load the video again to start fresh.');
        if (parent && (await tx.doc(ScoreJob, convo.id, baseRevision, parent)).phase !== 'ready') throw missingParent();
        const direction = intent.prompt ? `\nSupplemental musical direction for this paint only (subject to the mood target, writable range and score rules): ${JSON.stringify(intent.prompt)}`
          : '\nNo supplemental direction attached.';
        const goal = intent.tensionCurve
          ? `${ACTUALIZE_TENSION_GOAL}: Change the notes so the music follows the user's drawn tension. Keep valence and arousal as close to the parent as possible and report what the revised score actually expresses. Use each drawn tick and T value for the marked @mood anchors. Drawn ticks are allowed even when they are not slice starts; the end knot is the limit from the left. The original request, also in the draft, is:\n${formatTensionRequest(intent.tensionCurve)}`
          : `Paint mood target V/A/T ${JSON.stringify(intent.target)}.`;
        await convo.admit(tx, { type: 'input', requestId, whenBusy: 'reject', content:
          `New paint goal ${requestId}, selected parent ${baseRevision}. Writable ticks [${intent.startTick}, ${intent.endTick}).\n${goal}\nRead ${SCORE_FILE} with startLine=0. Edit just this passage and fill its marked @mood line. Validate and seal with goal_complete. Directions from previous paints do not carry over.${direction}` });
        await tx.doc(ScoreJob, convo.id, requestId, job);
        state.active = requestId;
        state.parent = baseRevision; // Browser selection, including an Undo branch, is named by this paint intent.
        state.requests.push(requestId);
        return { phase: 'revising' } as const;
      }, ctx).then(result => {
        if (result.phase === 'revising') {
          this.start(convo, job);
          this.options.log?.('durable.admitted', { ...intent, conversationId: convo.id, parentHash: parent?.sealed?.hash });
        }
        return result;
      }).catch(err => { if (err instanceof ConversationBusy) throw busy(); throw err; }).finally(() => { this.admitting--; });
    });
  }

  async status(sessionId: string, requestId: string): Promise<EditStatus> {
    const cid = await this.locate(sessionId);
    if (cid === null) return cancelled;
    if (cid) {
      const state = await this.state(cid);
      if (state?.closed || state?.cancelled.includes(requestId)) return cancelled;
      const job = await this.job(cid, requestId);
      if (job) return toStatus(job);
    }
    throw new ReviseHttpError(404, 'Revision not found.');
  }

  async take(sessionId: string, revision: string) {
    const cid = await this.locate(sessionId);
    if (cid && !(await this.state(cid))?.closed && (await this.job(cid, revision))?.phase === 'ready') {
      return renderedTake(this.takes, sessionId, revision);
    }
  }

  async retryAnalysis(): Promise<EditStatus> { throw new ReviseHttpError(409, 'Durable Revise uses predicted mood only.'); }

  async cancel(sessionId: string, requestId: string, replay = false) {
    await this.locked(sessionId, async () => {
      const convo = await this.conversation(sessionId, await this.locate(sessionId), replay);
      if (!convo) return;
      const job = await this.job(convo.id, requestId);
      const discard = await convo.commit(async tx => {
        const state = await tx.doc(SessionState, convo.id);
        if (state.closed) return false;
        if (!job) {
          // A DELETE can overtake the browser's POST; retain a tombstone for that intent.
          if (state.cancelled.length < 32 && !state.cancelled.includes(requestId)) state.cancelled.push(requestId);
          return false;
        }
        const current = await tx.doc(ScoreJob, convo.id, requestId, job);
        if (current.phase === 'failed' || current.phase === 'cancelled') return false;
        current.phase = 'cancelled';
        if (state.active === requestId) state.active = null;
        return true;
      }, ctx);
      if (!discard) return;
      const worker = this.workers.get(sessionId);
      if (worker?.requestId === requestId) {
        worker.stop.abort();
        await convo.abort(ctx);
      }
      await rm(renderedTake(this.takes, sessionId, requestId).directory!, { recursive: true, force: true });
      this.options.log?.('durable.cancelled', { sessionId, requestId });
    });
  }

  async closeSession(sessionId: string) {
    const worker = await this.locked(sessionId, async () => {
      const cid = await this.locate(sessionId);
      const jobId = cid ? (await this.state(cid))?.active : null;
      const job = cid && jobId ? await this.job(cid, jobId) : undefined;
      await this.harness.commit(async tx => {
        (await tx.doc(Ledger)).sessions[sessionId] = null;
        if (cid) {
          const session = await tx.doc(SessionState, cid);
          session.closed = true;
          session.active = null;
          if (job && jobId) (await tx.doc(ScoreJob, cid, jobId, job)).phase = 'cancelled';
        }
      }, ctx);
      const active = this.workers.get(sessionId);
      active?.stop.abort();
      if (cid) await (await this.harness.conversation(cid, ctx))?.abort(ctx);
      return active;
    });
    await worker?.done;
    await rm(join(this.takes, sessionId), { recursive: true, force: true });
  }

  close() {
    if (this.closing) return this.closing;
    this.shutdown.abort();
    return this.closing = (async () => {
      await Promise.allSettled(this.locks.values());
      await Promise.allSettled([...this.workers.values()].map(worker => worker.done));
      await this.harness.close(ctx);
    })();
  }

  private async recover() {
    const ledger = await this.harness.snapshot(Ledger, ctx);
    for (const cid of Object.values(ledger?.sessions ?? {})) {
      if (!cid) continue;
      const session = await this.state(cid);
      if (!session?.active || session.closed) continue;
      const job = await this.job(cid, session.active);
      const convo = await this.harness.conversation(cid, ctx);
      if (job && convo && running(job.phase)) this.start(convo, job);
    }
  }

  private start(convo: Conversation, job: Readonly<Job>) {
    const { sessionId, requestId } = job.intent;
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, this.shutdown.signal]);
    const done = this.execute(convo, job, signal).catch(err => {
      this.options.log?.('durable.internal_error', { sessionId, requestId, kind: err instanceof Error ? err.name : 'unknown' });
    }).finally(() => { if (this.workers.get(sessionId)?.requestId === requestId) this.workers.delete(sessionId); });
    this.workers.set(sessionId, { requestId, stop, done });
  }

  private async execute(convo: Conversation, admitted: Readonly<Job>, signal: AbortSignal) {
    const { sessionId, requestId, baseRevision } = admitted.intent;
    const ids = { sessionId, requestId, baseRevision, conversationId: convo.id };
    const log = (event: string, data: object) => this.options.log?.(event, { ...ids, ...data });
    let enteredRender = false;
    try {
      const deadline = AbortSignal.timeout(Math.max(0, admitted.deadline - Date.now()));
      // The product state, not the model answer or settlement, is the source of truth for acceptance.
      await convo.waitForIdle(withAbortSignal(AbortSignal.any([signal, deadline]), ctx)).catch(err => {
        if (!deadline.aborted || signal.aborted) throw err;
      });
      signal.throwIfAborted();
      const job = await this.job(convo.id, requestId);
      if (!job || !running(job.phase)) return;
      if (job.phase === 'revising') {
        const toolRounds = await this.toolRounds(convo);
        const msg = deadline.aborted ? 'The revision model timed out.' : 'The revision ended without a valid sealed draft.';
        await this.fail(convo, job, `${msg} The current take is unchanged.`, deadline.aborted);
        log('durable.failed', { reason: msg, lintFailures: job.lintFailures, toolRounds, elapsedMs: Date.now() - job.createdAt });
        return;
      }
      enteredRender = true;
      const parent = baseRevision === BASE_REVISION ? undefined : await this.job(convo.id, baseRevision);
      if (baseRevision !== BASE_REVISION && parent?.phase !== 'ready') throw missingParent();
      const cached = job.intent.replayVideoKey ? await this.requireReplay(replayRecipe(job.intent)) : undefined;
      const { reused, mood } = await renderScore(this.takes, job, parent?.text ?? this.options.seed, this.options.render, signal, cached);
      const toolRounds = await this.toolRounds(convo);
      const published = await convo.commit(async tx => {
        const state = await tx.doc(SessionState, convo.id);
        if (signal.aborted || state.closed || state.active !== requestId || state.parent !== baseRevision) return false;
        const current = await tx.doc(ScoreJob, convo.id, requestId, job);
        if (current.phase !== 'rendering' || current.sealed?.hash !== job.sealed?.hash || current.version !== job.sealed?.version) return false;
        if (parent && (await tx.doc(ScoreJob, convo.id, baseRevision, parent)).phase !== 'ready') return false;
        current.phase = 'ready';
        state.active = null;
        return true;
      }, ctx);
      if (!published && !this.shutdown.signal.aborted) {
        await rm(renderedTake(this.takes, sessionId, requestId).directory!, { recursive: true, force: true });
        if (!signal.aborted) await this.fail(convo, job, 'The selected parent is no longer available.', false);
      }
      if (published) log('durable.ready', { reused, ...(cached && { cachedWav: true }), seal: job.sealed, lintFailures: job.lintFailures, toolRounds,
        elapsedMs: Date.now() - job.createdAt, assessment: mood.spans.at(-1) });
    } catch (err) {
      if (signal.aborted) {
        if (!this.shutdown.signal.aborted) await rm(renderedTake(this.takes, sessionId, requestId).directory!, { recursive: true, force: true });
        return;
      }
      const job = await this.job(convo.id, requestId);
      if (job) await this.fail(convo, job, enteredRender
        ? admitted.intent.replayVideoKey ? 'The replay seal or cached WAV could not be verified. The current take is unchanged.'
          : 'The revised score could not be rendered. The current take is unchanged.'
        : 'The revision model stopped. The current take is unchanged.', !enteredRender);
      log('durable.failed', { stage: enteredRender ? 'render' : 'edit', kind: err instanceof Error ? err.name : 'unknown', elapsedMs: Date.now() - admitted.createdAt });
    }
  }

  private async toolRounds(convo: Conversation) {
    let count = 0, cursor: Awaited<ReturnType<Conversation['entries']>>['next'];
    do {
      const page = await convo.entries({ order: 'descending' }, 100, cursor, ctx);
      for (const entry of page.items) {
        if (entry.model?.some(m => m.role === 'user')) return count;
        if (entry.model?.some(m => m.role === 'assistant' && m.content.some(part => part.type === 'toolCall'))) count++;
      }
      cursor = page.next;
    } while (cursor);
    return count;
  }

  private async fail(convo: Conversation, job: Readonly<Job>, error: string, abort: boolean) {
    await this.locked(job.intent.sessionId, async () => {
      if (this.shutdown.signal.aborted) return;
      const id = job.intent.requestId;
      const failed = await convo.commit(async tx => {
        const state = await tx.doc(SessionState, convo.id);
        if (state.active !== id || state.closed) return false;
        const current = await tx.doc(ScoreJob, convo.id, id, job);
        if (current.phase !== job.phase || !running(current.phase)) return false;
        current.phase = 'failed';
        current.error = error;
        state.active = null;
        return true;
      }, ctx);
      if (failed && abort) await convo.abort(ctx);
    });
  }
}
