// Run from a scratch package with SpessaSynth Core 4.4.15 and GeneralUser 1.47.1.
import { readFile, writeFile } from 'node:fs/promises';
import {
  audioToWav, BasicMIDI, SoundBankLoader, SpessaLog, SpessaSynthProcessor, SpessaSynthSequencer,
} from 'spessasynth_core';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: node render-take.mjs <input.mid> <new.wav>');

SpessaLog.setLogLevel(false, false, false);
const bytes = async (file) => Uint8Array.from(await readFile(file)).buffer;
const midi = BasicMIDI.fromArrayBuffer(await bytes(input));
if (!Number.isFinite(midi.duration) || midi.duration <= 0) throw new Error('Invalid MIDI duration');
const bank = SoundBankLoader.fromArrayBuffer(await bytes(
  new URL('./node_modules/generaluser/GeneralUser.sf2', import.meta.url),
));
const rate = 44_100;
const gain = 0.8;
const synth = new SpessaSynthProcessor(rate, { eventsEnabled: false });
synth.soundBankManager.addSoundBank(bank, 'gm');
await synth.ready;
const seq = new SpessaSynthSequencer(synth);
seq.skipToFirstNoteOn = false;
seq.loadNewSongList([midi]);
seq.loopCount = 0;
seq.play();

const frames = Math.ceil(rate * (midi.duration + 2));
const left = new Float32Array(frames);
const right = new Float32Array(frames);
for (let pos = 0; pos < frames; pos += 128) {
  seq.processTick();
  synth.process(left, right, pos, Math.min(128, frames - pos));
}
let peak = 0;
for (let i = 0; i < frames; ++i) {
  left[i] *= gain;
  right[i] *= gain;
  peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
}
if (!(peak > 0.001 && peak < 1)) throw new Error(`Silent or clipping render: peak ${peak}`);
const wav = audioToWav([left, right], rate, { normalizeAudio: false });
await writeFile(output, new Uint8Array(wav), { flag: 'wx' });
console.log(`${output}: ${(frames / rate).toFixed(2)} s, fixed gain ${gain}, peak ${peak.toFixed(4)}`);
