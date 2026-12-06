import { rm } from 'node:fs/promises';
import { BASE_REVISION, REVISE_API, type RevisionMoodSpan, type EditRequest, type EditStatus } from '../model/revise';

export class ReviseHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export interface TakeFiles { midi: string; wav: string; directory?: string; assessments?: RevisionMoodSpan[]; phraseMap?: string }
export type StagedTake = TakeFiles & { directory: string };
export class AssessmentFailed extends Error {
  constructor(readonly take: StagedTake, message: string) { super(message); }
}
export type RunEdit = (intent: EditRequest, parent: TakeFiles, signal: AbortSignal,
  progress: (phase?: 'rendering' | 'analyzing') => void, staged?: StagedTake) => Promise<TakeFiles>;

interface Job {
  intent: EditRequest;
  controller: AbortController;
  status: EditStatus;
  files?: TakeFiles;
  staged?: StagedTake;
  done?: Promise<void>;
}
interface Session {
  closed: boolean;
  jobs: Map<string, Job>;
  cancelled: Set<string>;
}
const running = (job: Job) => job.status.phase === 'revising' || job.status.phase === 'rendering' || job.status.phase === 'analyzing';
const cleanup = async (files?: TakeFiles) => {
  if (files?.directory) await rm(files.directory, { recursive: true, force: true });
};

/** One in-flight edit per video session. The client selects a branch by naming a stored parent. */
export class ReviseJobs {
  private sessions = new Map<string, Session>();
  private active = 0;
  constructor(private baseline: TakeFiles, private run: RunEdit) {}

  private session(id: string) {
    let session = this.sessions.get(id);
    if (!session) {
      if (this.sessions.size >= 256) throw new ReviseHttpError(429, 'Session limit reached. Restart the dev server.');
      this.sessions.set(id, session = { closed: false, jobs: new Map(), cancelled: new Set() });
    }
    return session;
  }

  submit(intent: EditRequest) {
    const { sessionId, requestId, baseRevision } = intent;
    const session = this.session(sessionId);
    if (session.closed || session.cancelled.has(requestId)) return { phase: 'cancelled' } as const;
    const existing = session.jobs.get(requestId);
    if (existing) {
      if (JSON.stringify(existing.intent) !== JSON.stringify(intent)) throw new ReviseHttpError(409, 'Request ID already used for a different edit.');
      return existing.status;
    }
    const parent = this.parent(session, baseRevision);
    this.requireIdle(session);
    if (session.jobs.size >= 32) throw new ReviseHttpError(429, 'This session reached its edit limit. Load the video again to start fresh.');
    const job: Job = { intent, controller: new AbortController(), status: { phase: 'revising' } };
    session.jobs.set(requestId, job);
    return this.start(job, parent);
  }

  retryAnalysis(sessionId: string, requestId: string) {
    const session = this.sessions.get(sessionId);
    const job = session?.jobs.get(requestId);
    if (!session || session.closed || !job) throw new ReviseHttpError(404, 'Revision no longer available.');
    if (job.status.phase === 'analyzing' || job.status.phase === 'ready') return job.status;
    if (job.status.phase !== 'failed' || !job.staged) throw new ReviseHttpError(409, 'No rendered take to analyze.');
    this.requireIdle(session);
    const parent = this.parent(session, job.intent.baseRevision);
    const staged = job.staged;
    job.staged = undefined;
    job.controller = new AbortController();
    job.status = { phase: 'analyzing' };
    return this.start(job, parent, staged);
  }

  private parent(session: Session, revision: string) {
    const parent = revision === BASE_REVISION ? this.baseline : session.jobs.get(revision)?.files;
    if (!parent) throw new ReviseHttpError(409, 'That take is no longer available. Reload the video to start again.');
    return parent;
  }

  private requireIdle(session: Session) {
    if ([...session.jobs.values()].some(running)) throw new ReviseHttpError(409, 'Finish or cancel the previous revision first.');
    if (this.active >= 2) throw new ReviseHttpError(429, 'The revision service is busy. Try again in a moment.');
  }

  private start(job: Job, parent: TakeFiles, staged?: StagedTake) {
    this.active++;
    job.done = this.execute(job, parent, staged);
    return job.status;
  }

  private async execute(job: Job, parent: TakeFiles, staged?: StagedTake) {
    try {
      const files = await this.run(job.intent, parent, job.controller.signal, (phase = 'rendering') => {
        if (running(job)) job.status = { phase };
      }, staged);
      const assessment = files.assessments?.at(-1);
      if (!running(job) || !assessment) {
        await cleanup(files);
        if (running(job)) throw new Error('Revision did not produce a mood trajectory.');
        return;
      }
      job.files = files;
      const { requestId, sessionId } = job.intent;
      job.status = { phase: 'ready', revision: requestId, audioUrl: `${REVISE_API}/takes/${sessionId}/${requestId}.wav`, assessment };
    } catch (err) {
      if (err instanceof AssessmentFailed) {
        if (!running(job)) await cleanup(err.take);
        else {
          job.staged = err.take;
          job.status = { phase: 'failed', error: err.message, retryAnalysis: true };
        }
      } else if (running(job)) job.status = { phase: 'failed', error: err instanceof Error ? err.message : 'Revision failed.' };
    } finally {
      this.active--;
    }
  }

  status(sessionId: string, requestId: string): EditStatus {
    const session = this.sessions.get(sessionId);
    if (session?.closed || session?.cancelled.has(requestId)) return { phase: 'cancelled' };
    const job = session?.jobs.get(requestId);
    if (!job) throw new ReviseHttpError(404, 'Revision not found. The dev server may have restarted.');
    return job.status;
  }

  take(sessionId: string, revision: string) {
    const session = this.sessions.get(sessionId);
    if (!session?.closed) return session?.jobs.get(revision)?.files;
  }

  cancel(sessionId: string, requestId: string) {
    const session = this.session(sessionId);
    const job = session.jobs.get(requestId);
    if (job && running(job)) {
      job.status = { phase: 'cancelled' };
      job.controller.abort();
    } else if (!job && !session.closed) {
      // An aborted POST can arrive after its DELETE. Don't start the model in that case.
      if (session.cancelled.size < 32) session.cancelled.add(requestId);
    }
  }

  async closeSession(id: string) {
    const session = this.session(id);
    session.closed = true;
    const jobs = [...session.jobs.values()];
    for (const job of jobs) this.cancel(id, job.intent.requestId);
    await Promise.all(jobs.map((job) => job.done));
    session.jobs.clear();
    session.cancelled.clear();
    await Promise.all(jobs.map((job) => cleanup(job.files ?? job.staged)));
  }

  async close() {
    await Promise.all([...this.sessions.keys()].map((id) => this.closeSession(id)));
  }
}
