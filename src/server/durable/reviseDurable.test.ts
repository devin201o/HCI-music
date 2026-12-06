import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BASE_REVISION, type EditRequest } from '../../model/revise';
import { draftLayout, splitAtPaintEdges } from './phraseDraft';
import { DurableReviseJobs } from './reviseDurable';
import type { RenderWav } from './renderScore';
import { compilePhraseSlice } from './vendor/phraseslice/phrase-slice';

const seed = readFileSync('scripts/revise/fixtures/phraseslices_score.txt', 'utf8');
const intent: EditRequest = { sessionId: 'f6825f20-7efc-4d28-a160-0c277dac6339', requestId: 'e94aa7b8-90bd-45fc-b31b-5d93d51312de',
  baseRevision: BASE_REVISION, startTick: 205560, endTick: 216720, target: { v: 0.63, a: -0.43, t: 0.92 } };
const second = { ...intent, requestId: 'ddf35656-82e1-4ae9-9760-49abf35eeed1', baseRevision: intent.requestId };
const branch = { ...intent, requestId: 'f8247d49-222c-4904-8673-85b8f64fbd17' };
const draft = splitAtPaintEdges(seed, intent);
const layout = draftLayout(draft, intent);
const part = draft.split('\n')[[...layout.parts][2] - 1];
const good = '    Pizzicato: r e D2 q v47 r h r s';
const branchPart = good.replace('D2', 'E2');
const followPart = good.replace('D2', 'F2');
const turn = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' });
const edit = (version: number, oldText: string, newText: string) => turn('edit', {
  expectedVersion: version, replacements: [{ oldText, newText }], prediction: [{ tick: intent.startTick, ...intent.target }],
});
const seal = (version: number) => turn('goal_complete', { expectedVersion: version });
const read = turn('read', { startLine: 0 });

function harnessOptions(directory: string, render: RenderWav) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const log = vi.fn();
  return { faux, log, options: { directory, seed, render, log, models, model: { provider: 'faux', modelId: 'faux-1' } } };
}
const testWav: RenderWav = async (_midi, wav) => {
  const header = Buffer.alloc(48);
  header.write('RIFF', 0);
  header.writeUInt32LE(header.length - 8, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(44100, 24);
  header.writeUInt32LE(88200, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(4, 40);
  await writeFile(wav, header);
};
const phase = async (service: DurableReviseJobs, request: EditRequest, expected: string) => {
  await vi.waitFor(async () => expect((await service.status(request.sessionId, request.requestId)).phase).toBe(expected), { timeout: 6000, interval: 25 });
};

describe('SQLite Revise backend', () => {
  it('blocks a one-beat-over draft, repairs in the same goal, and resumes a sealed render without another edit run', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'arc-score-recovery-'));
    let renders = 0;
    let start!: () => void;
    const rendering = new Promise<void>(resolve => { start = resolve; });
    const { faux, log, options } = harnessOptions(directory, async (midi, wav, signal) => {
      if (++renders > 1) { await testWav(midi, wav, signal); return; }
      start();
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    });
    let service = await DurableReviseJobs.open(options);
    try {
      faux.setResponses([read, edit(1, part, `${good} r q`), seal(2), edit(2, `${good} r q`, good), seal(3)]);
      expect(await service.submit(intent)).toEqual({ phase: 'revising' });
      await rendering;
      expect(await service.submit(intent)).toEqual({ phase: 'rendering' });
      expect(await service.take(intent.sessionId, intent.requestId)).toBeUndefined();
      await expect(service.submit({ ...intent, endTick: intent.endTick - 120 })).rejects.toThrow('different edit');
      await expect(service.submit(second)).rejects.toThrow('previous revision');
      expect(faux.state.callCount).toBe(5);
      await service.close();
      service = await DurableReviseJobs.open(options);
      await phase(service, intent, 'ready');
      expect(await service.submit(intent)).toEqual(await service.status(intent.sessionId, intent.requestId));
      expect(faux.state.callCount).toBe(5);
      expect(renders).toBe(2); // The first render was interrupted; only the recovered one finished.
      const first = await service.take(intent.sessionId, intent.requestId);
      expect((await readFile(first!.wav)).subarray(8, 12).toString()).toBe('WAVE');
      const expected = draft.replace(part, good);
      expect(await readFile(first!.midi)).toEqual(Buffer.from(compilePhraseSlice(expected)));
      expect(log.mock.calls.filter(([event]) => event === 'durable.ready')).toMatchObject([
        ['durable.ready', { requestId: intent.requestId, toolRounds: 5, lintFailures: 2 }],
      ]);

      faux.setResponses([read, edit(1, good, followPart), seal(2)]);
      await service.submit(second);
      await phase(service, second, 'ready');
      const follow = await service.take(second.sessionId, second.requestId);
      expect(await readFile(follow!.midi)).toEqual(Buffer.from(compilePhraseSlice(expected.replace(good, followPart))));
      faux.setResponses([read, edit(1, part, branchPart), seal(2)]);
      await service.submit(branch); // Undo to original and paint: the first revision's pitches must not leak in.
      await phase(service, branch, 'ready');
      const branched = await service.take(branch.sessionId, branch.requestId);
      expect(await readFile(branched!.midi)).toEqual(Buffer.from(compilePhraseSlice(draft.replace(part, branchPart))));
      const admissions = log.mock.calls.filter(([event]) => event === 'durable.admitted').map(([, data]) => data);
      expect(admissions.map(r => r.baseRevision)).toEqual([BASE_REVISION, intent.requestId, BASE_REVISION]);
      expect(new Set(admissions.map(r => r.conversationId)).size).toBe(1);
    } finally {
      await service.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);

  it('keeps cancelled, unsealed and reset drafts out of the take history', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'arc-score-cancel-'));
    let entered!: () => void, release!: () => void;
    const working = new Promise<void>(resolve => { entered = resolve; });
    const finish = new Promise<void>(resolve => { release = resolve; });
    const { faux, options } = harnessOptions(directory, async (midi, wav, signal) => {
      entered();
      await finish; // Simulate a renderer finishing even after cancellation.
      await testWav(midi, wav, signal);
    });
    const service = await DurableReviseJobs.open(options);
    try {
      await service.cancel(branch.sessionId, branch.requestId); // DELETE before POST
      expect(await service.submit(branch)).toEqual({ phase: 'cancelled' });
      faux.setResponses([fauxAssistantMessage('I finished editing.')]);
      await service.submit({ ...branch, requestId: '04cdada4-9c2e-4819-b98b-e2263f5728fa' });
      await phase(service, { ...branch, requestId: '04cdada4-9c2e-4819-b98b-e2263f5728fa' }, 'failed');
      faux.setResponses([edit(1, part, good), seal(2)]);
      await service.submit(intent);
      await working;
      await service.cancel(intent.sessionId, intent.requestId);
      release();
      expect(await service.status(intent.sessionId, intent.requestId)).toEqual({ phase: 'cancelled' });
      expect(await service.take(intent.sessionId, intent.requestId)).toBeUndefined();
      await service.closeSession(intent.sessionId);
      expect(await service.submit(second)).toEqual({ phase: 'cancelled' });
      expect(await service.take(intent.sessionId, intent.requestId)).toBeUndefined();
    } finally {
      release();
      await service.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 15_000);
});
