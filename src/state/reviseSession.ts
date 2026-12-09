import { AnalysisRetryError, BASE_REVISION, type RevisionMoodSpan, type EditRequest, type EditStatus, type Paint, type ReadyTake } from '../model/revise';
import type { MoodTrajectory } from '../model/trajectory';

interface Take<Audio> {
  revision: string;
  audio: Audio;
  paints: Paint[];
  assessments: RevisionMoodSpan[];
  moodBase?: MoodTrajectory;
}
export type EditPhase = 'revising' | 'rendering' | 'analyzing' | 'loading';
interface Pending { paint: Paint; phase: EditPhase }
export interface ReviseView {
  sessionId: string;
  paints: Paint[];
  revision: string;
  assessments: RevisionMoodSpan[];
  moodBase?: MoodTrajectory;
  pending?: Pending;
  failure?: { paint: Paint; error: string; requestId: string; retryAnalysis?: true };
  canUndo: boolean;
  canRedo: boolean;
}
interface Ports<Audio> {
  request(intent: EditRequest, signal: AbortSignal, onProgress: (status: EditStatus) => void, analysisRetry?: boolean): Promise<ReadyTake>;
  prepare(url: string, signal: AbortSignal): Promise<Audio>;
  select(audio: Audio): void;
  discard(audio: Audio): void;
  cancel(intent: EditRequest): void;
  close(sessionId: string): void;
  audit?(kind: string, params: object): void;
}

/** The only place where a take, its painted ranges and the playback source can advance together. */
export class ReviseSession<Audio> {
  private sessionId = crypto.randomUUID();
  private stack: Take<Audio>[];
  private index = 0;
  private inflight?: { abort: AbortController; intent: EditRequest };
  private view: ReviseView;
  private listeners = new Set<() => void>();

  constructor(baseline: Audio, private ports: Ports<Audio>) {
    this.stack = [{ revision: BASE_REVISION, audio: baseline, paints: [], assessments: [] }];
    this.view = this.snapshot();
    ports.select(baseline);
  }

  private get active() { return this.stack[this.index]; }
  private snapshot(pending?: Pending, failure?: ReviseView['failure']): ReviseView {
    const { revision, paints, assessments, moodBase } = this.active;
    return { sessionId: this.sessionId, revision, paints, assessments, moodBase, pending, failure, canUndo: this.index > 0, canRedo: this.index < this.stack.length - 1 };
  }
  getSnapshot = () => this.view;
  auditContext = () => ({ sessionId: this.sessionId, revision: this.active.revision, pending: this.view.pending?.phase,
    requestId: this.inflight?.intent.requestId });
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(pending?: Pending, failure?: ReviseView['failure']) {
    this.view = this.snapshot(pending, failure);
    this.listeners.forEach((listener) => listener());
  }

  submit = async (paint: Paint, source: { strokeId?: string; retryOf?: string; analysisRetryOf?: string } = {}) => {
    if (this.inflight || paint.startTick >= paint.endTick) {
      this.ports.audit?.('edit.not_submitted', { paint, source, busy: !!this.inflight });
      return;
    }
    const intent = { ...paint, sessionId: this.sessionId, requestId: source.analysisRetryOf ?? crypto.randomUUID(), baseRevision: this.active.revision };
    const abort = new AbortController();
    const flight = { intent, abort };
    this.inflight = flight;
    this.publish({ paint, phase: source.analysisRetryOf ? 'analyzing' : 'revising' });
    this.ports.audit?.(source.analysisRetryOf ? 'edit.retry_analysis' : 'edit.submit', { intent, source });
    try {
      const { audioUrl, assessment, mood, baseRevision } = await this.ports.request(intent, abort.signal, ({ phase }) => {
        if (this.inflight === flight && (phase === 'rendering' || phase === 'analyzing') && this.view.pending?.phase !== phase) {
          this.publish({ paint, phase });
          this.ports.audit?.(`edit.${phase}`, { intent });
        }
      }, !!source.analysisRetryOf);
      if (this.inflight !== flight) return;
      this.publish({ paint, phase: 'loading' });
      this.ports.audit?.('edit.loading', { intent, audioUrl });
      const audio = await this.ports.prepare(audioUrl, abort.signal);
      if (this.inflight !== flight) { this.ports.discard(audio); return; }
      this.ports.select(audio);
      const parent = baseRevision === BASE_REVISION ? this.stack[0] : this.active;
      const take = { audio, revision: intent.requestId, paints: [...parent.paints, paint], moodBase: mood?.base,
        assessments: mood ? mood.spans : [...parent.assessments, assessment] };
      const dropped = this.stack.splice(this.index + 1);
      this.stack.push(take);
      this.index++;
      this.inflight = undefined;
      dropped.forEach((old) => this.ports.discard(old.audio));
      this.publish();
      this.ports.audit?.('edit.activated', { intent, audioUrl, droppedRedo: dropped.map((old) => old.revision) });
    } catch (err) {
      if (this.inflight !== flight) return;
      this.inflight = undefined;
      const retryAnalysis = err instanceof AnalysisRetryError;
      if (!retryAnalysis) this.ports.cancel(intent);
      const error = err instanceof Error ? err.message : 'Revision failed.';
      this.publish(undefined, { paint, error, requestId: intent.requestId, ...(retryAnalysis ? { retryAnalysis: true } : {}) });
      this.ports.audit?.('edit.failed', { intent, error });
    }
  };

  private abort(reason: string) {
    const flight = this.inflight;
    if (!flight) return;
    this.inflight = undefined;
    flight.abort.abort();
    this.ports.cancel(flight.intent);
    this.ports.audit?.('edit.cancelled', { intent: flight.intent, reason });
  }

  cancel = (source = 'cancel button') => { this.abort(source); this.publish(); };
  retry = () => {
    const failure = this.view.failure;
    if (failure) void this.submit(failure.paint, failure.retryAnalysis
      ? { analysisRetryOf: failure.requestId } : { retryOf: failure.requestId });
  };

  step = (dir: -1 | 1, source = 'button') => {
    const before = this.active.revision;
    this.abort(dir === -1 ? 'undo' : 'redo');
    const next = this.stack[this.index + dir];
    if (next) {
      this.ports.select(next.audio);
      this.index += dir;
    }
    this.publish();
    this.ports.audit?.(dir === -1 ? 'history.undo' : 'history.redo', { source, fromRevision: before, toRevision: this.active.revision });
  };

  reset = (reason = 'reset') => {
    this.abort(reason);
    const previous = this.auditContext();
    if (this.stack.length > 1) this.ports.select(this.stack[0].audio);
    this.stack.splice(1).forEach((old) => this.ports.discard(old.audio));
    this.index = 0;
    this.ports.close(this.sessionId);
    this.sessionId = crypto.randomUUID();
    this.publish();
    this.ports.audit?.('session.reset', { reason, previous, nextSessionId: this.sessionId });
  };
}
