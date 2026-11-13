import { describe, expect, it } from 'vitest';
import { commit, initHistory, redo, undo } from '../state/history';
import { meanOver, simplify, simplifyToCount, valueAt } from './curve';
import {
  acceptAllSuggestions, addMarker, addPoint, addVariation, deleteMarker, deletePoint, deleteRegion, moveMarker,
  movePoint, paintRegion, replaceCurveRange, resizeRegion, setDuration, setMarkerLength, setSegmentLocked,
  stepVariation,
} from './edits';
import { parseProject, serializeProject } from './project';
import { START_KEY, deriveSegments, violatesLocks } from './segments';
import type { ProjectDoc, Suggestion } from './types';
import { blankDoc, defaultSettings } from './types';

const curveDoc = (pts: [number, number][], duration = 30): ProjectDoc => ({
  ...blankDoc(duration),
  curve: pts.map(([t, v], i) => ({ id: `p${i}`, t, v })),
});

describe('curve', () => {
  const c = curveDoc([[0, 0], [10, 1], [20, 0.5]]).curve;

  it('interpolates linearly and holds flat outside the points', () => {
    expect(valueAt(c, -1)).toBe(0);
    expect(valueAt(c, 5)).toBeCloseTo(0.5);
    expect(valueAt(c, 15)).toBeCloseTo(0.75);
    expect(valueAt(c, 25)).toBe(0.5);
    expect(valueAt([], 3)).toBe(0.5);
  });

  it('computes exact means across breakpoints', () => {
    expect(meanOver(c, 0, 10)).toBeCloseTo(0.5);
    expect(meanOver(c, 0, 20)).toBeCloseTo((5 + 7.5) / 20);
    expect(meanOver(c, 20, 30)).toBeCloseTo(0.5);
  });

  it('simplifies a noisy stroke to its shape', () => {
    const stroke = Array.from({ length: 101 }, (_, i) => ({
      x: i,
      y: (i < 50 ? i : 100 - i) + Math.sin(i * 12.9898) * 0.4,
    }));
    const out = simplify(stroke, 2);
    expect(out.length).toBeLessThan(8);
    expect(out[0]).toBe(stroke[0]);
    expect(out[out.length - 1]).toBe(stroke[100]);
    expect(out.some((p) => Math.abs(p.x - 50) <= 2)).toBe(true);
  });

  it('reduces to a target number of points', () => {
    const wave = Array.from({ length: 200 }, (_, i) => ({ x: i / 199, y: 0.5 + 0.4 * Math.sin(i / 12) }));
    const out = simplifyToCount(wave, 8, 12);
    expect(out.length).toBeGreaterThanOrEqual(8);
    expect(out.length).toBeLessThanOrEqual(12);
    const line = Array.from({ length: 200 }, (_, i) => ({ x: i / 199, y: 0.5 }));
    const flat = simplifyToCount(line, 8, 12);
    expect(flat.length).toBeGreaterThanOrEqual(8);
    expect(flat.length).toBeLessThanOrEqual(12);
  });
});

describe('curve edits', () => {
  it('adds, moves and deletes points, keeping order', () => {
    let doc = curveDoc([[0, 0.5], [30, 0.5]]);
    doc = addPoint(doc, 10, 0.9, 'mid');
    expect(doc.curve.map((p) => p.t)).toEqual([0, 10, 30]);
    doc = movePoint(doc, 'mid', 50, 2);
    const mid = doc.curve.find((p) => p.id === 'mid')!;
    expect(mid.t).toBeLessThan(30); // cannot pass its neighbour
    expect(mid.v).toBe(1);
    expect(deletePoint(doc, 'mid').curve).toHaveLength(2);
  });

  it('freehand replaces only the drawn range', () => {
    let doc = curveDoc([[0, 0.5], [5, 0.2], [12, 0.8], [30, 0.5]]);
    doc = replaceCurveRange(doc, [{ t: 10, v: 0.1 }, { t: 15, v: 0.9 }]);
    expect(doc.curve.map((p) => p.t)).toEqual([0, 5, 10, 15, 30]);
  });
});

describe('markers', () => {
  it('adds, moves, resizes and deletes', () => {
    let doc = addMarker(blankDoc(), 'silence', 5, 's');
    expect(doc.markers[0].length).toBe(2);
    doc = setMarkerLength(doc, 's', 4);
    expect(doc.markers[0].length).toBe(4);
    doc = moveMarker(doc, 's', 100);
    expect(doc.markers[0].t).toBe(26);
    expect(deleteMarker(doc, 's').markers).toHaveLength(0);
  });
});

describe('mood regions', () => {
  it('paints over other moods, splitting and trimming them', () => {
    let doc = paintRegion(blankDoc(), 0, 20, 'sad');
    doc = paintRegion(doc, 5, 10, 'tense');
    expect(doc.regions.map((r) => [r.mood, r.start, r.end])).toEqual([
      ['sad', 0, 5],
      ['tense', 5, 10],
      ['sad', 10, 20],
    ]);
  });

  it('merges touching regions of the same mood', () => {
    let doc = paintRegion(blankDoc(), 0, 10, 'calm');
    const id = doc.regions[0].id;
    doc = paintRegion(doc, 10, 15, 'calm');
    expect(doc.regions).toHaveLength(1);
    expect(doc.regions[0]).toMatchObject({ id, start: 0, end: 15 });
  });

  it('resizes up to neighbours and deletes', () => {
    let doc = paintRegion(blankDoc(), 0, 10, 'sad');
    doc = paintRegion(doc, 15, 20, 'tense');
    const sad = doc.regions[0].id;
    doc = resizeRegion(doc, sad, 'end', 18);
    expect(doc.regions[0].end).toBe(15);
    expect(deleteRegion(doc, sad).regions).toHaveLength(1);
  });
});

describe('segments', () => {
  it('splits at transition markers and mood edges only', () => {
    let doc = blankDoc(30);
    expect(deriveSegments(doc).map((s) => s.key)).toEqual([START_KEY]);
    doc = addMarker(doc, 'accent', 3);
    doc = addMarker(doc, 'silence', 4);
    expect(deriveSegments(doc)).toHaveLength(1);
    doc = addMarker(doc, 'transition', 10, 'cut');
    doc = paintRegion(doc, 15, 20, 'tense');
    const segs = deriveSegments(doc);
    expect(segs.map((s) => [s.start, s.end, s.mood])).toEqual([
      [0, 10, 'calm'],
      [10, 15, 'calm'],
      [15, 20, 'tense'],
      [20, 30, 'calm'],
    ]);
  });

  it('keeps segment identity and seed when boundaries are added elsewhere', () => {
    let doc = addMarker(blankDoc(30), 'transition', 10, 'cut');
    const before = deriveSegments(doc);
    doc = addMarker(doc, 'transition', 20, 'cut2');
    const after = deriveSegments(doc);
    expect(after[0]).toMatchObject({ key: before[0].key, seed: before[0].seed });
    expect(after[1]).toMatchObject({ key: 'cut', seed: before[1].seed });
    expect(after[2].seed).not.toBe(after[1].seed);
    // moving a boundary keeps the seeds too
    const moved = deriveSegments(moveMarker(doc, 'cut', 12));
    expect(moved.map((s) => s.seed)).toEqual(after.map((s) => s.seed));
  });

  it('keeps the last few seeds and can flip between them', () => {
    let doc = blankDoc(30);
    const original = deriveSegments(doc)[0].seed;
    doc = addVariation(doc, START_KEY, 111);
    doc = addVariation(doc, START_KEY, 222);
    expect(deriveSegments(doc)[0]).toMatchObject({ seed: 222, seedIndex: 2, seedCount: 3 });
    doc = stepVariation(doc, START_KEY, -2);
    expect(deriveSegments(doc)[0].seed).toBe(original);
    doc = stepVariation(doc, START_KEY, 1);
    expect(deriveSegments(doc)[0].seed).toBe(111);
    for (let i = 0; i < 10; i++) doc = addVariation(doc, START_KEY, 1000 + i);
    expect(deriveSegments(doc)[0].seedCount).toBe(5);
  });
});

describe('locks', () => {
  const base = () => {
    let doc = curveDoc([[0, 0.3], [15, 0.9], [30, 0.3]]);
    doc = addMarker(doc, 'transition', 10, 'a');
    doc = addMarker(doc, 'transition', 20, 'b');
    return setSegmentLocked(doc, 'a', true); // locks 10..20
  };

  it('pins the curve at both edges without changing its shape', () => {
    const doc = base();
    expect(doc.curve.map((p) => p.t)).toEqual([0, 10, 15, 20, 30]);
    expect(valueAt(doc.curve, 10)).toBeCloseTo(0.7);
  });

  it('rejects every kind of edit inside the locked segment', () => {
    const doc = base();
    const mid = doc.curve.find((p) => p.t === 15)!;
    const pin = doc.curve.find((p) => p.t === 10)!;
    expect(violatesLocks(doc, addPoint(doc, 12, 0.1))).toBe(true);
    expect(violatesLocks(doc, movePoint(doc, mid.id, 15, 0.1))).toBe(true);
    expect(violatesLocks(doc, deletePoint(doc, mid.id))).toBe(true);
    expect(violatesLocks(doc, deletePoint(doc, pin.id))).toBe(true);
    expect(violatesLocks(doc, addMarker(doc, 'accent', 14))).toBe(true);
    expect(violatesLocks(doc, addMarker(doc, 'transition', 14))).toBe(true);
    expect(violatesLocks(doc, addMarker(doc, 'silence', 9))).toBe(true); // reaches into it
    expect(violatesLocks(doc, paintRegion(doc, 12, 18, 'sad'))).toBe(true);
    expect(violatesLocks(doc, paintRegion(doc, 5, 25, 'sad'))).toBe(true);
    expect(violatesLocks(doc, moveMarker(doc, 'a', 9))).toBe(true);
    expect(violatesLocks(doc, moveMarker(doc, 'b', 22))).toBe(true);
    expect(violatesLocks(doc, deleteMarker(doc, 'b'))).toBe(true);
    expect(violatesLocks(doc, addVariation(doc, 'a', 5))).toBe(true);
    expect(violatesLocks(doc, setDuration(doc, 15))).toBe(true);
  });

  it('allows edits outside it', () => {
    const doc = base();
    expect(violatesLocks(doc, addPoint(doc, 5, 0.1))).toBe(false);
    expect(violatesLocks(doc, addMarker(doc, 'accent', 25))).toBe(false);
    expect(violatesLocks(doc, paintRegion(doc, 20, 30, 'sad'))).toBe(false);
    expect(violatesLocks(doc, addVariation(doc, 'b', 5))).toBe(false);
    expect(violatesLocks(doc, setSegmentLocked(doc, 'a', false))).toBe(false);
  });

  it('accept-all keeps the curve inside locked segments', () => {
    const doc = base();
    const sugg: Suggestion[] = [
      { id: '1', kind: 'point', t: 0, v: 0.1, reason: '' },
      { id: '2', kind: 'point', t: 14, v: 0.1, reason: '' },
      { id: '3', kind: 'point', t: 30, v: 0.8, reason: '' },
      { id: '4', kind: 'marker', t: 16, reason: '' },
      { id: '5', kind: 'marker', t: 25, reason: '' },
    ];
    const next = acceptAllSuggestions(doc, sugg);
    expect(violatesLocks(doc, next)).toBe(false);
    expect(next.curve.map((p) => p.t)).toEqual([0, 10, 15, 20, 30]);
    expect(next.curve[0].v).toBe(0.1);
    expect(next.markers.map((m) => m.t)).toEqual([10, 20, 25]);
  });
});

describe('duration', () => {
  it('trims content when shortened and keeps the curve value at the new end', () => {
    let doc = curveDoc([[0, 0], [30, 1]]);
    doc = addMarker(doc, 'accent', 25);
    doc = paintRegion(doc, 10, 30, 'sad');
    doc = setDuration(doc, 15);
    expect(doc.markers).toHaveLength(0);
    expect(doc.regions[0].end).toBe(15);
    expect(doc.curve[doc.curve.length - 1]).toMatchObject({ t: 15, v: 0.5 });
  });
});

describe('save and load', () => {
  it('round-trips a project', () => {
    let doc = curveDoc([[0, 0.2], [12, 0.9], [30, 0.4]]);
    doc = addMarker(doc, 'silence', 8);
    doc = addMarker(doc, 'transition', 14, 'cut');
    doc = paintRegion(doc, 14, 30, 'triumphant');
    doc = addVariation(doc, 'cut', 777);
    doc = setSegmentLocked(doc, START_KEY, true);
    const settings = { ...defaultSettings(), tempo: 96, mutes: { ...defaultSettings().mutes, bass: true } };
    const file = parseProject(serializeProject(doc, settings, 'clip.mp4'));
    expect(file.doc).toEqual(doc);
    expect(file.settings).toEqual(settings);
    expect(file.videoName).toBe('clip.mp4');
  });

  it('rejects files that are not projects and sanitises bad values', () => {
    expect(() => parseProject('not json')).toThrow();
    expect(() => parseProject('{"kind":"other"}')).toThrow();
    const file = parseProject(
      JSON.stringify({
        kind: 'arc-score-project',
        version: 1,
        doc: { duration: 10, curve: [{ t: 50, v: 7 }, { t: 'x' }], markers: [{ type: 'nope', t: 1 }], regions: [] },
        settings: { tempo: 9999 },
      }),
    );
    expect(file.doc.curve).toHaveLength(1);
    expect(file.doc.curve[0]).toMatchObject({ t: 10, v: 1 });
    expect(file.doc.markers).toHaveLength(0);
    expect(file.settings.tempo).toBe(180);
  });
});

describe('history', () => {
  it('undoes and redoes, and a new edit clears redo', () => {
    let h = initHistory('a');
    h = commit(h, 'b');
    h = commit(h, 'c');
    h = undo(h);
    expect(h.present).toBe('b');
    h = redo(h);
    expect(h.present).toBe('c');
    h = undo(undo(h));
    expect(h.present).toBe('a');
    expect(undo(h)).toBe(h);
    h = commit(h, 'z');
    expect(h.future).toHaveLength(0);
    expect(redo(h)).toBe(h);
  });

  it('records a whole drag as one step', () => {
    let h = initHistory(0);
    const dragStart = h.present;
    h = { ...h, present: 1 };
    h = { ...h, present: 2 };
    h = commit(h, h.present, dragStart);
    expect(undo(h).present).toBe(0);
  });
});
