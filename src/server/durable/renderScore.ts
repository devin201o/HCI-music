import { execFile } from 'node:child_process';
import { link, mkdir, mkdtemp, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseScoreMood, SCORE_FILE } from '../../model/scoreMood';
import { scoreHash, type Job } from './scoreTools';
import { compilePhraseSlice } from './vendor/phraseslice/phrase-slice';

export type RenderWav = (midi: string, wav: string, signal: AbortSignal) => Promise<void>;
const exec = promisify(execFile);
export const wavRenderer = (script: string, root: string): RenderWav => async (midi, wav, signal) => {
  await exec(process.execPath, [script, midi, wav], { cwd: root, signal, timeout: 90_000 });
};
const files = (directory: string) => ({ directory, midi: join(directory, 'score.mid'), wav: join(directory, 'score.wav'), score: join(directory, SCORE_FILE) });
export const renderedTake = (path: string, sessionId: string, revision: string) => files(join(path, sessionId, revision));

export async function checkWav(wav: string) {
  const file = await open(wav, 'r');
  try {
    const header = Buffer.alloc(12);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    const { size } = await file.stat();
    if (bytesRead !== 12 || size <= 44 || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8) !== 'WAVE'
      || header.readUInt32LE(4) + 8 !== size) throw new Error('Incomplete WAV render.');
  } finally { await file.close(); }
}

/** A directory rename is the artifact checkpoint. A crash before it can rerender, one after it can reuse. */
export async function renderScore(path: string, job: Readonly<Job>, parent: string, render: RenderWav, signal: AbortSignal,
  cached?: { wav: string; hash: string }) {
  const { intent, sealed } = job;
  if (!sealed || sealed.version !== job.version || sealed.hash !== scoreHash(job.text)) throw new Error('Sealed score hash mismatch.');
  if (cached && sealed.hash !== cached.hash) throw new Error('The replay seal does not match the cached WAV.');
  const mood = parseScoreMood(job.text);
  const done = renderedTake(path, intent.sessionId, intent.requestId);
  const manifest = JSON.stringify({ hash: sealed.hash, version: sealed.version });
  try {
    if (await readFile(join(done.directory!, 'seal.json'), 'utf8') === manifest) {
      await checkWav(done.wav);
      await readFile(done.midi);
      if (scoreHash(await readFile(done.score, 'utf8')) !== sealed.hash) throw new Error('Rendered score text does not match its seal.');
      return { reused: true, mood };
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const sessionPath = join(path, intent.sessionId);
  await mkdir(sessionPath, { recursive: true });
  const prefix = `.${intent.requestId}-`;
  for (const entry of await readdir(sessionPath, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith(prefix)) await rm(join(sessionPath, entry.name), { recursive: true, force: true });
  }
  const directory = await mkdtemp(join(sessionPath, prefix));
  const work = files(directory);
  try {
    const midi = compilePhraseSlice(job.text, { parent, interval: intent, requireChange: true });
    signal.throwIfAborted();
    await writeFile(work.midi, midi);
    if (cached) await link(cached.wav, work.wav);
    else await render(work.midi, work.wav, signal);
    signal.throwIfAborted();
    await checkWav(work.wav);
    await writeFile(work.score, job.text);
    await writeFile(join(directory, 'seal.json'), manifest);
    signal.throwIfAborted();
    await rename(directory, done.directory!);
    return { reused: false, mood };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
