import { reviseMode } from '../config/wizard';
import { REVISE_API } from '../model/revise';

const clientId = reviseMode ? crypto.randomUUID() : '';
const endpoint = `${REVISE_API}/events`;
const actions: { seq: number; at: string; kind: string; params: object; context: object }[] = [];
let context: () => object = () => ({});
let seq = 0;
let holds = 0;
let sending = false;
let timer: ReturnType<typeof setTimeout> | undefined;

export const reviseAuditHeaders = () => ({ 'X-Arc-Client': clientId });

export function bindReviseAudit(getContext: () => object) {
  context = getContext;
  return () => { context = () => ({}); };
}

function schedule(delay = 300) {
  if (timer || holds || sending || !actions.length) return;
  timer = setTimeout(() => { timer = undefined; void send(); }, delay);
}

function batch(from = 0) {
  let count = Math.min(48, actions.length - from);
  let payload = '';
  while (count > 0) {
    payload = JSON.stringify({ clientId, actions: actions.slice(from, from + count) });
    if (new TextEncoder().encode(payload).length < 48 * 1024 || count === 1) break;
    count = Math.floor(count / 2);
  }
  return { count, payload };
}

async function send() {
  if (holds || sending || !actions.length) return;
  sending = true;
  const { count, payload } = batch();
  let delay = 0;
  try {
    const res = await fetch(endpoint, { method: 'POST', headers: { ...reviseAuditHeaders(), 'Content-Type': 'application/json' },
      body: payload, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    actions.splice(0, count);
  } catch (err) {
    // Keep the original sequence IDs when retrying after a lost acknowledgment.
    console.warn('Could not send Revise audit events; will retry.', err);
    delay = 2000;
  } finally {
    sending = false;
    schedule(delay);
  }
}

export function auditRevise(kind: string, params: object = {}) {
  if (!reviseMode) return;
  actions.push({ seq: ++seq, at: new Date().toISOString(), kind, params, context: context() });
  schedule();
}

/** Keep audit uploads, as well as the edit request itself, off the wire during a paint stroke. */
export function holdReviseAudit() {
  holds++;
  if (timer) { clearTimeout(timer); timer = undefined; }
  return () => { holds--; schedule(); };
}

export function flushReviseAuditOnExit() {
  // Also include unacknowledged events. (clientId, seq) ties any duplicates together.
  let from = 0;
  while (from < actions.length) {
    const { count, payload } = batch(from);
    if (!navigator.sendBeacon(endpoint, new Blob([payload], { type: 'application/json' }))) break;
    from += count;
  }
}
