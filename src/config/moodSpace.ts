/**
 * The mood space: every mood is a point (valence, arousal, tension), and the music is built from where
 * the point sits. The five built-in moods are anchor points with hand-tuned recipes; any other point
 * (a custom mood) gets a recipe picked from the ingredient tables by region rules, so it makes musical
 * sense without anyone writing it by hand.
 *
 * A custom mood's id carries its point, `name@valence,arousal,tension`, so the engine stays a pure
 * function of (bar, seed, intensity, mood id) and saved projects need no extra mood list.
 */
import { MOOD_NAMES } from '../model/types';
import type { BuiltinMood, Mood } from '../model/types';
import { ARPS, BASS, GROOVES, HARMONIES, MOODS, PHRASES, X } from './mappings';
import type { MoodConfig, TimbreName } from './mappings';

/** v: -1 sad/dark .. 1 happy/bright. a: -1 still .. 1 energetic. t: 0 settled .. 1 unsettled. */
export interface MoodPoint {
  v: number;
  a: number;
  t: number;
}

export const MOOD_POINTS: Record<BuiltinMood, MoodPoint> = {
  calm: { v: 0.6, a: -0.6, t: 0.1 },
  uneasy: { v: -0.3, a: -0.2, t: 0.8 },
  tense: { v: -0.5, a: 0.7, t: 0.8 },
  triumphant: { v: 0.8, a: 0.7, t: 0.1 },
  sad: { v: -0.6, a: -0.5, t: 0.2 },
};

const dist2 = (p: MoodPoint, q: MoodPoint) => (p.v - q.v) ** 2 + (p.a - q.a) ** 2 + (p.t - q.t) ** 2;
const r2 = (x: number) => Math.round(x * 100) / 100;

function nearestBuiltin(p: MoodPoint): BuiltinMood {
  return MOOD_NAMES.reduce((best, m) => (dist2(p, MOOD_POINTS[m]) < dist2(p, MOOD_POINTS[best]) ? m : best));
}

export function estimateMoodName(point: MoodPoint): string {
  return MOODS[nearestBuiltin(point)].label;
}

/** Colour blended from the anchors' colours, weighted by closeness (exact at an anchor). */
function colorAt(p: MoodPoint): string {
  let w = 0;
  const rgb = [0, 0, 0];
  for (const m of MOOD_NAMES) {
    const k = 1 / (dist2(p, MOOD_POINTS[m]) + 1e-3) ** 1.5;
    const hex = MOODS[m].color;
    for (let i = 0; i < 3; i++) rgb[i] += k * parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16);
    w += k;
  }
  return `#${rgb.map((c) => Math.round(c / w).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Recipe for any point. Each ingredient follows the axes that drive it in film scoring: harmony
 * follows valence and tension, groove/bass/arpeggio follow arousal, the melody shape follows all three.
 * At the anchor points these rules pick the anchors' own ingredients.
 */
export function moodAt(p: MoodPoint, label = 'Custom'): MoodConfig {
  const tense = p.t >= 0.6;
  const busy = p.a >= 0.3;
  const still = p.a <= -0.3;
  const dark = p.v <= -0.3;
  const bright = p.v >= 0.3;
  const driving = p.a >= 0.2; // only splits the tense region

  const harmony = HARMONIES[
    tense
      ? driving
        ? 'eHarmonicMinor'
        : 'dPhrygian'
      : bright
        ? p.t >= 0.35
          ? 'cLydian'
          : driving
            ? 'dMajor'
            : 'cMajorPentatonic'
        : dark
          ? 'aNaturalMinor'
          : 'dDorian'
  ];
  const phrase = tense ? (driving ? 'ostinato' : 'creep') : busy ? 'heroic' : dark ? 'lament' : 'lyrical';
  const bass = tense ? (driving ? 'drive' : 'pedal') : busy ? 'marchWalk' : still && dark ? 'slowWalk' : 'gentleWalk';
  const groove = busy ? (tense ? 'fourOnTheFloor' : 'march') : tense ? 'offbeat' : still && dark ? 'sparse' : 'brushed';
  const details = tense
    ? driving
      ? ARPS.pulse
      : ARPS.chime
    : busy
      ? { ...ARPS.flowing, low: 81, gain: 0.5 }
      : still && dark
        ? ARPS.slowBroken
        : ARPS.flowing;
  // pads restruck more often the more energetic the mood, held when it is still and dark or eerie
  const held = (tense && !driving) || (still && dark);
  const restrike = held ? X : r2(0.7 - 0.3 * Math.min(1, Math.max(0, (p.a + 0.6) / 1.3)));
  const timbre: TimbreName = MOODS[nearestBuiltin(p)].timbre;

  return {
    label,
    color: colorAt(p),
    hint: `${harmony.scaleName}, ${phrase} melody, ${bass} bass, ${timbre} sound`,
    ...harmony,
    rhythm: GROOVES[groove],
    pads: { low: harmony.tonic - 12, restrike },
    bass: BASS[bass],
    melody: { octave: 1, phrase: PHRASES[phrase] },
    details,
    timbre,
  };
}

// ------------------------------------------------------------------ mood ids

const ID = /^([^@]+)@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function isBuiltin(mood: unknown): mood is BuiltinMood {
  return (MOOD_NAMES as readonly unknown[]).includes(mood);
}

export function customMoodId(name: string, p: MoodPoint): Mood {
  const clean = name.replace(/[@,]/g, ' ').trim().slice(0, 24) || 'custom';
  return `${clean}@${r2(clamp(p.v, -1, 1))},${r2(clamp(p.a, -1, 1))},${r2(clamp(p.t, 0, 1))}`;
}

/** Name and point of a custom mood id, or null if it is not one. */
export function parseCustom(mood: string): { name: string; point: MoodPoint } | null {
  const m = ID.exec(mood);
  if (!m) return null;
  const point = { v: Number(m[2]), a: Number(m[3]), t: Number(m[4]) };
  if (Math.abs(point.v) > 1 || Math.abs(point.a) > 1 || point.t > 1) return null;
  return { name: m[1], point };
}

export function isMood(x: unknown): x is Mood {
  return isBuiltin(x) || (typeof x === 'string' && parseCustom(x) !== null);
}

export function moodPoint(mood: Mood): MoodPoint {
  return isBuiltin(mood) ? MOOD_POINTS[mood] : (parseCustom(mood)?.point ?? MOOD_POINTS.calm);
}

const cache = new Map<string, MoodConfig>();

/** The recipe for any mood id. Unknown ids fall back to calm. */
export function moodConfig(mood: Mood): MoodConfig {
  if (isBuiltin(mood)) return MOODS[mood];
  let cfg = cache.get(mood);
  if (!cfg) {
    const c = parseCustom(mood);
    if (!c) return MOODS.calm;
    cfg = moodAt(c.point, c.name.charAt(0).toUpperCase() + c.name.slice(1));
    cache.set(mood, cfg);
  }
  return cfg;
}
