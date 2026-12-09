import { describe, expect, it, vi } from 'vitest';
import type { EditRequest, EditStatus, Paint, ReadyTake } from '../model/revise';
import { ReviseSession } from './reviseSession';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const paint: Paint = { startTick: 240000, endTick: 252480, target: { v: -0.1, a: -0.7, t: 0.72 } };

const assessment = { source: 'predicted' as const, startTick: paint.startTick, endTick: paint.endTick,
  keyframes: [{ time_seconds: 250, valence: 0.25, arousal: -0.25, tension: 0.5 }] };
const ready = (audioUrl: string): ReadyTake => ({ phase: 'ready', revision: 'fixture', audioUrl, assessment });

function setup() {
  const proposal = deferred<ReadyTake>(), prepared = deferred<string>();
  const ports = {
    request: vi.fn((_intent: EditRequest, _signal: AbortSignal, progress: (status: EditStatus) => void) => {
      progress({ phase: 'rendering' });
      return proposal.promise;
    }),
    prepare: vi.fn(() => prepared.promise),
    select: vi.fn(),
    discard: vi.fn(),
    cancel: vi.fn(),
    close: vi.fn(),
  };
  const session = new ReviseSession('baseline.wav', ports);
  return { session, ports, proposal, prepared };
}

describe('Revise session', () => {
  it('submits once, keeps the original during render/loading, and restores exact takes on undo/redo', async () => {
    const { session, ports, proposal, prepared } = setup();
    const editing = session.submit(paint);
    await session.submit(paint);
    expect(ports.request).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().pending?.phase).toBe('rendering');
    expect(session.getSnapshot().paints).toEqual([]);
    proposal.resolve(ready('candidate.wav'));
    await Promise.resolve();
    expect(session.getSnapshot().pending?.phase).toBe('loading');
    expect(ports.select.mock.calls).toEqual([['baseline.wav']]);
    prepared.resolve('candidate.wav');
    await editing;
    expect(session.getSnapshot()).toMatchObject({ paints: [paint], assessments: [assessment], canUndo: true, canRedo: false });
    session.step(-1);
    expect(ports.select).toHaveBeenLastCalledWith('baseline.wav');
    expect(session.getSnapshot().paints).toEqual([]);
    session.step(1);
    expect(ports.select).toHaveBeenLastCalledWith('candidate.wav');
    expect(session.getSnapshot().paints).toEqual([paint]);
    expect(ports.request).toHaveBeenCalledTimes(1);
  });

  it('keeps a drawing as the pending target and installs only the sealed mood with its audio', async () => {
    const { session, ports, proposal, prepared } = setup();
    const drawing = { ...paint, tensionCurve: [{ tick: paint.startTick, t: 0.72 }, { tick: paint.endTick, t: 0.1 }] };
    const base = { duration_seconds: 407, keyframes: assessment.keyframes };
    const actual = { ...assessment, keyframes: drawing.tensionCurve.map(({ tick, t }) => ({
      time_seconds: tick / 960, valence: 0.25, arousal: -0.25, tension: t,
    })) };
    const editing = session.submit(drawing);
    expect(ports.request.mock.calls[0][0]).toMatchObject(drawing);
    expect(session.getSnapshot()).toMatchObject({ pending: { paint: drawing }, assessments: [] });
    proposal.resolve({ phase: 'ready', revision: 'fixture', audioUrl: 'drawn.wav', mood: { base, spans: [actual] } });
    await Promise.resolve();
    expect(session.getSnapshot()).toMatchObject({ pending: { phase: 'loading' }, assessments: [] });
    expect(ports.select.mock.calls).toEqual([['baseline.wav']]);
    prepared.resolve('drawn.wav');
    await editing;
    expect(ports.select).toHaveBeenLastCalledWith('drawn.wav');
    expect(session.getSnapshot()).toMatchObject({ moodBase: base, assessments: [actual] });
    session.step(-1);
    expect(session.getSnapshot().assessments).toEqual([]);
  });

  it('uses the full mood supplied by each sealed take and restores it on undo', async () => {
    const { session, ports, prepared } = setup();
    prepared.resolve('take-A');
    const base = { duration_seconds: 407, keyframes: assessment.keyframes };
    const next = { ...assessment, startTick: paint.endTick, endTick: paint.endTick + 120,
      keyframes: [{ ...assessment.keyframes[0], time_seconds: paint.endTick / 960, tension: 0.73 }] };
    ports.request.mockResolvedValueOnce({ phase: 'ready', revision: 'fixture', audioUrl: 'take-A', mood: { base, spans: [assessment] } });
    await session.submit(paint);
    ports.prepare.mockResolvedValue('take-B');
    ports.request.mockResolvedValueOnce({ phase: 'ready', revision: 'fixture', audioUrl: 'take-B', mood: { base, spans: [assessment, next] } });
    await session.submit({ ...paint, startTick: next.startTick, endTick: next.endTick });
    expect(session.getSnapshot()).toMatchObject({ moodBase: base, assessments: [assessment, next] });
    session.step(-1);
    expect(session.getSnapshot()).toMatchObject({ moodBase: base, assessments: [assessment] });
    expect(ports.select).toHaveBeenLastCalledWith('take-A');
  });

  it('shows only the new paint when a replay branches from the original, while retaining undo', async () => {
    const { session, ports } = setup();
    const replay = { ...paint, startTick: paint.endTick, endTick: paint.endTick + 120 };
    ports.prepare.mockResolvedValueOnce('first.wav').mockResolvedValueOnce('replay.wav');
    ports.request.mockResolvedValueOnce(ready('first.wav'))
      .mockResolvedValueOnce({ ...ready('replay.wav'), baseRevision: 'original' });
    await session.submit(paint);
    await session.submit(replay);
    expect(session.getSnapshot().paints).toEqual([replay]);
    session.step(-1);
    expect(session.getSnapshot().paints).toEqual([paint]);
    expect(ports.select).toHaveBeenLastCalledWith('first.wav');
  });

  it('does not apply a late take after cancel, even during audio preparation', async () => {
    const { session, ports, proposal, prepared } = setup();
    const editing = session.submit(paint);
    proposal.resolve(ready('candidate.wav'));
    await Promise.resolve();
    session.cancel();
    prepared.resolve('candidate.wav');
    await editing;
    expect(ports.cancel).toHaveBeenCalledTimes(1);
    expect(ports.request.mock.calls[0][1].aborted).toBe(true);
    expect(ports.select.mock.calls).toEqual([['baseline.wav']]);
    expect(ports.discard).toHaveBeenCalledWith('candidate.wav');
    expect(session.getSnapshot().paints).toEqual([]);
  });

  it('leaves take and history untouched on failure and retries with a new job', async () => {
    const { session, ports, proposal } = setup();
    const editing = session.submit(paint);
    proposal.reject(new Error('Render failed'));
    await editing;
    expect(session.getSnapshot().failure).toEqual({ error: 'Render failed', paint, requestId: ports.request.mock.calls[0][0].requestId });
    expect(session.getSnapshot().pending).toBeUndefined();
    expect(ports.select.mock.calls).toEqual([['baseline.wav']]);
    session.retry();
    expect(ports.request).toHaveBeenCalledTimes(2);
    const [first, retried] = ports.request.mock.calls.map(([intent]) => intent);
    expect(retried.baseRevision).toBe(first.baseRevision);
    expect(retried.requestId).not.toBe(first.requestId);
    session.cancel();
  });

  it('parents edits on the selected take, drops the redo branch, and resets on video replacement', async () => {
    const { session, ports, proposal, prepared } = setup();
    proposal.resolve(ready('url'));
    prepared.resolve('take-A');
    await session.submit(paint);
    const first = ports.request.mock.calls[0][0];
    ports.prepare.mockResolvedValue('take-B');
    await session.submit(paint);
    expect(ports.request.mock.calls[1][0].baseRevision).toBe(first.requestId);
    session.step(-1);
    ports.prepare.mockResolvedValue('take-C');
    await session.submit(paint);
    expect(ports.discard).toHaveBeenCalledWith('take-B');
    expect(session.getSnapshot().canRedo).toBe(false);
    session.reset();
    expect(ports.close).toHaveBeenCalledWith(first.sessionId);
    expect(ports.select).toHaveBeenLastCalledWith('baseline.wav');
    expect(session.getSnapshot()).toMatchObject({ revision: 'original', paints: [], canUndo: false });
  });
});
