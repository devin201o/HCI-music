import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatMoodLine, parseScoreMood } from '../../model/scoreMood';
import { formatTensionRequest } from '../../model/tensionCurve';
import { applyReplacements, checkDraft, draftLayout, openDraft, sealDraftText, splitAtPaintEdges, validateSeed } from './phraseDraft';
import { compilePhraseSlice, lintPhraseSlice, parsePhraseSlice } from './vendor/phraseslice/phrase-slice';

const seed = readFileSync('scripts/revise/fixtures/phraseslices_score.txt', 'utf8');
const range = { startTick: 205560, endTick: 216720 };
const draft = openDraft(seed, range);
const { parts, clocks, moodLine } = draftLayout(draft, range);
const anchors = [{ tick: range.startTick, v: 0.63, a: -0.43, t: 0.92 }];
const filled = formatMoodLine(range, anchors);
const originalPart = draft.split('\n')[[...parts][0] - 1];
const change = (newText: string) => applyReplacements(draft, [{ oldText: originalPart, newText }], parts);
const valid = '    Clarinet: r e F#5 h v57 A5 q v54 r s';

describe('PhraseSlice draft contract', () => {
  it('bundles the exact original sounding events', () => {
    expect(() => validateSeed(seed, readFileSync('composition.mid'))).not.toThrow();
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
    expect(() => applyReplacements(draft, [{ oldText: formatMoodLine(range), newText: filled }], parts)).toThrow('only the marked');
    const edited = applyReplacements(draft, [{ oldText: originalPart, newText: valid },
      { oldText: formatMoodLine(range), newText: filled }], parts, moodLine);
    expect(checkDraft(edited, seed, range, clocks)).toEqual([]);
  });

  it('reports exact track lengths, ties, clock, setup, reference, protected events and mood failures', () => {
    expect(checkDraft(change(`${valid} r q`).replace(formatMoodLine(range), filled), seed, range, clocks)).toContainEqual(expect.objectContaining({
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
    for (const invalid of [[], [{ ...anchors[0], v: Infinity }], [{ ...anchors[0], t: 1.01 }],
      [...anchors, anchors[0]], [...anchors, { ...anchors[0], tick: range.endTick }],
      [...anchors, { ...anchors[0], tick: range.startTick + 120 }]]) {
      expect(checkDraft(edited.replace(formatMoodLine(range), formatMoodLine(range, invalid)), seed, range, clocks))
        .toContainEqual(expect.objectContaining({ code: 'mood', line: moodLine }));
    }
    expect(checkDraft(edited.replace(formatMoodLine(range), formatMoodLine({ ...range, endTick: range.endTick + 120 }, anchors)), seed, range, clocks))
      .toContainEqual(expect.objectContaining({ code: 'mood', message: expect.stringContaining('keep the paint bounds') }));
    expect(() => parseScoreMood(edited)).toThrow('needs 1–96 anchors');
  });

  it('compares the entire curve against the immutable drawing, even if its temporary comment is cleared', () => {
    const goal = { ...range, tensionCurve: [{ tick: range.startTick, t: 0.2 }, { tick: range.endTick, t: 0.2 }] };
    const withRequest = openDraft(seed, goal);
    const comment = formatTensionRequest(goal.tensionCurve);
    const slot = draftLayout(withRequest, goal);
    const exact = formatMoodLine(goal, goal.tensionCurve.map(point => ({ ...point, v: 0.1, a: 0.2 })));
    const overshoot = formatMoodLine(goal, [{ ...goal.tensionCurve[0], v: 0.1, a: 0.2 },
      { tick: 207360, v: 0.1, a: 0.2, t: 0.5 }, { ...goal.tensionCurve[1], v: 0.1, a: 0.2 }]);
    expect(() => applyReplacements(withRequest, [{ oldText: comment, newText: comment.replace('0.2', '0.5') }],
      slot.parts, slot.moodLine, slot.requestLine)).toThrow('leave the @user_request comment');
    const cleared = applyReplacements(withRequest, [{ oldText: comment, newText: '' }, { oldText: originalPart, newText: valid },
      { oldText: formatMoodLine(goal), newText: overshoot }], slot.parts, slot.moodLine, slot.requestLine);
    expect(checkDraft(cleared, seed, goal, slot.clocks)).toContainEqual(expect.objectContaining({ code: 'mood',
      message: expect.stringContaining('Drawn tension at tick 207360') }));
    const repaired = cleared.replace(overshoot, exact);
    expect(checkDraft(repaired, seed, goal, slot.clocks)).toEqual([]);
    expect(sealDraftText(repaired, slot.requestLine)).toBe(change(valid).replace(formatMoodLine(range), exact));
    const noNotes = withRequest.replace(formatMoodLine(goal), exact);
    expect(checkDraft(noNotes, seed, goal, slot.clocks)).toContainEqual(expect.objectContaining({ code: 'no-sounding-change' }));
  });

  it('rejects rewriting inherited mood, even when the inherited span overlaps the paint', () => {
    const parent = change(valid).replace(formatMoodLine(range), filled);
    const next = openDraft(parent, range);
    const layout = draftLayout(next, range);
    const mood = formatMoodLine(range, [{ ...anchors[0], t: 0.3 }]);
    const edited = next.replace(valid, valid.replace('v57', 'v58')).replace(formatMoodLine(range), mood);
    expect(checkDraft(edited, parent, range, layout.clocks)).toEqual([]);
    expect(() => applyReplacements(next, [{ oldText: filled, newText: mood }], layout.parts, layout.moodLine)).toThrow('only the marked');
    expect(checkDraft(edited.replace(filled, mood), parent, range, layout.clocks)).toContainEqual(expect.objectContaining({
      code: 'mood', message: expect.stringContaining('inherited'),
    }));
  });
});
