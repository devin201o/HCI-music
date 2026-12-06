import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyReplacements, checkDraft, draftLayout, splitAtPaintEdges, validateSeed } from './phraseDraft';
import { compilePhraseSlice, lintPhraseSlice, parsePhraseSlice } from './vendor/phraseslice/phrase-slice';

const seed = readFileSync('scripts/revise/fixtures/phraseslices_score.txt', 'utf8');
const range = { startTick: 205560, endTick: 216720 };
const draft = splitAtPaintEdges(seed, range);
const { parts, clocks } = draftLayout(draft, range);
const prediction = [{ tick: range.startTick, v: 0.63, a: -0.43, t: 0.92 }];
const originalPart = draft.split('\n')[[...parts][0] - 1];
const change = (newText: string) => applyReplacements(draft, [{ oldText: originalPart, newText }], parts);
const valid = '    Clarinet: r e F#5 h v57 A5 q v54 r s';

describe('PhraseSlice draft contract', () => {
  it('bundles the exact original sounding events and reference records', () => {
    expect(() => validateSeed(seed, readFileSync('composition.mid'), JSON.parse(readFileSync('trajectory.json', 'utf8')))).not.toThrow();
    expect(parsePhraseSlice(seed).phrases).toHaveLength(38);
  });

  it('splits both paint edges, including sustained notes and rests, without changing compiled MIDI', () => {
    expect(clocks[0].startTick).toBe(range.startTick);
    expect(clocks.at(-1)?.endTick).toBe(range.endTick);
    expect(compilePhraseSlice(draft)).toEqual(compilePhraseSlice(seed));
    expect(lintPhraseSlice(draft, { parent: seed, interval: range })).toEqual([]);
    const tuplet = '[Keys]\nphrase short length=q\n  slice 0s..0.5s\n    Keys: C4 q3 r 160ticks\n';
    const split = splitAtPaintEdges(tuplet, { startTick: 120, endTick: 360 });
    expect(split).toContain('C4 200ticks');
    expect(compilePhraseSlice(split)).toEqual(compilePhraseSlice(tuplet));
  });

  it('enforces a unique nonoverlapping exact batch confined to fixed instrument bodies', () => {
    expect(() => applyReplacements(draft, [{ oldText: 'r w', newText: 'r h' }], parts)).toThrow('exactly once');
    expect(() => applyReplacements(draft, [{ oldText: originalPart, newText: valid }, { oldText: originalPart.slice(1), newText: valid }], parts)).toThrow('overlap');
    expect(() => applyReplacements(draft, [{ oldText: 'slice 214.125s..216s', newText: 'slice 214.125s..217s' }], parts)).toThrow('only the marked');
    expect(() => change(`${valid}\n    Drums: r q`)).toThrow('add or remove lines');
    expect(checkDraft(change(valid), seed, range, prediction, clocks)).toEqual([]);
  });

  it('reports exact track lengths, ties, clock, setup, reference, protected events and mood failures', () => {
    expect(checkDraft(change(`${valid} r q`), seed, range, prediction, clocks)).toContainEqual(expect.objectContaining({
      code: 'part-duration', instrument: 'Clarinet', expectedTicks: 1800, actualTicks: 2280,
      slice: expect.objectContaining({ startTick: 205560, endTick: 207360 }),
    }));
    const revision = { parent: seed, interval: range, requireChange: true };
    const edited = change(valid);
    const lintCodes = (text: string) => lintPhraseSlice(text, revision).map(d => d.code);
    expect(lintCodes(edited.replace('slice 214.125s..216s', 'slice 214.126s..216s'))).toContain('clock');
    expect(lintCodes(change(valid.replace('F#5 h v57', 'F#5 h~ v57')))).toContain('tie');
    expect(lintCodes(edited.replace('@channel 0', '@channel 8'))).toContain('setup-changed');
    expect(lintCodes(edited.replace('Manic, out-of-control acceleration.', 'Different cue.'))).toContain('reference-changed');
    expect(lintCodes(edited.replace('E4 e F#4 e', 'D4 e F#4 e'))).toContain('protected-note-removed');
    expect(lintCodes(edited.replace('Brass: (D#4 F#4 A#4) s v120', 'Brass: (D4 F#4 A#4) s v120'))).toContain('protected-note-removed');
    expect(lintCodes(draft)).toContain('no-sounding-change');
    for (const invalid of [[], [{ ...prediction[0], v: Infinity }], [{ ...prediction[0], t: 1.01 }],
      [...prediction, prediction[0]], [...prediction, { ...prediction[0], tick: range.endTick }],
      [...prediction, { ...prediction[0], tick: range.startTick + 120 }]]) {
      expect(checkDraft(edited, seed, range, invalid, clocks).map(d => d.code)).toContain('prediction');
    }
  });
});
