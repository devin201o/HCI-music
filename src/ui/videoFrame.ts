/** Drag payload for a still from the video: a JSON {@link VideoFrameDrag}. */
export const VIDEO_FRAME_TYPE = 'application/x-arc-video-frame';
const MAX_SIDE = 768;

export interface VideoFrameDrag { image: string; seconds: number }

/** Start a drag carrying the frame on screen, with a thumbnail of it as the drag image. */
export function startFrameDrag(video: HTMLVideoElement, data: DataTransfer): VideoFrameDrag | null {
  const { videoWidth: w, videoHeight: h } = video;
  if (!w || !h) return null;
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
  const frame = { image: canvas.toDataURL('image/jpeg', 0.85), seconds: video.currentTime };
  data.setData(VIDEO_FRAME_TYPE, JSON.stringify(frame));
  data.effectAllowed = 'copy';

  // Browsers only use a canvas as the drag image while it is in the document.
  const thumb = document.createElement('canvas');
  thumb.width = 160;
  thumb.height = Math.round((160 * h) / w);
  thumb.getContext('2d')!.drawImage(canvas, 0, 0, thumb.width, thumb.height);
  thumb.style.cssText = 'position:fixed;left:-10000px;top:0;border-radius:4px';
  document.body.append(thumb);
  data.setDragImage(thumb, thumb.width / 2, thumb.height / 2);
  setTimeout(() => thumb.remove());
  return frame;
}

export const hasVideoFrame = (data: DataTransfer) => data.types.includes(VIDEO_FRAME_TYPE);

export function readVideoFrame(data: DataTransfer): VideoFrameDrag | null {
  try {
    const frame = JSON.parse(data.getData(VIDEO_FRAME_TYPE)) as Partial<VideoFrameDrag>;
    return typeof frame.image === 'string' && typeof frame.seconds === 'number' ? { image: frame.image, seconds: frame.seconds } : null;
  } catch {
    return null;
  }
}

export async function describeVideoFrame(image: string, signal?: AbortSignal): Promise<string> {
  const res = await fetch('/api/describe-frame', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }), signal,
  });
  const body = await res.json().catch(() => null) as { description?: string; error?: string } | null;
  if (!res.ok || !body?.description) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body.description;
}
