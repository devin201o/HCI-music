import { REVISE_API } from '../model/revise';
import type { Thumb } from '../state/store';

export type FramePreview = { thumbs: Thumb[]; cuts: number[] };
type Lookup = { preview: FramePreview } | { seedUrl: string };

export async function demoVideoKey(file: File, identity: readonly [string, number, number] = [file.name, file.size, file.lastModified]) {
  // Identify a local file without loading all of it into memory or sending any source bytes.
  const chunk = 64 * 1024;
  const offsets = [0, Math.floor(file.size / 2), Math.max(0, file.size - chunk)];
  const samples = await Promise.all(offsets.map(offset => file.slice(offset, offset + chunk).arrayBuffer()));
  const metadata = JSON.stringify(identity);
  const fingerprint = await new Blob([metadata, ...samples]).arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', fingerprint);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function findCachedPreview(file: File): Promise<Lookup | undefined> {
  try {
    const url = `${REVISE_API}/demo-video-preview/${await demoVideoKey(file)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (response.ok) return { preview: await response.json() as FramePreview };
    if (response.status === 404) return { seedUrl: url };
  } catch { /* The optional dev-server cache never blocks local frame processing. */ }
}

export async function seedCachedPreview(url: string, preview: FramePreview): Promise<void> {
  try {
    await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(preview), signal: AbortSignal.timeout(3000) });
  } catch { /* The preview remains usable locally. */ }
}
