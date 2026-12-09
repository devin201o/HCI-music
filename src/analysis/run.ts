import type { Suggestion } from '../model/types';
import { useStore } from '../state/store';
import { buildDraft, cutTimes, detectCutIndices } from './draft';
import { findCachedPreview, seedCachedPreview } from './framePreviewCache';
import { sampleFrames } from './frameSampler';

let runId = 0;
const configuredLoadingMs = Number(import.meta.env.VITE_DEMO_VIDEO_LOADING_MS?.trim() || '5000');
const demoLoadingMs = Number.isSafeInteger(configuredLoadingMs) && configuredLoadingMs >= 0 && configuredLoadingMs <= 2_147_483_647
  ? configuredLoadingMs : 5000;

/** Analyse the loaded video; preview-only mode skips all scoring suggestions. */
export async function runAutoDraft({ previewOnly = false } = {}): Promise<void> {
  const store = useStore.getState();
  const video = store.video;
  if (!video) return;
  const id = ++runId;
  const cancelled = () => id !== runId || useStore.getState().video?.url !== video.url;
  const duration = previewOnly && video.file ? demoLoadingMs : 0;
  const report = (progress: number) => store.setAnalysis({ status: 'running', progress });
  report(0);
  let stopDelay: (() => void) | undefined;
  const delay = new Promise<void>(resolve => {
    if (!duration) return resolve();
    const started = performance.now();
    const stop = () => { clearInterval(pulse); clearTimeout(deadline); resolve(); };
    const pulse = setInterval(() => {
      if (cancelled()) stop();
      else report(Math.min(0.99, (performance.now() - started) / duration));
    }, 100);
    const deadline = setTimeout(stop, duration);
    stopDelay = stop;
  });
  try {
    const lookup = previewOnly && video.file ? await findCachedPreview(video.file) : undefined;
    if (cancelled()) return;
    let preview = lookup && 'preview' in lookup ? lookup.preview : undefined;
    let suggestions: Suggestion[] = [];
    if (!preview) {
      const samples = await sampleFrames(video.url, progress => {
        if (!duration && !cancelled()) report(progress);
      }, cancelled);
      if (!samples || cancelled()) return;
      if (previewOnly) {
        const cuts = cutTimes(samples.times, detectCutIndices(samples.times, samples.diffs));
        preview = { thumbs: samples.thumbs, cuts };
        if (lookup && 'seedUrl' in lookup) await seedCachedPreview(lookup.seedUrl, preview);
      } else {
        const draft = buildDraft(samples.times, samples.diffs, useStore.getState().history.present.duration);
        preview = { thumbs: samples.thumbs, cuts: draft.cuts };
        suggestions = draft.suggestions;
      }
    }
    await delay;
    if (cancelled()) return;
    useStore.setState({ ...preview, suggestions, analysis: { status: 'done', progress: 1 } });
  } catch (err) {
    await delay;
    if (cancelled()) return;
    store.setAnalysis({ status: 'error', progress: 0, message: err instanceof Error ? err.message : 'Analysis failed.' });
  } finally { stopDelay?.(); }
}

export function cancelAutoDraft(): void {
  runId += 1;
}
