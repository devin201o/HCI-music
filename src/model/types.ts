import type { MoodTrajectory } from './trajectory';

export const MOOD_NAMES = ['calm', 'uneasy', 'tense', 'triumphant', 'sad'] as const;
export type BuiltinMood = (typeof MOOD_NAMES)[number];
/** A built-in mood name, or a custom mood id `name@valence,arousal,tension` (see config/moodSpace.ts). */
export type Mood = string;

export const LAYER_NAMES = ['rhythm', 'pads', 'bass', 'melody', 'details'] as const;
export type LayerName = (typeof LAYER_NAMES)[number];

export const MARKER_TYPES = ['accent', 'transition', 'silence'] as const;
export type MarkerType = (typeof MARKER_TYPES)[number];

/** A point on the intensity curve. t in seconds, v in 0..1. */
export interface CurvePoint {
  id: string;
  t: number;
  v: number;
}

export interface Marker {
  id: string;
  type: MarkerType;
  t: number;
  /** Seconds. Only used by silence markers. */
  length?: number;
}

export interface MoodRegion {
  id: string;
  mood: Mood;
  start: number;
  end: number;
}

/** Per-segment seed history and lock flag, keyed by the segment's start boundary. */
export interface SegmentState {
  seeds: number[];
  index: number;
  locked: boolean;
}

/** Everything that undo/redo covers. Treated as immutable. */
export interface ProjectDoc {
  duration: number;
  projectSeed: number;
  defaultMood: Mood;
  curve: CurvePoint[];
  markers: Marker[];
  regions: MoodRegion[];
  /** Optional visual reference; never consumed by the music engine. */
  moodTrajectory?: MoodTrajectory;
  segments: Record<string, SegmentState>;
}

/** Saved with the project but not part of undo history. */
export interface Settings {
  tempo: number;
  volume: number;
  mutes: Record<LayerName, boolean>;
}

/** A derived stretch of the timeline between two boundaries. */
export interface Segment {
  key: string;
  start: number;
  end: number;
  mood: Mood;
  seed: number;
  locked: boolean;
  seedIndex: number;
  seedCount: number;
}

export type Suggestion =
  | { id: string; kind: 'marker'; t: number; reason: string }
  | { id: string; kind: 'point'; t: number; v: number; reason: string };

let idCounter = 0;
export function uid(prefix = 'x'): string {
  idCounter += 1;
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function defaultSettings(): Settings {
  return {
    tempo: 110,
    volume: 0.8,
    mutes: { rhythm: false, pads: false, bass: false, melody: false, details: false },
  };
}

export function blankDoc(duration = 30, projectSeed = 12345): ProjectDoc {
  return {
    duration,
    projectSeed,
    defaultMood: 'calm',
    curve: [
      { id: uid('p'), t: 0, v: 0.5 },
      { id: uid('p'), t: duration, v: 0.5 },
    ],
    markers: [],
    regions: [],
    segments: {},
  };
}
