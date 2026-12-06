import { TEMPO } from '../config/mappings';
import { sortCurve } from './curve';
import { parseTrajectory } from './trajectory';
import { isMood } from '../config/moodSpace';
import type { LayerName, Marker, Mood, MoodRegion, ProjectDoc, SegmentState, Settings } from './types';
import { LAYER_NAMES, MARKER_TYPES, clamp, defaultSettings, uid } from './types';

export const FILE_KIND = 'arc-score-project';
export const FILE_VERSION = 1;

export interface ProjectFile {
  kind: typeof FILE_KIND;
  version: number;
  /** Name of the video the project was made with. The file itself is not saved. */
  videoName: string | null;
  settings: Settings;
  doc: ProjectDoc;
}

export function serializeProject(doc: ProjectDoc, settings: Settings, videoName: string | null): string {
  const file: ProjectFile = { kind: FILE_KIND, version: FILE_VERSION, videoName, settings, doc };
  return JSON.stringify(file, null, 2);
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Parse and sanitise a saved project. Throws an Error with a readable message if it is not one. */
export function parseProject(text: string): ProjectFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (!isObj(raw) || raw.kind !== FILE_KIND) throw new Error('This is not an Arc Score project file.');
  if (!isNum(raw.version) || raw.version > FILE_VERSION) {
    throw new Error('This project was saved by a newer version of the tool.');
  }
  const d = raw.doc;
  if (!isObj(d) || !isNum(d.duration) || d.duration <= 0) throw new Error('The project has no valid timeline.');
  const duration = d.duration;

  const curve = (Array.isArray(d.curve) ? d.curve : [])
    .filter((p): p is Record<string, unknown> => isObj(p) && isNum(p.t) && isNum(p.v))
    .map((p) => ({
      id: typeof p.id === 'string' ? p.id : uid('p'),
      t: clamp(p.t as number, 0, duration),
      v: clamp(p.v as number, 0, 1),
    }));

  const markers: Marker[] = (Array.isArray(d.markers) ? d.markers : [])
    .filter(
      (m): m is Record<string, unknown> =>
        isObj(m) && isNum(m.t) && (MARKER_TYPES as readonly unknown[]).includes(m.type),
    )
    .map((m) => {
      const out: Marker = {
        id: typeof m.id === 'string' ? m.id : uid('m'),
        type: m.type as Marker['type'],
        t: clamp(m.t as number, 0, duration),
      };
      if (out.type === 'silence') out.length = isNum(m.length) ? Math.max(0.25, m.length) : 2;
      return out;
    })
    .sort((a, b) => a.t - b.t);

  const regions: MoodRegion[] = (Array.isArray(d.regions) ? d.regions : [])
    .filter(
      (r): r is Record<string, unknown> =>
        isObj(r) && isNum(r.start) && isNum(r.end) && r.end > r.start && isMood(r.mood),
    )
    .map((r) => ({
      id: typeof r.id === 'string' ? r.id : uid('r'),
      mood: r.mood as Mood,
      start: clamp(r.start as number, 0, duration),
      end: clamp(r.end as number, 0, duration),
    }))
    .sort((a, b) => a.start - b.start);

  const segments: Record<string, SegmentState> = {};
  if (isObj(d.segments)) {
    for (const [key, s] of Object.entries(d.segments)) {
      if (!isObj(s) || !Array.isArray(s.seeds)) continue;
      const seeds = s.seeds.filter(isNum);
      if (!seeds.length) continue;
      segments[key] = {
        seeds,
        index: isNum(s.index) ? clamp(Math.round(s.index), 0, seeds.length - 1) : seeds.length - 1,
        locked: s.locked === true,
      };
    }
  }

  const base = defaultSettings();
  const s = isObj(raw.settings) ? raw.settings : {};
  const mutes = { ...base.mutes };
  if (isObj(s.mutes)) for (const l of LAYER_NAMES) mutes[l as LayerName] = s.mutes[l] === true;
  const settings: Settings = {
    tempo: isNum(s.tempo) ? clamp(Math.round(s.tempo), TEMPO.min, TEMPO.max) : base.tempo,
    volume: isNum(s.volume) ? clamp(s.volume, 0, 1) : base.volume,
    mutes,
  };

  return {
    kind: FILE_KIND,
    version: FILE_VERSION,
    videoName: typeof raw.videoName === 'string' ? raw.videoName : null,
    settings,
    doc: {
      duration,
      projectSeed: isNum(d.projectSeed) ? d.projectSeed : 12345,
      defaultMood: isMood(d.defaultMood) ? d.defaultMood : 'calm',
      curve: sortCurve(curve),
      markers,
      regions,
      ...(d.moodTrajectory === undefined ? {} : { moodTrajectory: parseTrajectory(d.moodTrajectory) }),
      segments,
    },
  };
}
