/**
 * Samples frames from a video at low resolution by seeking a second, hidden
 * video element, and measures how much each differs from the one before.
 */
export interface FrameSamples {
  duration: number;
  times: number[];
  /** diffs[i] = mean absolute luminance difference between frame i-1 and i, 0..1. diffs[0] = 0. */
  diffs: number[];
  thumbs: { t: number; url: string }[];
}

export const SAMPLING = {
  framesPerSecond: 4,
  maxSamples: 600,
  width: 64,
  height: 36,
  maxThumbs: 48,
  thumbWidth: 96,
  thumbHeight: 54,
  seekTimeoutMs: 4000,
};

function once(target: EventTarget, event: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      target.removeEventListener(event, onEvent);
      resolve(ok);
    };
    const onEvent = () => done(true);
    const timer = setTimeout(() => done(false), timeoutMs);
    target.addEventListener(event, onEvent);
  });
}

export async function sampleFrames(
  url: string,
  onProgress: (fraction: number) => void,
  isCancelled: () => boolean,
): Promise<FrameSamples | null> {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.playsInline = true;
  video.src = url;
  try {
    if (video.readyState < 2) {
      const ok = await once(video, 'loadeddata', 15000);
      if (!ok) throw new Error('The video could not be decoded for analysis.');
    }
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('The video has no known duration.');

    const count = Math.max(2, Math.min(SAMPLING.maxSamples, Math.ceil(duration * SAMPLING.framesPerSecond)));
    const step = duration / count;
    const canvas = document.createElement('canvas');
    canvas.width = SAMPLING.width;
    canvas.height = SAMPLING.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = SAMPLING.thumbWidth;
    thumbCanvas.height = SAMPLING.thumbHeight;
    const thumbCtx = thumbCanvas.getContext('2d');
    if (!ctx || !thumbCtx) throw new Error('Canvas is not available.');
    const thumbEvery = Math.max(1, Math.ceil(count / SAMPLING.maxThumbs));

    const times: number[] = [];
    const diffs: number[] = [];
    const thumbs: { t: number; url: string }[] = [];
    let prev: Float32Array | null = null;
    const pixels = SAMPLING.width * SAMPLING.height;

    for (let i = 0; i < count; i++) {
      if (isCancelled()) return null;
      // sample mid-interval, and stay clear of the very end where some decoders return nothing
      const t = Math.min(duration - 0.05, (i + 0.5) * step);
      video.currentTime = t;
      await once(video, 'seeked', SAMPLING.seekTimeoutMs);
      ctx.drawImage(video, 0, 0, SAMPLING.width, SAMPLING.height);
      const data = ctx.getImageData(0, 0, SAMPLING.width, SAMPLING.height).data;
      const lum = new Float32Array(pixels);
      for (let p = 0; p < pixels; p++) {
        lum[p] = (0.299 * data[p * 4] + 0.587 * data[p * 4 + 1] + 0.114 * data[p * 4 + 2]) / 255;
      }
      let diff = 0;
      if (prev) {
        for (let p = 0; p < pixels; p++) diff += Math.abs(lum[p] - prev[p]);
        diff /= pixels;
      }
      prev = lum;
      times.push(t);
      diffs.push(diff);
      if (i % thumbEvery === 0) {
        thumbCtx.drawImage(video, 0, 0, SAMPLING.thumbWidth, SAMPLING.thumbHeight);
        thumbs.push({ t, url: thumbCanvas.toDataURL('image/jpeg', 0.55) });
      }
      onProgress((i + 1) / count);
    }
    return { duration, times, diffs, thumbs };
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}
