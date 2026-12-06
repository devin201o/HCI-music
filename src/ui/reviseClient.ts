import { REVISE_API, type EditRequest, type EditStatus } from '../model/revise';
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

export async function requestRevision(intent: EditRequest, signal: AbortSignal, onProgress: (status: EditStatus) => void) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(220_000)]);
  const send = () => fetch(`${REVISE_API}/jobs`, {
    method: 'POST',
    headers: { ...reviseAuditHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(intent),
    signal,
  });
  let result = await status(await send().catch(() => send())); // Same request ID if the POST response was lost.
  while (result.phase === 'revising' || result.phase === 'rendering') {
    onProgress(result);
    await wait(450, signal);
    result = await status(await fetch(job(intent), { headers: reviseAuditHeaders(), signal }));
  }
  if (result.phase === 'failed') throw new Error(result.error);
  if (result.phase !== 'ready') throw new Error('Revision cancelled or unavailable.');
  if (result.revision !== intent.requestId || result.audioUrl !== `${REVISE_API}/takes/${intent.sessionId}/${intent.requestId}.wav`) {
    throw new Error('The revision response did not match this paint stroke.');
  }
  return result.audioUrl;
}

export const cancelRevision = (intent: EditRequest) => {
  void fetch(job(intent), { method: 'DELETE', headers: reviseAuditHeaders(), keepalive: true }).catch(() => {});
};
export const closeRevisionSession = (sessionId: string) => {
  void fetch(`${REVISE_API}/sessions/${sessionId}`, { method: 'DELETE', headers: reviseAuditHeaders(), keepalive: true }).catch(() => {});
};
