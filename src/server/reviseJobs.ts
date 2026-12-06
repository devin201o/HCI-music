import { rm } from 'node:fs/promises';
import { BASE_REVISION, REVISE_API, type EditRequest, type EditStatus } from '../model/revise';

export class ReviseHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export interface TakeFiles { midi: string; wav: string; directory?: string }
export type RunEdit = (intent: EditRequest, parent: TakeFiles, signal: AbortSignal,
  rendering: () => void) => Promise<TakeFiles>;

interface Job {
  intent: EditRequest;
  controller: AbortController;
  status: EditStatus;
  files?: TakeFiles;
  done?: Promise<void>;
}
interface Session {
  closed: boolean;
  jobs: Map<string, Job>;
  cancelled: Set<string>;
}
const running = (job: Job) => job.status.phase === 'revising' || job.status.phase === 'rendering';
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
    const parent = baseRevision === BASE_REVISION ? this.baseline : session.jobs.get(baseRevision)?.files;
    if (!parent) throw new ReviseHttpError(409, 'That take is no longer available. Reload the video to start again.');
    if ([...session.jobs.values()].some(running)) throw new ReviseHttpError(409, 'Finish or cancel the previous revision first.');
    if (this.active >= 2) throw new ReviseHttpError(429, 'The renderer is busy. Try again in a moment.');
    if (session.jobs.size >= 32) throw new ReviseHttpError(429, 'This session reached its edit limit. Load the video again to start fresh.');
    const job: Job = { intent, controller: new AbortController(), status: { phase: 'revising' } };
    session.jobs.set(requestId, job);
    this.active++;
    job.done = this.execute(job, parent);
    return job.status;
  }

  private async execute(job: Job, parent: TakeFiles) {
    try {
      const files = await this.run(job.intent, parent, job.controller.signal, () => {
        if (running(job)) job.status = { phase: 'rendering' };
      });
      if (!running(job)) { await cleanup(files); return; }
      job.files = files;
      const { requestId, sessionId } = job.intent;
      job.status = { phase: 'ready', revision: requestId, audioUrl: `${REVISE_API}/takes/${sessionId}/${requestId}.wav` };
    } catch (err) {
      if (running(job)) job.status = { phase: 'failed', error: err instanceof Error ? err.message : 'Revision failed.' };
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
    await Promise.all(jobs.map((job) => cleanup(job.files)));
  }

  async close() {
    await Promise.all([...this.sessions.keys()].map((id) => this.closeSession(id)));
  }
}
