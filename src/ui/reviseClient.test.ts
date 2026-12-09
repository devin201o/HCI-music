import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditRequest, ReadyTake } from '../model/revise';
import { requestRevision } from './reviseClient';

const intent: EditRequest = { sessionId: 'session', requestId: 'request', baseRevision: 'original', startTick: 120, endTick: 240,
  target: { v: 0.2, a: -0.2, t: 0.6 } };
const ready: ReadyTake = { phase: 'ready', revision: intent.requestId, audioUrl: '/api/revise/takes/session/request.wav',
  assessment: { source: 'predicted', startTick: 120, endTick: 240, keyframes: [{ time_seconds: 0.125, valence: 0.2, arousal: -0.2, tension: 0.6 }] } };

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('Revise status polling', () => {
  it('reconnects to the same job after a short outage without submitting a second goal', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ phase: 'rendering' }))
      .mockRejectedValueOnce(new TypeError('Disconnected')).mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(ready));
    vi.stubGlobal('fetch', fetch);
    const progress = vi.fn();
    const request = requestRevision(intent, new AbortController().signal, progress);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(request).resolves.toEqual(ready);
    expect(progress).toHaveBeenCalledWith({ phase: 'rendering' });
    expect(fetch.mock.calls.map(([url, options]) => [url, options.method])).toEqual([
      ['/api/revise/jobs', 'POST'], ...Array.from({ length: 3 }, () => ['/api/revise/jobs/session/request', undefined]),
    ]);
  });
});
