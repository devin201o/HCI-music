import { hash32, hashString } from '../engine/rng';
import { valueAt } from './curve';
import type { Mood, ProjectDoc, Segment, SegmentState } from './types';

const EPS = 1e-6;
export const START_KEY = 'start';

export function defaultSeed(projectSeed: number, key: string): number {
  return hash32(projectSeed, hashString(key));
}

export function segmentState(doc: ProjectDoc, key: string): SegmentState {
  return doc.segments[key] ?? { seeds: [defaultSeed(doc.projectSeed, key)], index: 0, locked: false };
}

export function moodAt(doc: ProjectDoc, t: number): Mood {
  for (const r of doc.regions) if (t >= r.start - EPS && t < r.end - EPS) return r.mood;
  return doc.defaultMood;
}

const cache = new WeakMap<ProjectDoc, Segment[]>();

/**
 * Split the timeline at transition markers and mood-region edges. Each
 * segment is identified by the boundary that starts it, so adding or moving
 * a boundary elsewhere never changes another segment's identity or seed.
 */
export function deriveSegments(doc: ProjectDoc): Segment[] {
  const hit = cache.get(doc);
  if (hit) return hit;

  // priority decides which key wins when boundaries coincide
  const bounds: { t: number; key: string; pri: number }[] = [];
  for (const m of doc.markers) {
    if (m.type === 'transition') bounds.push({ t: m.t, key: m.id, pri: 0 });
  }
  for (const r of doc.regions) {
    bounds.push({ t: r.start, key: `${r.id}:start`, pri: 1 });
    bounds.push({ t: r.end, key: `${r.id}:end`, pri: 2 });
  }
  bounds.sort((a, b) => a.t - b.t || a.pri - b.pri || (a.key < b.key ? -1 : 1));

  const starts: { t: number; key: string }[] = [{ t: 0, key: START_KEY }];
  for (const b of bounds) {
    if (b.t <= EPS || b.t >= doc.duration - EPS) continue;
    if (b.t - starts[starts.length - 1].t <= EPS) continue; // coincident: first (highest priority) wins
    starts.push({ t: b.t, key: b.key });
  }

  const segments: Segment[] = starts.map((s, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].t : doc.duration;
    const st = segmentState(doc, s.key);
    return {
      key: s.key,
      start: s.t,
      end,
      mood: moodAt(doc, (s.t + end) / 2),
      seed: st.seeds[st.index] ?? st.seeds[0],
      locked: st.locked,
      seedIndex: st.index,
      seedCount: st.seeds.length,
    };
  });
  cache.set(doc, segments);
  return segments;
}

export function segmentAt(doc: ProjectDoc, t: number): Segment {
  const segs = deriveSegments(doc);
  for (let i = segs.length - 1; i >= 0; i--) if (t >= segs[i].start - EPS) return segs[i];
  return segs[0];
}

export function lockedRanges(doc: ProjectDoc): { start: number; end: number }[] {
  return deriveSegments(doc).filter((s) => s.locked);
}

/** True if t lies inside (or on the edge of) a locked segment. */
export function isLockedAt(doc: ProjectDoc, t: number): boolean {
  return lockedRanges(doc).some((r) => t >= r.start - EPS && t <= r.end + EPS);
}

/**
 * The lock guard. An edit is rejected if any segment that was locked before
 * it would come out different: other boundaries, mood, seed, curve shape or
 * markers inside it. Every edit path goes through this one check.
 */
export function violatesLocks(before: ProjectDoc, after: ProjectDoc): boolean {
  const locked = deriveSegments(before).filter((s) => s.locked);
  if (locked.length === 0) return false;
  const afterSegs = deriveSegments(after);
  for (const seg of locked) {
    const now = afterSegs.find((s) => s.key === seg.key);
    if (!now) return true;
    if (Math.abs(now.start - seg.start) > EPS || Math.abs(now.end - seg.end) > EPS) return true;
    if (now.mood !== seg.mood || now.seed !== seg.seed) return true;

    const inside = (t: number) => t >= seg.start - EPS && t <= seg.end + EPS;
    const pa = before.curve.filter((p) => inside(p.t));
    const pb = after.curve.filter((p) => inside(p.t));
    if (pa.length !== pb.length) return true;
    for (let i = 0; i < pa.length; i++) {
      if (Math.abs(pa[i].t - pb[i].t) > EPS || Math.abs(pa[i].v - pb[i].v) > EPS) return true;
    }
    for (const t of [seg.start, seg.end]) {
      if (Math.abs(valueAt(before.curve, t) - valueAt(after.curve, t)) > EPS) return true;
    }

    // markers whose effect reaches into the segment
    const touches = (m: { t: number; length?: number; type: string }) => {
      const end = m.type === 'silence' ? m.t + (m.length ?? 0) : m.t;
      return end > seg.start + EPS && m.t < seg.end - EPS;
    };
    const sig = (d: ProjectDoc) =>
      d.markers
        .filter(touches)
        .map((m) => `${m.id}|${m.type}|${m.t.toFixed(6)}|${(m.length ?? 0).toFixed(6)}`)
        .sort()
        .join(';');
    if (sig(before) !== sig(after)) return true;
  }
  return false;
}
