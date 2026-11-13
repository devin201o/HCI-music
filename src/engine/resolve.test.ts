import { describe, expect, it } from 'vitest';
import { addMarker, addVariation, moveMarker, movePoint, paintRegion, setSegmentLocked } from '../model/edits';
import { deriveSegments } from '../model/segments';
import type { ProjectDoc } from '../model/types';
import { blankDoc } from '../model/types';
import { barSeconds, duckAt, eventsInWindow, layoutBars, notesFor } from './resolve';

const TEMPO = 120; // 2-second bars

function docWithCurve(points: [number, number][], duration = 40): ProjectDoc {
  return { ...blankDoc(duration), curve: points.map(([t, v], i) => ({ id: `p${i}`, t, v })) };
}

/** Notes of every bar, keyed by the time the bar starts. */
function music(doc: ProjectDoc): Map<number, string> {
  const out = new Map<number, string>();
  for (const bar of layoutBars(doc, TEMPO)) out.set(Math.round(bar.start * 1000) / 1000, JSON.stringify(notesFor(bar)));
  return out;
}

describe('layoutBars', () => {
  it('covers the timeline with bars carrying mood, seed and mean intensity', () => {
    const doc = docWithCurve([[0, 0], [40, 1]]);
    expect(barSeconds(TEMPO)).toBe(2);
    const bars = layoutBars(doc, TEMPO);
    expect(bars).toHaveLength(20);
    expect(bars[5]).toMatchObject({ barIndex: 5, start: 10, end: 12, mood: 'calm' });
    expect(bars[5].intensity).toBeCloseTo(11 / 40);
  });

  it('restarts the bar grid at every segment boundary, so changes land exactly on it', () => {
    let doc = docWithCurve([[0, 0.5], [40, 0.5]]);
    doc = paintRegion(doc, 5.3, 12.1, 'tense');
    const bars = layoutBars(doc, TEMPO);
    const tense = bars.filter((b) => b.mood === 'tense');
    expect(tense[0]).toMatchObject({ barIndex: 0, start: 5.3 });
    expect(tense[tense.length - 1].end).toBeCloseTo(12.1);
    // the bar before the boundary is cut short rather than running into the new mood
    const before = bars[bars.indexOf(tense[0]) - 1];
    expect(before).toMatchObject({ mood: 'calm', start: 4, end: 5.3 });
    const after = bars[bars.indexOf(tense[tense.length - 1]) + 1];
    expect(after).toMatchObject({ mood: 'calm', barIndex: 0 });
    expect(after.start).toBeCloseTo(12.1);
    // no gaps, no overlaps
    for (let i = 1; i < bars.length; i++) expect(bars[i].start).toBeCloseTo(bars[i - 1].end);
    expect(bars[bars.length - 1].end).toBe(40);
  });
});

describe('locality', () => {
  it('editing the curve in one place leaves the notes elsewhere unchanged', () => {
    const doc = docWithCurve([[0, 0.9], [10, 0.9], [13, 0.9], [16, 0.9], [40, 0.9]]);
    const before = music(doc);
    const after = music(movePoint(doc, 'p2', 13, 0.1));
    let changed = 0;
    for (const [start, notes] of before) {
      if (after.get(start) === notes) continue;
      changed++;
      // only bars overlapping 10s..16s may differ
      expect(start).toBeGreaterThanOrEqual(10);
      expect(start).toBeLessThan(16);
    }
    expect(changed).toBeGreaterThan(0);
  });

  it('a variation changes only that segment', () => {
    let doc = docWithCurve([[0, 1], [40, 1]]);
    doc = addMarker(doc, 'transition', 12, 'cutA');
    doc = addMarker(doc, 'transition', 24, 'cutB');
    const before = music(doc);
    const after = music(addVariation(doc, 'cutA', 987654));
    for (const [start, notes] of before) {
      if (start >= 12 && start < 24) expect(after.get(start), `bar at ${start}`).not.toBe(notes);
      else expect(after.get(start), `bar at ${start}`).toBe(notes);
    }
  });

  it('adding or moving a boundary leaves the music before it and in later segments unchanged', () => {
    let doc = docWithCurve([[0, 1], [40, 1]]);
    doc = addMarker(doc, 'transition', 30, 'late');
    const before = music(doc);
    const withCut = addMarker(doc, 'transition', 15, 'cut');
    const after = music(withCut);
    for (const [start, notes] of before) {
      if (start < 14 || start >= 30) expect(after.get(start), `bar at ${start}`).toBe(notes);
    }
    const moved = music(moveMarker(withCut, 'cut', 17.5));
    for (const [start, notes] of after) {
      if (start < 14 || start >= 30) expect(moved.get(start), `bar at ${start}`).toBe(notes);
    }
    expect(moved.has(17.5)).toBe(true);
  });

  it('a locked segment is unaffected by curve edits just outside it', () => {
    let doc = docWithCurve([[0, 0.3], [20, 0.9], [40, 0.3]]);
    doc = addMarker(doc, 'transition', 12, 'a');
    doc = addMarker(doc, 'transition', 24, 'b');
    doc = setSegmentLocked(doc, 'a', true);
    expect(deriveSegments(doc).find((s) => s.key === 'a')!.locked).toBe(true);
    const before = music(doc);
    // drag the last point; the pin at 24s stops the change reaching the locked segment
    const last = doc.curve[doc.curve.length - 1];
    const after = music(movePoint(doc, last.id, 26, 1));
    for (const [start, notes] of before) {
      if (start >= 12 && start < 24) expect(after.get(start), `bar at ${start}`).toBe(notes);
    }
  });
});

describe('eventsInWindow', () => {
  it('returns the same events whether a span is read in one go or in slices', () => {
    let doc = docWithCurve([[0, 1], [40, 1]]);
    doc = addMarker(doc, 'accent', 7.3);
    doc = addMarker(doc, 'transition', 15.1);
    doc = paintRegion(doc, 3.33, 9.77, 'tense');
    const whole = eventsInWindow(doc, TEMPO, 0, 20);
    const sliced = [];
    for (let t = 0; t < 20; t += 0.15) sliced.push(...eventsInWindow(doc, TEMPO, t, Math.min(20, t + 0.15)));
    expect(sliced.length).toBe(whole.length);
    expect(whole.some((e) => e.kind === 'accent' && e.time === 7.3)).toBe(true);
    expect(whole.filter((e) => e.kind === 'riser')).toHaveLength(1);
    expect(whole.filter((e) => e.kind === 'fill').length).toBeGreaterThan(0);
  });

  it('switches mood exactly at a mood boundary', () => {
    let doc = docWithCurve([[0, 1], [40, 1]]);
    doc = paintRegion(doc, 5.3, 12.1, 'tense');
    for (const e of eventsInWindow(doc, TEMPO, 0, 20)) {
      if (e.kind !== 'note') continue;
      expect(e.mood, `note at ${e.time}`).toBe(e.time >= 5.3 && e.time < 12.1 ? 'tense' : 'calm');
      // and nothing is held across the boundary
      if (e.time < 5.3) expect(e.time + e.dur).toBeLessThanOrEqual(5.3 + 0.051);
    }
    // the new segment opens on a downbeat
    expect(eventsInWindow(doc, TEMPO, 5.3, 5.31).length).toBeGreaterThan(0);
  });

  it('places accents at the exact marker time and risers before transitions', () => {
    let doc = docWithCurve([[0, 0.5], [40, 0.5]]);
    doc = addMarker(doc, 'accent', 3.21);
    doc = addMarker(doc, 'transition', 10);
    const ev = eventsInWindow(doc, TEMPO, 0, 12);
    expect(ev.find((e) => e.kind === 'accent')!.time).toBe(3.21);
    const riser = ev.find((e) => e.kind === 'riser')!;
    expect(riser.kind === 'riser' && riser.time + riser.dur).toBeCloseTo(10);
    expect(riser.time).toBeLessThan(10);
    for (const f of ev.filter((e) => e.kind === 'fill')) expect(f.time).toBeLessThan(10);
  });

  it('picks up a riser already under way after a seek', () => {
    const doc = addMarker(docWithCurve([[0, 0.5], [40, 0.5]]), 'transition', 10);
    const ev = eventsInWindow(doc, TEMPO, 9, 9.15, true).filter((e) => e.kind === 'riser');
    expect(ev).toHaveLength(1);
    expect(ev[0].kind === 'riser' && ev[0].dur).toBeCloseTo(1);
  });

  it('picks up held notes when playback starts in the middle of them', () => {
    const doc = docWithCurve([[0, 0.1], [40, 0.1]]); // pads only: one 2-second chord per bar
    const cold = eventsInWindow(doc, TEMPO, 0.5, 0.65);
    expect(cold).toHaveLength(0);
    const resumed = eventsInWindow(doc, TEMPO, 0.5, 0.65, true);
    expect(resumed.length).toBeGreaterThan(0);
    for (const e of resumed) {
      expect(e.time).toBe(0.5);
      expect(e.kind === 'note' && e.dur).toBeCloseTo(1.5);
    }
  });

  it('never schedules past the end of the timeline', () => {
    const doc = docWithCurve([[0, 1], [5, 1]], 5);
    for (const e of eventsInWindow(doc, TEMPO, 0, 100)) expect(e.time).toBeLessThan(5);
  });
});

describe('duckAt', () => {
  it('is 0 inside a silence marker and 1 outside', () => {
    let doc = docWithCurve([[0, 1], [40, 1]]);
    doc = addMarker(doc, 'silence', 5);
    expect(duckAt(doc, 4.9)).toBe(1);
    expect(duckAt(doc, 5.5)).toBe(0);
    expect(duckAt(doc, 7.1)).toBe(1);
  });
});
