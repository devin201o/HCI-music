import { AnalysisRetryError, REVISE_API, type EditRequest, type EditStatus } from '../model/revise';
import { reviseAuditHeaders } from './reviseAuditClient';

const job = (intent: EditRequest) => `${REVISE_API}/jobs/${intent.sessionId}/${intent.requestId}`;
const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(signal.reason); return; }
  const abort = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
  signal.addEventListener('abort', abort, { once: true });
});

async function status(res: Response): Promise<EditStatus> {
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) throw new Error(json?.error ?? 'Revision service unavailable. Use the Vite dev server.');
  return json;
}

export async function requestRevision(intent: EditRequest, signal: AbortSignal, onProgress: (status: EditStatus) => void, analysisRetry = false) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(360_000)]);
  const send = () => fetch(`${REVISE_API}/jobs`, {
    method: 'POST',
    headers: { ...reviseAuditHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(intent),
    signal,
  });
  const get = async () => {
    // Keep polling the known job through a brief dev-server restart. Don't resubmit a goal or retry a 404.
    const until = Date.now() + 25_000;
    for (;;) {
      try {
        const response = await fetch(job(intent), { headers: reviseAuditHeaders(), signal });
        if (![502, 503, 504].includes(response.status) || Date.now() >= until) return response;
        await response.body?.cancel();
      } catch (error) {
        if (signal.aborted || Date.now() >= until) throw error;
      }
      await wait(600, signal);
    }
  };
  const start = analysisRetry
    ? fetch(`${job(intent)}/retry-analysis`, { method: 'POST', headers: reviseAuditHeaders(), signal }).catch(get)
    : send().catch(send); // Same request ID if the POST response was lost.
  let result = await status(await start);
  while (result.phase === 'revising' || result.phase === 'rendering' || result.phase === 'analyzing') {
    onProgress(result);
    await wait(600, signal);
    result = await status(await get());
  }
  if (result.phase === 'failed') {
    if (result.retryAnalysis) throw new AnalysisRetryError(result.error);
    throw new Error(result.error);
  }
  if (result.phase !== 'ready') throw new Error('Revision cancelled or unavailable.');
  if (result.revision !== intent.requestId || result.audioUrl !== `${REVISE_API}/takes/${intent.sessionId}/${intent.requestId}.wav`) {
    throw new Error('The revision response did not match this paint stroke.');
  }
  const latest = result.mood ? result.mood.spans?.at(-1) : result.assessment;
  if (latest?.startTick !== intent.startTick || latest.endTick !== intent.endTick || !latest.keyframes?.length
    || (result.mood && !result.mood.base?.keyframes?.length)) throw new Error('This take did not include a mood trajectory.');
  return result;
}

export const cancelRevision = (intent: EditRequest, replay = false) => {
  void fetch(`${job(intent)}${replay ? '?replay=true' : ''}`, { method: 'DELETE', headers: reviseAuditHeaders(), keepalive: true }).catch(() => {});
};
export const closeRevisionSession = (sessionId: string) => {
  void fetch(`${REVISE_API}/sessions/${sessionId}`, { method: 'DELETE', headers: reviseAuditHeaders(), keepalive: true }).catch(() => {});
};
