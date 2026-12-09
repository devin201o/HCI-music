import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BASE_REVISION, TICKS_PER_SECOND, type EditRequest, type ScoreMood } from '../../model/revise';
import { REPLAY_ADDENDUM_RANGE, REPLAY_RANGE, REPLAY_VIDEO_KEY, WICKED_GLEE_TARGET } from '../../model/reviseReplay';
import { formatMoodLine, ORIGINAL_SCORE_FILE, parseScoreMood, SCORE_FILE } from '../../model/scoreMood';
import { ACTUALIZE_TENSION_GOAL, formatTensionRequest, TENSION_REQUEST_PREFIX } from '../../model/tensionCurve';
import { moodAtTime } from '../../ui/timeline/TrajectoryLayer';
import { demoReplayProvider } from './demoReplay';
import { draftLayout, openDraft } from './phraseDraft';
import { DurableReviseJobs } from './reviseDurable';
import type { RenderWav } from './renderScore';
import { scoreHash } from './scoreTools';
import { compilePhraseSlice } from './vendor/phraseslice/phrase-slice';

const seed = readFileSync('scripts/revise/fixtures/phraseslices_score.txt', 'utf8');
const intent: EditRequest = { sessionId: 'f6825f20-7efc-4d28-a160-0c277dac6339', requestId: 'e94aa7b8-90bd-45fc-b31b-5d93d51312de',
  baseRevision: BASE_REVISION, startTick: 205560, endTick: 216720, target: { v: 0.63, a: -0.43, t: 0.92 } };
const second = { ...intent, requestId: 'ddf35656-82e1-4ae9-9760-49abf35eeed1', baseRevision: intent.requestId,
  startTick: 240000, endTick: 241920, target: { v: 0.1, a: 0.4, t: 0.2 } };
const branch = { ...intent, requestId: 'f8247d49-222c-4904-8673-85b8f64fbd17', baseRevision: intent.requestId,
  startTick: 207360, endTick: 210240, target: { v: 0.3, a: -0.1, t: 0.44 } };
const draft = openDraft(seed, intent);
const layout = draftLayout(draft, intent);
const part = draft.split('\n')[[...layout.parts][2] - 1];
const good = '    Pizzicato: r e D2 q v47 r h r s';
const branchParentPart = '    Pizzicato: r q B1 q v104 r q C2 q v102 r q Eb2 q v102';
const branchPart = branchParentPart.replace('B1', 'A1');
const secondPart = '    Pizzicato: r q B1 q v110 r q C2 q v112';
const followPart = secondPart.replace('C2', 'F2');
const anchors = (request: EditRequest) => [{ tick: request.startTick, ...request.target }];
const firstMood = formatMoodLine(intent, [...anchors(intent), { tick: 207360, ...intent.target, t: 0.8 }]);
const badMood = formatMoodLine(intent, [{ ...anchors(intent)[0], t: 1.1 }]);
const secondMood = formatMoodLine(second, anchors(second));
const branchMood = formatMoodLine(branch, anchors(branch));
const turn = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' });
const edit = (version: number, ...pairs: [string, string][]) => turn('edit', {
  expectedVersion: version, replacements: pairs.map(([oldText, newText]) => ({ oldText, newText })),
});
const seal = (version: number) => turn('goal_complete', { expectedVersion: version });
const read = turn('read', { filename: SCORE_FILE, startLine: 0 });
const readOriginal = turn('read', { filename: ORIGINAL_SCORE_FILE, startLine: 720 });
const sample = (mood: ScoreMood, tick: number) => moodAtTime(mood.base, tick / TICKS_PER_SECOND, { applied: mood.spans, showReference: false });

function capture(results: { failed: boolean; text: string }[], next: ReturnType<typeof turn>): FauxResponseFactory {
  return ({ messages }) => {
    const result = messages.filter(message => message.role === 'toolResult').at(-1);
    if (result?.role === 'toolResult') results.push({ failed: result.isError,
      text: result.content.flatMap(content => content.type === 'text' ? [content.text] : []).join('\n') });
    return next;
  };
}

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
  it('branches scripted replays from the seed and lets off-segment paints build on the selected take', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'arc-hybrid-replay-'));
    const render = vi.fn(testWav);
    const { faux, options } = harnessOptions(directory, render);
    options.models.setProvider(demoReplayProvider());
    const staged = { ...intent, ...REPLAY_RANGE, replayVideoKey: REPLAY_VIDEO_KEY, target: { v: .55, a: .35, t: .20 } };
    const live = { ...intent, requestId: second.requestId, baseRevision: staged.requestId, replayVideoKey: REPLAY_VIDEO_KEY };
    const addendum = { ...live, ...REPLAY_ADDENDUM_RANGE, requestId: branch.requestId, baseRevision: live.requestId,
      target: WICKED_GLEE_TARGET, prompt: 'An unrelated prompt left over from the previous edit.' };
    const service = await DurableReviseJobs.open({ ...options, demoAudio: directory });
    try {
      const signal = new AbortController().signal;
      await testWav('', join(directory, 'wry-amusement.wav'), signal);
      await testWav('', join(directory, 'wicked-glee.wav'), signal);
      await expect(service.submit({ ...staged, target: intent.target })).rejects.toThrow('Wry amusement');
      await service.submit(staged);
      await phase(service, staged, 'ready');
      expect(faux.state.callCount).toBe(0);
      expect(render).not.toHaveBeenCalled();

      faux.setResponses([read, edit(1, [part, good], [formatMoodLine(live), firstMood]), seal(2)]);
      await service.submit(live);
      await phase(service, live, 'ready');
      expect(faux.state.callCount).toBe(3);
      expect(render).toHaveBeenCalledTimes(1);
      expect(await service.status(live.sessionId, live.requestId)).toMatchObject({
        mood: { spans: [{ startTick: staged.startTick }, { startTick: live.startTick }] },
      });

      await service.submit(addendum);
      await phase(service, addendum, 'ready');
      expect(faux.state.callCount).toBe(3);
      expect(render).toHaveBeenCalledTimes(1);
      expect(await service.status(addendum.sessionId, addendum.requestId)).toMatchObject({
        baseRevision: BASE_REVISION, mood: { spans: [{ startTick: addendum.startTick }] },
      });
    } finally {
      await service.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 12_000);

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
      const reads: { failed: boolean; text: string }[] = [];
      faux.setResponses([turn('read', { startLine: 0 }), capture(reads, readOriginal), capture(reads, read),
        capture(reads, edit(1, [part, `${good} r q`], [formatMoodLine(intent), badMood])), seal(2),
        capture(reads, read), capture(reads, edit(2, [`${good} r q`, good], [badMood, firstMood])), seal(3)]);
      expect(await service.submit(intent)).toEqual({ phase: 'revising' });
      await rendering;
      expect(await service.submit(intent)).toEqual({ phase: 'rendering' });
      expect(await service.take(intent.sessionId, intent.requestId)).toBeUndefined();
      await expect(service.submit({ ...intent, endTick: intent.endTick - 120 })).rejects.toThrow('different edit');
      await expect(service.submit(second)).rejects.toThrow('previous revision');
      expect(faux.state.callCount).toBe(8);
      expect(reads[0]).toMatchObject({ failed: true, text: expect.stringContaining('filename') });
      expect(reads[1].text).toMatch(/^phraseslices_score\.original\.txt reference, lines /);
      expect(reads[1].text).not.toMatch(/\d+\* \||@mood/);
      expect(reads[2].text).toContain(`* | ${formatMoodLine(intent)}`);
      expect(reads[2].text).not.toContain('Prediction:');
      expect(reads[3]).toMatchObject({ failed: true, text: expect.stringContaining('"sealed":false') });
      expect(reads[4]).toMatchObject({ failed: false, text: expect.stringContaining(`* | ${badMood}`) });
      await service.close();
      service = await DurableReviseJobs.open(options);
      await phase(service, intent, 'ready');
      expect(await service.submit(intent)).toEqual(await service.status(intent.sessionId, intent.requestId));
      expect(faux.state.callCount).toBe(8);
      expect(renders).toBe(2); // The first render was interrupted; only the recovered one finished.
      const first = await service.take(intent.sessionId, intent.requestId);
      expect((await readFile(first!.wav)).subarray(8, 12).toString()).toBe('WAVE');
      const expected = draft.replace(part, good).replace(formatMoodLine(intent), firstMood);
      expect(await readFile(first!.score, 'utf8')).toBe(expected);
      expect(await readFile(first!.midi)).toEqual(Buffer.from(compilePhraseSlice(expected)));
      expect(log.mock.calls.filter(([event]) => event === 'durable.ready')).toMatchObject([
        ['durable.ready', { requestId: intent.requestId, toolRounds: 8, lintFailures: 2, seal: { hash: scoreHash(expected) } }],
      ]);

      faux.setResponses([read, edit(1, [secondPart, followPart], [formatMoodLine(second), secondMood]), seal(2)]);
      await service.submit(second);
      await phase(service, second, 'ready');
      const follow = await service.take(second.sessionId, second.requestId);
      const text = await readFile(follow!.score, 'utf8');
      expect(text).toBe(openDraft(expected, second).replace(secondPart, followPart).replace(formatMoodLine(second), secondMood));
      // Recover audio input and the complete displayed curve using only the sealed artifact.
      expect(await readFile(follow!.midi)).toEqual(Buffer.from(compilePhraseSlice(text)));
      const firstCurve = parseScoreMood(expected), curve = parseScoreMood(text), original = parseScoreMood(seed);
      expect(curve.spans).toHaveLength(2);
      expect(await service.status(second.sessionId, second.requestId)).toMatchObject({ mood: curve });
      expect(sample(curve, intent.startTick - 0.01)).toEqual(sample(original, intent.startTick - 0.01));
      expect(sample(curve, intent.startTick)).toEqual(intent.target);
      expect(sample(curve, intent.startTick + 900)?.t).toBeCloseTo(0.86);
      expect(sample(curve, intent.endTick - 0.01)?.t).toBe(0.8);
      expect(sample(curve, intent.endTick)).toEqual(sample(original, intent.endTick));
      expect(sample(curve, second.startTick - 0.01)).toEqual(sample(firstCurve, second.startTick - 0.01));
      expect(sample(curve, second.startTick)).toEqual(second.target);
      expect(sample(curve, second.endTick)).toEqual(sample(firstCurve, second.endTick));

      faux.setResponses([readOriginal, capture(reads, read),
        capture(reads, edit(1, [branchParentPart, branchPart], [formatMoodLine(branch), branchMood])), seal(2)]);
      await service.submit(branch); // Undo to the first take: branch inherits its music and mood, not the second take's.
      await phase(service, branch, 'ready');
      expect(reads.at(-2)).toEqual(reads[1]); // The original view didn't change after either paint.
      expect(reads.at(-1)!.text).toContain(`  | ${firstMood}`);
      expect(reads.at(-1)!.text).toContain(`* | ${formatMoodLine(branch)}`);
      expect(reads.at(-1)!.text).not.toContain(secondMood);
      const branched = await service.take(branch.sessionId, branch.requestId);
      const branchedText = await readFile(branched!.score, 'utf8');
      expect(branchedText).toBe(openDraft(expected, branch).replace(branchParentPart, branchPart).replace(formatMoodLine(branch), branchMood));
      expect(await readFile(branched!.midi)).toEqual(Buffer.from(compilePhraseSlice(branchedText)));
      const branchCurve = parseScoreMood(branchedText);
      expect(sample(branchCurve, branch.startTick - 0.01)).toEqual(sample(firstCurve, branch.startTick - 0.01));
      expect(sample(branchCurve, branch.startTick)).toEqual(branch.target);
      expect(sample(branchCurve, branch.endTick - 0.01)).toEqual(branch.target);
      expect(sample(branchCurve, branch.endTick)).toEqual(sample(firstCurve, branch.endTick));
      expect(sample(branchCurve, second.startTick)).toEqual(sample(firstCurve, second.startTick));
      const admissions = log.mock.calls.filter(([event]) => event === 'durable.admitted').map(([, data]) => data);
      expect(admissions.map(r => r.baseRevision)).toEqual([BASE_REVISION, intent.requestId, intent.requestId]);
      expect(new Set(admissions.map(r => r.conversationId)).size).toBe(1);
    } finally {
      await service.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);

  it('actualizes a drawn curve, blocks an approximate curve, and seals without the temporary request comment', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'arc-score-draw-tension-'));
    const render = vi.fn(testWav);
    const { faux, log, options } = harnessOptions(directory, render);
    const service = await DurableReviseJobs.open(options);
    try {
      const tensionCurve = [{ tick: intent.startTick, t: 0.2 }, { tick: intent.startTick + 120, t: 0.9 }, { tick: intent.endTick, t: 0.5 }];
      const goal = { ...intent, target: { ...intent.target, t: 0.2 }, tensionCurve };
      const comment = formatTensionRequest(tensionCurve);
      const knots = tensionCurve.map(point => ({ ...point, v: 0.12, a: 0.3 }));
      const missingPeak = formatMoodLine(goal, [knots[0], knots[2]]), exact = formatMoodLine(goal, knots);
      const results: { failed: boolean; text: string }[] = [];
      let heardGoal = '';
      faux.setResponses([({ messages }) => {
        const first = messages.find(message => message.role === 'user');
        if (first?.role === 'user' && typeof first.content === 'string') heardGoal = first.content;
        return read;
      }, capture(results, edit(1, [part, good], [formatMoodLine(goal), missingPeak])), capture(results, seal(2)),
      capture(results, edit(2, [missingPeak, exact])), capture(results, seal(3))]);
      expect(await service.submit(goal)).toEqual({ phase: 'revising' });
      await expect(service.submit({ ...goal, tensionCurve: [{ ...tensionCurve[0] }, { ...tensionCurve[1], t: 0.8 }, tensionCurve[2]] }))
        .rejects.toThrow('different edit');
      await phase(service, goal, 'ready');
      expect(heardGoal).toContain(ACTUALIZE_TENSION_GOAL);
      expect(heardGoal).toContain(comment);
      expect(results[0]).toMatchObject({ failed: false, text: expect.stringContaining(`* | ${comment}`) });
      expect(results[1]).toMatchObject({ failed: true, text: expect.stringContaining(`Drawn tension at tick ${tensionCurve[1].tick}`) });
      expect(results[2]).toMatchObject({ failed: true, text: expect.stringContaining('"sealed":false') });
      expect(results[3]).toMatchObject({ failed: false, text: expect.stringContaining('"count":0') });
      expect(render).toHaveBeenCalledTimes(1);
      const take = (await service.take(goal.sessionId, goal.requestId))!;
      const text = await readFile(take.score, 'utf8');
      expect(text).not.toContain(TENSION_REQUEST_PREFIX);
      expect(text).toBe(draft.replace(part, good).replace(formatMoodLine(goal), exact));
      expect(await readFile(take.midi)).toEqual(Buffer.from(compilePhraseSlice(text)));
      const mood = parseScoreMood(text), original = parseScoreMood(seed);
      expect(await service.status(goal.sessionId, goal.requestId)).toMatchObject({ mood });
      expect(sample(mood, goal.startTick - 0.01)).toEqual(sample(original, goal.startTick - 0.01));
      expect(sample(mood, tensionCurve[1].tick)?.t).toBe(0.9);
      expect(sample(mood, goal.endTick - 0.01)?.t).toBeCloseTo(0.5, 5);
      expect(sample(mood, goal.endTick)).toEqual(sample(original, goal.endTick));
      expect(log.mock.calls.filter(([event]) => event === 'durable.ready')).toMatchObject([
        ['durable.ready', { seal: { hash: scoreHash(text), version: 3 } }],
      ]);
    } finally {
      await service.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 15_000);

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
      const unsealed = { ...intent, requestId: '04cdada4-9c2e-4819-b98b-e2263f5728fa' };
      await service.submit(unsealed);
      await phase(service, unsealed, 'failed');
      faux.setResponses([edit(1, [part, good], [formatMoodLine(intent), firstMood]), seal(2)]);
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
