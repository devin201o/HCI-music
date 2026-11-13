/**
 * Pure edit operations on the project document. Each returns a new document
 * (or the same one if nothing changed). Lock enforcement is not done here;
 * the store runs every result through violatesLocks().
 */
import { MARKERS, SEED_HISTORY } from '../config/mappings';
import { sortCurve, valueAt } from './curve';
import { deriveSegments, segmentState } from './segments';
import type { CurvePoint, Marker, MarkerType, Mood, MoodRegion, ProjectDoc, Suggestion } from './types';
import { clamp, uid } from './types';

const MIN_GAP = 0.01;
const MIN_REGION = 0.1;

// ------------------------------------------------------------------- curve

export function addPoint(doc: ProjectDoc, t: number, v: number, id = uid('p')): ProjectDoc {
  const tt = clamp(t, 0, doc.duration);
  if (doc.curve.some((p) => Math.abs(p.t - tt) < MIN_GAP)) return doc;
  const point: CurvePoint = { id, t: tt, v: clamp(v, 0, 1) };
  return { ...doc, curve: sortCurve([...doc.curve, point]) };
}

/** Move a point. It cannot pass its neighbours, which also keeps it out of locked ranges. */
export function movePoint(doc: ProjectDoc, id: string, t: number, v: number): ProjectDoc {
  const i = doc.curve.findIndex((p) => p.id === id);
  if (i < 0) return doc;
  const lo = i > 0 ? doc.curve[i - 1].t + MIN_GAP : 0;
  const hi = i < doc.curve.length - 1 ? doc.curve[i + 1].t - MIN_GAP : doc.duration;
  const next = { ...doc.curve[i], t: clamp(t, lo, Math.max(lo, hi)), v: clamp(v, 0, 1) };
  const curve = doc.curve.slice();
  curve[i] = next;
  return { ...doc, curve };
}

export function deletePoint(doc: ProjectDoc, id: string): ProjectDoc {
  if (!doc.curve.some((p) => p.id === id)) return doc;
  return { ...doc, curve: doc.curve.filter((p) => p.id !== id) };
}

/** Replace everything between the first and last new point (used by freehand drawing). */
export function replaceCurveRange(doc: ProjectDoc, points: { t: number; v: number }[]): ProjectDoc {
  if (points.length === 0) return doc;
  const fresh = points
    .map((p) => ({ id: uid('p'), t: clamp(p.t, 0, doc.duration), v: clamp(p.v, 0, 1) }))
    .sort((a, b) => a.t - b.t)
    .filter((p, i, arr) => i === 0 || p.t - arr[i - 1].t >= MIN_GAP);
  const a = fresh[0].t;
  const b = fresh[fresh.length - 1].t;
  const kept = doc.curve.filter((p) => p.t < a - MIN_GAP || p.t > b + MIN_GAP);
  return { ...doc, curve: sortCurve([...kept, ...fresh]) };
}

// ----------------------------------------------------------------- markers

export function addMarker(doc: ProjectDoc, type: MarkerType, t: number, id = uid('m')): ProjectDoc {
  const marker: Marker = { id, type, t: clamp(t, 0, doc.duration) };
  if (type === 'silence') {
    marker.length = Math.min(MARKERS.silence.defaultLength, Math.max(MARKERS.silence.minLength, doc.duration - marker.t));
  }
  return { ...doc, markers: [...doc.markers, marker].sort((a, b) => a.t - b.t) };
}

export function moveMarker(doc: ProjectDoc, id: string, t: number): ProjectDoc {
  const m = doc.markers.find((x) => x.id === id);
  if (!m) return doc;
  const tt = clamp(t, 0, doc.duration - (m.length ?? 0));
  if (tt === m.t) return doc;
  return { ...doc, markers: doc.markers.map((x) => (x.id === id ? { ...x, t: tt } : x)).sort((a, b) => a.t - b.t) };
}

export function setMarkerLength(doc: ProjectDoc, id: string, length: number): ProjectDoc {
  const m = doc.markers.find((x) => x.id === id);
  if (!m || m.type !== 'silence') return doc;
  const len = clamp(length, MARKERS.silence.minLength, Math.max(MARKERS.silence.minLength, doc.duration - m.t));
  return { ...doc, markers: doc.markers.map((x) => (x.id === id ? { ...x, length: len } : x)) };
}

export function deleteMarker(doc: ProjectDoc, id: string): ProjectDoc {
  if (!doc.markers.some((m) => m.id === id)) return doc;
  return { ...doc, markers: doc.markers.filter((m) => m.id !== id) };
}

// ------------------------------------------------------------ mood regions

/**
 * Paint a mood over [a, b]. Other moods underneath are trimmed or split;
 * touching regions of the same mood are merged into one (keeping the id of
 * the earliest, so its segment keeps its seed).
 */
export function paintRegion(doc: ProjectDoc, a: number, b: number, mood: Mood): ProjectDoc {
  let start = clamp(Math.min(a, b), 0, doc.duration);
  let end = clamp(Math.max(a, b), 0, doc.duration);
  if (end - start < MIN_REGION) return doc;

  const same = doc.regions.filter((r) => r.mood === mood && r.end >= start - 1e-6 && r.start <= end + 1e-6);
  let id = uid('r');
  if (same.length) {
    same.sort((x, y) => x.start - y.start);
    id = same[0].id;
    start = Math.min(start, same[0].start);
    end = Math.max(end, ...same.map((r) => r.end));
  }
  const out: MoodRegion[] = [];
  for (const r of doc.regions) {
    if (same.includes(r)) continue;
    if (r.end <= start || r.start >= end) {
      out.push(r);
      continue;
    }
    if (r.start < start && start - r.start >= MIN_REGION) out.push({ ...r, end: start });
    if (r.end > end && r.end - end >= MIN_REGION) {
      // the left piece keeps the id; a right piece split off gets a new one
      out.push({ ...r, id: r.start < start ? uid('r') : r.id, start: end });
    }
  }
  out.push({ id, mood, start, end });
  out.sort((x, y) => x.start - y.start);
  return { ...doc, regions: out };
}

/** Drag one edge of a region. It stops at neighbouring regions. */
export function resizeRegion(doc: ProjectDoc, id: string, edge: 'start' | 'end', t: number): ProjectDoc {
  const r = doc.regions.find((x) => x.id === id);
  if (!r) return doc;
  let lo = 0;
  let hi = doc.duration;
  for (const o of doc.regions) {
    if (o.id === id) continue;
    if (o.end <= r.start + 1e-6) lo = Math.max(lo, o.end);
    if (o.start >= r.end - 1e-6) hi = Math.min(hi, o.start);
  }
  const next =
    edge === 'start'
      ? { ...r, start: clamp(t, lo, r.end - MIN_REGION) }
      : { ...r, end: clamp(t, r.start + MIN_REGION, hi) };
  if (next.start === r.start && next.end === r.end) return doc;
  return { ...doc, regions: doc.regions.map((x) => (x.id === id ? next : x)) };
}

export function deleteRegion(doc: ProjectDoc, id: string): ProjectDoc {
  if (!doc.regions.some((r) => r.id === id)) return doc;
  return { ...doc, regions: doc.regions.filter((r) => r.id !== id) };
}

// ---------------------------------------------------------------- segments

/**
 * Lock or unlock a segment. Locking pins the curve at both edges so that
 * later edits outside cannot bend the line inside.
 */
export function setSegmentLocked(doc: ProjectDoc, key: string, locked: boolean): ProjectDoc {
  const seg = deriveSegments(doc).find((s) => s.key === key);
  if (!seg) return doc;
  let next = doc;
  if (locked) {
    for (const t of [seg.start, seg.end]) next = addPoint(next, t, valueAt(doc.curve, t));
  }
  const st = segmentState(doc, key);
  return { ...next, segments: { ...next.segments, [key]: { ...st, locked } } };
}

/** Give a segment a new seed, remembering the last few so the user can flip back. */
export function addVariation(doc: ProjectDoc, key: string, seed: number): ProjectDoc {
  const st = segmentState(doc, key);
  const seeds = [...st.seeds, seed].slice(-SEED_HISTORY);
  return { ...doc, segments: { ...doc.segments, [key]: { ...st, seeds, index: seeds.length - 1 } } };
}

export function stepVariation(doc: ProjectDoc, key: string, delta: number): ProjectDoc {
  const st = segmentState(doc, key);
  const index = clamp(st.index + delta, 0, st.seeds.length - 1);
  if (index === st.index) return doc;
  return { ...doc, segments: { ...doc.segments, [key]: { ...st, index } } };
}

// ---------------------------------------------------------------- duration

export function setDuration(doc: ProjectDoc, duration: number): ProjectDoc {
  const d = clamp(duration, 2, 3600);
  if (d === doc.duration) return doc;
  // Shrinking cuts the curve at the new end, keeping its value there.
  // Extending leaves it alone: the line simply stays flat after the last point.
  const curve = doc.curve.filter((p) => p.t <= d);
  if (d < doc.duration && !curve.some((p) => Math.abs(p.t - d) < MIN_GAP)) {
    curve.push({ id: uid('p'), t: d, v: valueAt(doc.curve, d) });
  }
  return {
    ...doc,
    duration: d,
    curve: sortCurve(curve),
    markers: doc.markers
      .filter((m) => m.t <= d)
      .map((m) => (m.length !== undefined ? { ...m, length: Math.min(m.length, Math.max(0.25, d - m.t)) } : m)),
    regions: doc.regions.filter((r) => r.start < d - MIN_REGION).map((r) => ({ ...r, end: Math.min(r.end, d) })),
  };
}

// ------------------------------------------------------------- suggestions

export function acceptSuggestion(doc: ProjectDoc, s: Suggestion): ProjectDoc {
  return s.kind === 'marker' ? addMarker(doc, 'transition', s.t) : addPoint(doc, s.t, s.v);
}

/**
 * Accept every suggestion at once: suggested cut markers are added, and the
 * suggested points replace the curve everywhere except inside locked segments.
 */
export function acceptAllSuggestions(doc: ProjectDoc, suggestions: Suggestion[]): ProjectDoc {
  const locked = deriveSegments(doc).filter((s) => s.locked);
  const inLocked = (t: number) => locked.some((r) => t >= r.start - 1e-6 && t <= r.end + 1e-6);
  let next = doc;
  const points = suggestions.filter((s) => s.kind === 'point');
  if (points.length) {
    const curve: CurvePoint[] = doc.curve.filter((p) => inLocked(p.t));
    for (const s of points) {
      if (s.kind === 'point' && !inLocked(s.t)) curve.push({ id: uid('p'), t: s.t, v: clamp(s.v, 0, 1) });
    }
    next = { ...next, curve: sortCurve(curve) };
  }
  for (const s of suggestions) {
    if (s.kind === 'marker' && !inLocked(s.t)) next = addMarker(next, 'transition', s.t);
  }
  return next;
}
