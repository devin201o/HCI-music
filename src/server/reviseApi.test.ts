import { describe, expect, it, vi } from 'vitest';
import { paintBounds, type EditRequest } from '../model/revise';
import { readEditReply } from './reviseAgent';
import { byteRange, validateIntent } from './reviseApi';
import { ReviseJobs, type TakeFiles } from './reviseJobs';

const intent: EditRequest = {
  sessionId: '11111111-1111-4111-8111-111111111111',
  requestId: '22222222-2222-4222-8222-222222222222',
  baseRevision: 'original',
  startTick: 240000, endTick: 252480, target: { v: -0.05, a: -0.45, t: 0.65 },
};
const baseline = { midi: '/base.mid', wav: '/base.wav' };
const candidate = { midi: '/candidate.mid', wav: '/candidate.wav', assessments: [{
  source: 'predicted' as const, startTick: 240000, endTick: 252480, keyframes: [{ time_seconds: 250, valence: 0, arousal: 0, tension: 0.5 }],
}] };
const next = '33333333-3333-4333-8333-333333333333';

describe('paint request and reply contracts', () => {
  it('normalizes a backward stroke and snaps/clamps both ends', () => {
    expect(paintBounds(263.01, 250.04, 407)).toEqual({ startTick: 240000, endTick: 252480 });
    expect(paintBounds(9.9, 20, 10.1)).toEqual({ startTick: 9480, endTick: 9600 });
    expect(paintBounds(0, 80, 100).endTick).toBe(32 * 960);
    expect(validateIntent(intent, 407)).toEqual(intent);
    expect(() => validateIntent({ ...intent, endTick: 252481 }, 407)).toThrow('musical grid');
    expect(() => validateIntent({ ...intent, target: { ...intent.target, a: Infinity } }, 407)).toThrow('mood target');
    expect(() => validateIntent(intent, 262)).toThrow('musical grid');
    expect(() => validateIntent({ ...intent, baseRevision: '../../composition' }, 407)).toThrow('revision IDs');
  });
  it('validates the submitted tension curve, including both end knots', () => {
    const tensionCurve = [{ tick: intent.startTick, t: 0.25 }, { tick: intent.startTick + 120, t: 1 }, { tick: intent.endTick, t: 0 }];
    expect(validateIntent({ ...intent, tensionCurve }, 407)).toEqual({ ...intent, target: { ...intent.target, t: 0.25 }, tensionCurve });
    for (const invalid of [null, tensionCurve.slice(0, 2), [tensionCurve[1], tensionCurve[0], tensionCurve[2]],
      [tensionCurve[0], { ...tensionCurve[1], tick: intent.startTick + 1 }, tensionCurve[2]],
      [tensionCurve[0], { ...tensionCurve[1], t: Infinity }, tensionCurve[2]]]) {
      expect(() => validateIntent({ ...intent, tensionCurve: invalid }, 407)).toThrow('tension curve');
    }
  });
  it('validates model track IDs and body shape before the MIDI worker', () => {
    const reply = (tracks: unknown) => ({ choices: [{ message: { content: JSON.stringify({ tracks }) } }] });
    const track = { id: 'Clarinet', body: 'C4 q' };
    expect(readEditReply(reply([track]), ['Clarinet'])).toEqual({ Clarinet: 'C4 q' });
    expect(() => readEditReply(reply([track, track]), ['Brass', 'Clarinet'])).toThrow('distinct known track');
    expect(() => readEditReply(reply([track]), ['Pizzicato'])).toThrow('known track');
    expect(() => readEditReply(reply([]), ['Pizzicato'])).toThrow('changed tracks');
  });
  it('serves seekable ranges including suffix and open-ended requests', () => {
    expect(byteRange('bytes=0-1023', 2000)).toEqual([0, 1023]);
    expect(byteRange('bytes=1024-', 2000)).toEqual([1024, 1999]);
    expect(byteRange('bytes=-256', 2000)).toEqual([1744, 1999]);
    expect(byteRange('bytes=5000-', 2000)).toBeNull();
    expect(byteRange('bytes=10-5', 2000)).toBeNull();
  });
});

describe('revise jobs', () => {
  it('deduplicates IDs and publishes only after rendering', async () => {
    let finish!: (files: TakeFiles) => void;
    const runner = vi.fn((_i, _p, _s, render: () => void) => {
      render();
      return new Promise<TakeFiles>((resolve) => { finish = resolve; });
    });
    const jobs = new ReviseJobs(baseline, runner);
    jobs.submit(intent);
    expect(jobs.submit(intent)).toEqual({ phase: 'rendering' });
    expect(runner).toHaveBeenCalledTimes(1);
    expect(() => jobs.submit({ ...intent, endTick: intent.endTick - 120 })).toThrow('different edit');
    expect(() => jobs.submit({ ...intent, requestId: next })).toThrow('previous revision');
    expect(jobs.take(intent.sessionId, intent.requestId)).toBeUndefined();
    finish(candidate);
    await Promise.resolve();
    expect(jobs.status(intent.sessionId, intent.requestId)).toMatchObject({ phase: 'ready' });
    expect(jobs.take(intent.sessionId, intent.requestId)).toEqual(candidate);
    jobs.submit({ ...intent, requestId: next, baseRevision: intent.requestId });
    expect(runner.mock.calls[1][1]).toBe(candidate);
    finish(candidate);
    await jobs.close();
  });
  it('rejects late publication after cancellation, including a DELETE before POST', async () => {
    const runner = vi.fn(async (_i, _p, signal: AbortSignal) => {
      expect(signal.aborted).toBe(false);
      await Promise.resolve();
      expect(signal.aborted).toBe(true);
      return candidate;
    });
    const jobs = new ReviseJobs(baseline, runner);
    jobs.cancel(intent.sessionId, next);
    expect(jobs.submit({ ...intent, requestId: next })).toEqual({ phase: 'cancelled' });
    expect(runner).not.toHaveBeenCalled();
    jobs.submit(intent);
    jobs.cancel(intent.sessionId, intent.requestId);
    await Promise.resolve();
    expect(jobs.status(intent.sessionId, intent.requestId)).toEqual({ phase: 'cancelled' });
    expect(jobs.take(intent.sessionId, intent.requestId)).toBeUndefined();
    await jobs.close();
  });
  it('does not create a playable take on render failure', async () => {
    const jobs = new ReviseJobs(baseline, async () => { throw new Error('Render failed'); });
    jobs.submit(intent);
    await Promise.resolve();
    expect(jobs.status(intent.sessionId, intent.requestId)).toEqual({ phase: 'failed', error: 'Render failed' });
    expect(jobs.take(intent.sessionId, intent.requestId)).toBeUndefined();
    await jobs.close();
  });
});
