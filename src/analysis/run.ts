import { useStore } from '../state/store';
import { buildDraft } from './draft';
import { sampleFrames } from './frameSampler';

let runId = 0;

/** Analyse the loaded video and publish the result as suggestions. Never edits the project. */
export async function runAutoDraft(): Promise<void> {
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
    const duration = useStore.getState().history.present.duration;
    const draft = buildDraft(samples.times, samples.diffs, duration);
    useStore.getState().setDraft(samples.thumbs, draft.cuts, draft.suggestions);
    useStore.getState().setAnalysis({ status: 'done', progress: 1 });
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
