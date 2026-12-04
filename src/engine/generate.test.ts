import { describe, expect, it } from 'vitest';
import { LAYERS } from '../config/mappings';
import { customMoodId, moodConfig } from '../config/moodSpace';
import { lookupMoodWord } from '../config/moodWords';
import { LAYER_NAMES, MOOD_NAMES } from '../model/types';
import type { LayerName } from '../model/types';
import { chordAt, generateBar } from './generate';
import type { BarNotes, Note } from './generate';
import { layerDensity, layerGain, layerPresence } from './levels';

const key = (n: Note) => `${n.t}|${n.midi}|${n.drum ?? ''}|${n.dur}`;
const keys = (bar: BarNotes, layer: LayerName) => new Set(bar[layer].map(key));
const count = (bar: BarNotes) => LAYER_NAMES.reduce((sum, l) => sum + bar[l].length, 0);

// Custom moods at points that together hit every harmony, phrase, bass, groove and arpeggio rule.
const CUSTOM = ['nostalgic', 'dreamy', 'angry', 'eerie', 'determined', 'action', 'grief', 'tragic', 'happy', 'quirky']
  .map((w) => customMoodId(w, lookupMoodWord(w)!))
  .concat(customMoodId('dark march', { v: -0.5, a: 0.6, t: 0.3 }));
const ALL = [...MOOD_NAMES, ...CUSTOM];

describe('generateBar', () => {
  it('is deterministic: same inputs give identical notes', () => {
    for (const mood of ALL) {
      for (const bar of [0, 1, 7, 100]) {
        expect(generateBar(bar, 42, 0.9, mood)).toEqual(generateBar(bar, 42, 0.9, mood));
      }
    }
  });

  it('does not depend on call order or on other bars', () => {
    const alone = generateBar(5, 99, 0.7, 'tense');
    for (let b = 0; b < 20; b++) generateBar(b, 1234, Math.random(), 'sad');
    expect(generateBar(5, 99, 0.7, 'tense')).toEqual(alone);
  });

  it('changes when the seed changes', () => {
    for (const mood of ALL) {
      let differs = false;
      for (let bar = 0; bar < 4 && !differs; bar++) {
        differs = JSON.stringify(generateBar(bar, 1, 1, mood)) !== JSON.stringify(generateBar(bar, 2, 1, mood));
      }
      expect(differs, mood).toBe(true);
    }
  });

  it('switches layers on at the configured thresholds', () => {
    const active = (i: number) => {
      const bar = generateBar(0, 7, i, 'tense');
      return LAYER_NAMES.filter((l) => bar[l].length > 0).sort();
    };
    expect(active(0.1)).toEqual(['pads']);
    expect(active(0.3)).toEqual(['bass', 'pads']);
    expect(active(0.5)).toEqual(['bass', 'melody', 'pads']);
    expect(active(0.7)).toEqual(['bass', 'melody', 'pads', 'rhythm']);
    expect(active(0.9)).toEqual(['bass', 'details', 'melody', 'pads', 'rhythm']);
  });

  it('uses the default thresholds from the brief', () => {
    expect(LAYERS.pads.threshold).toBe(0);
    expect(LAYERS.bass.threshold).toBe(0.2);
    expect(LAYERS.melody.threshold).toBe(0.4);
    expect(LAYERS.rhythm.threshold).toBe(0.6);
    expect(LAYERS.details.threshold).toBe(0.8);
  });

  it('only adds notes as intensity rises (never reshuffles)', () => {
    const levels = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
    for (const mood of ALL) {
      for (const seed of [1, 2, 3]) {
        for (let bar = 0; bar < 4; bar++) {
          for (let k = 1; k < levels.length; k++) {
            const lo = generateBar(bar, seed, levels[k - 1], mood);
            const hi = generateBar(bar, seed, levels[k], mood);
            for (const layer of LAYER_NAMES) {
              const hiKeys = keys(hi, layer);
              for (const n of keys(lo, layer)) expect(hiKeys.has(n), `${mood} ${layer} ${levels[k]}`).toBe(true);
            }
          }
        }
      }
    }
  });

  it('gets busier with intensity', () => {
    for (const mood of ALL) {
      let low = 0;
      let high = 0;
      for (let bar = 0; bar < 8; bar++) {
        low += count(generateBar(bar, 5, 0.3, mood));
        high += count(generateBar(bar, 5, 1, mood));
      }
      expect(high, mood).toBeGreaterThan(low * 2);
    }
  });

  // An arpeggio plays chord tones, which may sit outside the scale (e.g. a diminished fifth); that is checked
  // in the per-mood arpeggio test instead.
  it('keeps the melody inside the mood scale', () => {
    for (const mood of ALL) {
      const cfg = moodConfig(mood);
      const allowed = new Set(cfg.scale.map((s) => (cfg.tonic + s) % 12));
      for (const seed of [1, 22, 333]) {
        for (let bar = 0; bar < 16; bar++) {
          const notes = generateBar(bar, seed, 1, mood);
          for (const n of notes.melody) {
            expect(allowed.has(n.midi % 12), `${mood} midi ${n.midi}`).toBe(true);
          }
        }
      }
    }
  });

  it('keeps every note inside its bar with sane values', () => {
    for (const mood of ALL) {
      for (let bar = 0; bar < 8; bar++) {
        const notes = generateBar(bar, 9, 1, mood);
        for (const layer of LAYER_NAMES) {
          for (const n of notes[layer]) {
            expect(n.t).toBeGreaterThanOrEqual(0);
            expect(n.t).toBeLessThan(4);
            expect(n.dur).toBeGreaterThan(0);
            expect(n.vel).toBeGreaterThan(0);
            expect(n.vel).toBeLessThanOrEqual(1);
            if (!n.drum) {
              expect(n.midi).toBeGreaterThan(20);
              expect(n.midi).toBeLessThan(110);
            }
          }
        }
      }
    }
  });

  it('makes the five moods measurably different', () => {
    const signature = (mood: (typeof MOOD_NAMES)[number]) => {
      const onsets: string[] = [];
      const pitchClasses = new Set<number>();
      for (let bar = 0; bar < 4; bar++) {
        const notes = generateBar(bar, 11, 1, mood);
        onsets.push(notes.rhythm.map((n) => `${n.drum}${n.t}`).join(','));
        onsets.push(notes.bass.map((n) => n.t).join(','));
        for (const n of [...notes.melody, ...notes.pads]) pitchClasses.add(n.midi % 12);
      }
      return { rhythm: onsets.join('/'), pcs: [...pitchClasses].sort((a, b) => a - b).join(',') };
    };
    const sigs = MOOD_NAMES.map(signature);
    for (let a = 0; a < sigs.length; a++) {
      for (let b = a + 1; b < sigs.length; b++) {
        expect(sigs[a].rhythm, `${MOOD_NAMES[a]} vs ${MOOD_NAMES[b]} rhythm`).not.toBe(sigs[b].rhythm);
        expect(sigs[a].pcs, `${MOOD_NAMES[a]} vs ${MOOD_NAMES[b]} pitches`).not.toBe(sigs[b].pcs);
      }
    }
  });
});

describe.each(ALL)('%s: phrase melody, walking bass, voiced pads, arpeggio', (mood) => {
  const cfg = moodConfig(mood);
  const spec = cfg.melody.phrase;
  const seeds = [1, 22, 333, 4444];
  const melody = (bar: number, seed: number, intensity = 1) => generateBar(bar, seed, intensity, mood).melody;
  const triad = (bar: number) => {
    const c = chordAt(cfg, bar);
    return c.tones.slice(0, 3).map((t) => (cfg.tonic + c.root + t + 12) % 12);
  };
  const sighT = spec.slots.sigh.step / 4;
  const headT = spec.slots.head.step / 4;
  const anchorT = spec.slots.anchor.step / 4;

  it('puts chord tones on the two strong slots (head and anchor)', () => {
    for (const seed of seeds) {
      for (let bar = 0; bar < 16; bar++) {
        for (const n of melody(bar, seed)) {
          if (n.t === headT || (n.t === anchorT && bar % 4 !== 3)) expect(triad(bar), `seed ${seed} bar ${bar}`).toContain(n.midi % 12);
        }
      }
    }
  });

  it('ends each phrase on one long chord root or third', () => {
    for (const seed of seeds) {
      for (const bar of [3, 7, 11]) {
        const notes = melody(bar, seed);
        expect(notes).toHaveLength(1);
        expect(notes[0].t).toBe(headT);
        expect(notes[0].dur).toBe(spec.cadenceDur);
        const c = chordAt(cfg, bar);
        const rootPc = (cfg.tonic + c.root + 12) % 12;
        const thirdPc = (cfg.tonic + c.root + c.tones[2] + 12) % 12;
        expect([rootPc, thirdPc]).toContain(notes[0].midi % 12);
      }
    }
  });

  it('enters with the tune core (rank-0 notes) in bars 1 to 3, one landing note in bar 4', () => {
    const core = Object.values(spec.slots)
      .filter((s) => s.rank === 0)
      .map((s) => s.step / 4)
      .sort((a, b) => a - b);
    expect(core.length).toBeGreaterThanOrEqual(3);
    for (const seed of seeds) {
      for (let bar = 0; bar < 4; bar++) {
        expect(melody(bar, seed, 0.4).map((n) => n.t)).toEqual(bar === 3 ? [headT] : core);
      }
    }
  });

  /** Position in the scale, counted in scale steps so octaves compare (melody notes are always in the scale). */
  const degree = (midi: number) => {
    const rel = midi - cfg.tonic;
    return Math.floor(rel / 12) * cfg.scale.length + cfg.scale.indexOf(((rel % 12) + 12) % 12);
  };
  const dir = spec.contour === 'rise' || spec.contour === 'creep' ? 1 : -1;

  it('answers: bar 2 has the same rhythm and contour, and its last note reaches one step further', () => {
    for (const seed of seeds) {
      const a = melody(0, seed);
      const b = melody(1, seed);
      const shape = (ns: Note[]) => ns.filter((n) => n.t < sighT).map((n, i, xs) => `${n.t}${i ? Math.sign(n.midi - xs[i - 1].midi) : ''}`);
      expect(shape(b)).toEqual(shape(a));
      const reach = (ns: Note[]) => degree(ns.find((n) => n.t === sighT)!.midi) - degree(ns.find((n) => n.t === anchorT)!.midi);
      expect(reach(a)).toBe(dir);
      expect(reach(b)).toBe(2 * dir);
    }
  });

  it('repeats the motif on the next chord: same rhythm, same up/down contour (bar 3 vs bar 1)', () => {
    for (const seed of seeds) {
      const contour = (bar: number) => {
        const notes = melody(bar, seed).filter((n) => n.t < sighT);
        return notes.map((n, i) => `${n.t}${i === 0 ? '' : Math.sign(n.midi - notes[i - 1].midi)}`);
      };
      expect(contour(2)).toEqual(contour(0));
    }
  });

  it('stays within a ninth per bar and never repeats a pitch three times', () => {
    for (const seed of seeds) {
      let run = 0;
      let last = -1;
      for (let bar = 0; bar < 16; bar++) {
        const pitches = melody(bar, seed).map((n) => n.midi);
        expect(Math.max(...pitches) - Math.min(...pitches)).toBeLessThanOrEqual(14);
        for (const m of pitches) {
          run = m === last ? run + 1 : 1;
          last = m;
          expect(run).toBeLessThan(3);
        }
      }
    }
  });

  it('keeps a note length fixed whatever else sounds', () => {
    for (const seed of seeds) {
      const lengths = new Map<string, number>();
      for (const i of [0.4, 0.55, 0.7, 0.85, 1]) {
        for (let bar = 0; bar < 4; bar++) {
          for (const n of melody(bar, seed, i)) {
            const k = `${bar}|${n.t}`;
            expect(lengths.get(k) ?? n.dur).toBe(n.dur);
            lengths.set(k, n.dur);
          }
        }
      }
    }
  });

  it.skipIf(!cfg.bass.pedal)('bass: holds the tonic under every chord (pedal point)', () => {
    for (let bar = 0; bar < 8; bar++) {
      const bass = generateBar(bar, 1, 1, mood).bass;
      expect(bass.length).toBeGreaterThan(0);
      for (const n of bass) expect(n.midi).toBe(cfg.tonic - 24);
    }
  });

  it.skipIf(!cfg.bass.walk)('bass: root on beat 1, steps into the next chord on beat 4, holds in the cadence bar', () => {
    for (let bar = 0; bar < 8; bar++) {
      const bass = generateBar(bar, 1, 1, mood).bass;
      const c = chordAt(cfg, bar);
      expect(bass[0].t).toBe(0);
      expect(bass[0].midi % 12).toBe((cfg.tonic + c.root + 12) % 12);
      if (bar % 4 === 3) {
        expect(bass).toHaveLength(1);
        expect(bass[0].dur).toBe(4);
        continue;
      }
      const approach = bass.find((n) => n.t === 3)!;
      const nextRoot = cfg.tonic - 24 + chordAt(cfg, bar + 1).root;
      expect(Math.abs(approach.midi - nextRoot)).toBeGreaterThan(0);
      expect(Math.abs(approach.midi - nextRoot)).toBeLessThanOrEqual(3); // one scale step
      expect(approach.midi).not.toBe(bass[0].midi); // it walks, not repeats the root
    }
  });

  it('pads: voiced in one octave so shared chord tones keep their pitch across chord changes', () => {
    const low = cfg.pads.low;
    const pads = (bar: number) => generateBar(bar, 1, 1, mood).pads.filter((n) => n.t === 0).map((n) => n.midi);
    for (let bar = 0; bar < 8; bar++) {
      const here = pads(bar);
      for (const m of here) {
        expect(m).toBeGreaterThanOrEqual(low);
        expect(m).toBeLessThan(low + 12);
      }
      const next = pads(bar + 1);
      for (const m of here) if (next.some((x) => x % 12 === m % 12)) expect(next).toContain(m);
    }
  });

  it('plays details as an arpeggio of the bar chord, above the melody register', () => {
    const arp = cfg.details;
    for (const seed of seeds) {
      for (let bar = 0; bar < 8; bar++) {
        for (const n of generateBar(bar, seed, 1, mood).details) {
          expect(triad(bar)).toContain(n.midi % 12);
          expect(n.midi).toBeGreaterThanOrEqual(arp.low);
        }
      }
    }
  });

  it('builds the arpeggio up with intensity: entry-0 notes first, the full pattern at the top', () => {
    const arp = cfg.details;
    const beatsPerNote = 4 / arp.pattern.length;
    const times = (i: number) => generateBar(0, 1, i, mood).details.map((n) => n.t);
    expect(times(0.8)).toEqual(arp.entry.flatMap((e, k) => (e === 0 ? [k * beatsPerNote] : [])));
    expect(times(1)).toEqual(arp.pattern.map((_, k) => k * beatsPerNote));
  });
});

describe('layer levels', () => {
  it('is silent below the threshold and louder as intensity rises', () => {
    for (const layer of LAYER_NAMES) {
      const thr = LAYERS[layer].threshold;
      if (thr > 0) {
        expect(layerDensity(layer, thr - 0.01)).toBeNull();
        expect(layerGain(layer, thr - 0.01)).toBe(0);
      }
      let prev = -1;
      for (let i = thr; i <= 1.0001; i += 0.02) {
        const g = layerGain(layer, Math.min(1, i));
        expect(g).toBeGreaterThanOrEqual(prev);
        prev = g;
      }
      expect(layerGain(layer, 1)).toBeGreaterThan(0);
    }
  });

  it('fades in rather than cutting in', () => {
    for (const layer of LAYER_NAMES) {
      const thr = LAYERS[layer].threshold;
      expect(layerPresence(layer, thr)).toBe(0);
      const mid = layerPresence(layer, thr + 0.03);
      expect(mid).toBeGreaterThan(0);
      expect(mid).toBeLessThan(1);
      if (thr + 0.06 <= 1) expect(layerPresence(layer, thr + 0.06)).toBeCloseTo(1);
    }
  });
});
