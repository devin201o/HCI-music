import { copyFile, mkdir, readFile, rename, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePhraseSliceTrajectory } from '../src/model/trajectory.ts';

const [midi, phraseSlice, soundfont] = process.argv.slice(2);
if (!midi || !phraseSlice || !soundfont) {
  console.error('Usage: npm run prepare:wizard -- <score.mid> <PhraseSlice score> <general-midi.sf2>');
  process.exit(1);
}

try {
  const [header, text] = await Promise.all([readFile(midi), readFile(phraseSlice, 'utf8')]);
  if (header.toString('ascii', 0, 4) !== 'MThd') throw new Error('The score is not a Standard MIDI file.');
  parsePhraseSliceTrajectory(text);
  const out = fileURLToPath(new URL('../public/wizard/', import.meta.url));
  await mkdir(out, { recursive: true });
  const temp = join(out, 'score.tmp.wav');
  try {
    const render = spawnSync('fluidsynth',
      ['-ni', '-T', 'wav', '-F', temp, '-r', '44100', '-g', '0.8', resolve(soundfont), resolve(midi)],
      { stdio: 'inherit' });
    if (render.error?.code === 'ENOENT') throw new Error('Install FluidSynth so the score can be rendered with your General MIDI SoundFont.');
    if (render.error) throw render.error;
    if (render.status !== 0) throw new Error('FluidSynth did not render the score.');
    await rename(temp, join(out, 'score.wav'));
    await copyFile(phraseSlice, join(out, 'score.phraseslice'));
  } finally {
    await rm(temp, { force: true });
  }
  console.log('Wizard assets ready. Open /?mode=wizard in Arc Score.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
