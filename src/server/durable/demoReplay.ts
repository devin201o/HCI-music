import { setTimeout as pause } from 'node:timers/promises';
import { createProvider } from '@earendil-works/pi-ai/models';
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { BASE_REVISION, type EditRequest } from '../../model/revise';
import { REPLAY_ADDENDUM, REPLAY_ADDENDUM_HINT, REPLAY_ADDENDUM_RANGE, REPLAY_HINT, REPLAY_RANGE,
  REPLAY_TENSION_CURVE, REPLAY_TENSION_HINT, REPLAY_TENSION_RANGE, REPLAY_VIDEO_KEY, replayRecipe, snapReplayPaint } from '../../model/reviseReplay';
import { SCORE_FILE } from '../../model/scoreMood';
import { formatTensionRequest, sameTensionCurve } from '../../model/tensionCurve';
import { ReviseHttpError } from '../reviseJobs';
import tensionPatch from './fixtures/tension-curve-edit.json';
import addendumPatch from './fixtures/wicked-glee-edit.json';
import moodPatch from './fixtures/wry-amusement-edit.json';

const id = 'arc-demo-replay';
const config = {
  api: id, provider: id, models: [{ id: 'wry-amusement', name: 'Demo replay' }],
  tokensPerSecond: 400, // Pace argument deltas so the transcript shows the edit being written.
};
export const DEMO_REPLAY_MODEL = { provider: id, modelId: 'wry-amusement' };
export const DEMO_SEED_HASH = 'd6ca8dbc6d4eceeaf56795ea478113d56fa85b69760e180cd90b25a6fad6675a';
export const REPLAY_TAKES = {
  mood: { wav: 'wry-amusement.wav', hash: 'd3d242486ba0a0a896ac486ebd26d22e8dff3e2252813170818e046c79e0fdc9' },
  tension: { wav: 'tension-curve.wav', hash: 'ff2ba1847b7542ff85df679ef96b71c118843416fe6fb99e49c62e3a589553a2' },
  addendum: { wav: 'wicked-glee.wav', hash: '03607007edadbbc084725aebb474dd9403d84d9f316b75b2eda878dd668ccd24' },
};
const tensionRequest = formatTensionRequest(REPLAY_TENSION_CURVE);

/** Keep all scripted ranges protected; only off-segment mood paints go live in a replay tab. */
export function replayTakeForIntent(intent: EditRequest): keyof typeof REPLAY_TAKES | undefined {
  if (intent.replayVideoKey === undefined) return;
  if (intent.replayVideoKey !== REPLAY_VIDEO_KEY) throw new ReviseHttpError(409, 'Load the original demo clip to use replay.');
  const recipe = replayRecipe(intent);
  const { startTick, endTick, baseRevision } = intent;
  if (recipe === 'tension') {
    if (baseRevision !== BASE_REVISION || intent.prompt?.trim() || startTick !== REPLAY_TENSION_RANGE.startTick
      || endTick !== REPLAY_TENSION_RANGE.endTick || !sameTensionCurve(intent.tensionCurve, REPLAY_TENSION_CURVE)) {
      throw new ReviseHttpError(409, REPLAY_TENSION_HINT);
    }
    return recipe;
  }
  const snapped = snapReplayPaint(intent, baseRevision, Infinity);
  if (startTick === snapped?.startTick && endTick === snapped?.endTick) return recipe;
  if ([REPLAY_RANGE, REPLAY_ADDENDUM_RANGE, REPLAY_TENSION_RANGE].some(range => startTick < range.endTick && endTick > range.startTick)) {
    throw new ReviseHttpError(409, recipe === 'addendum' ? REPLAY_ADDENDUM_HINT : REPLAY_HINT);
  }
}

const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' });

export function demoReplayProvider() {
  const { models } = createFauxCore(config);
  type Stream = ReturnType<typeof createFauxCore>['stream'];
  const stream: Stream = (model, context, options) => {
    // Each generation has its own script slot. Retrying or running another session can't consume it.
    const turn = createFauxCore(config);
    turn.setResponses([async ({ messages }) => {
      const last = messages.filter(message => message.role === 'user' || message.role === 'toolResult').at(-1);
      await pause(450, undefined, { signal: options?.signal });
      if (last?.role === 'user') return call('read', { filename: SCORE_FILE, startLine: 0 });
      if (last?.role === 'toolResult' && !last.isError) {
        if (last.toolName === 'read') {
          const goal = messages.filter(message => message.role === 'user').at(-1)?.content;
          if (typeof goal === 'string' && goal.includes(`\n${tensionRequest}\n`)) return call('edit', tensionPatch);
          if (typeof goal === 'string' && goal.endsWith(`: ${JSON.stringify(REPLAY_ADDENDUM)}`)) return call('edit', addendumPatch);
          return call('edit', moodPatch);
        }
        if (last.toolName === 'edit') {
          const text = last.content.find(part => part.type === 'text')?.text;
          const result = text ? JSON.parse(text) : null;
          if (result?.saved === true && result.version === 2 && result.count === 0) {
            return call('goal_complete', { expectedVersion: 2 });
          }
        }
      }
      return fauxAssistantMessage('Replay stopped: the draft did not pass the expected score checks.');
    }]);
    return turn.stream(model, context, options);
  };
  return createProvider({ id, models, auth: { apiKey: { name: 'Demo replay', resolve: async () => ({ auth: {} }) } },
    api: { stream, streamSimple: stream } });
}
