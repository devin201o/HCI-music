import { useStore } from '../state/store';
import { buildDraft, cutTimes, detectCutIndices } from './draft';
import { sampleFrames } from './frameSampler';

let runId = 0;

/** Analyse the loaded video; preview-only mode skips all scoring suggestions. */
export async function runAutoDraft({ previewOnly = false } = {}): Promise<void> {
  const store = useStore.getState();
  const video = store.video;
  if (!video) return;
  const id = ++runId;
  const cancelled = () => id !== runId || useStore.getState().video?.url !== video.url;
  store.setAnalysis({ status: 'running', progress: 0 });
  try {
    const samples = await sampleFrames(
      video.url,
      (progress) => {
        if (!cancelled()) useStore.getState().setAnalysis({ status: 'running', progress });
      },
      cancelled,
    );
    if (!samples || cancelled()) return;
    const state = useStore.getState();
    if (previewOnly) {
      const indices = detectCutIndices(samples.times, samples.diffs);
      state.setDraft(samples.thumbs, cutTimes(samples.times, indices), []);
    } else {
      const draft = buildDraft(samples.times, samples.diffs, state.history.present.duration);
      state.setDraft(samples.thumbs, draft.cuts, draft.suggestions);
    }
    state.setAnalysis({ status: 'done', progress: 1 });
  } catch (err) {
    if (cancelled()) return;
    useStore.getState().setAnalysis({
      status: 'error',
      progress: 0,
      message: err instanceof Error ? err.message : 'Analysis failed.',
    });
  }
}

export function cancelAutoDraft(): void {
  runId += 1;
}
