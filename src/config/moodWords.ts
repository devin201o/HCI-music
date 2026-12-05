/**
 * Mood words and where they sit in the mood space: [valence -1..1, arousal -1..1, tension 0..1].
 * Valence and arousal follow the usual ratings for these words (as in the NRC VAD lexicon, rescaled);
 * tension is hand-set: how unresolved or threatening the feeling is.
 * ponytail: ~110 hand-placed words; swap in the full NRC VAD lexicon (20k words, non-commercial
 * licence) if users keep typing words that are not here.
 */
import type { MoodPoint } from './moodSpace';

const W: Record<string, [number, number, number]> = {
  // bright, energetic
  happy: [0.9, 0.5, 0.1],
  joyful: [0.95, 0.6, 0.05],
  excited: [0.75, 0.9, 0.2],
  ecstatic: [0.9, 0.95, 0.15],
  euphoric: [0.9, 0.9, 0.15],
  triumphant: [0.8, 0.7, 0.1],
  victorious: [0.85, 0.75, 0.1],
  heroic: [0.7, 0.75, 0.2],
  epic: [0.6, 0.85, 0.3],
  energetic: [0.6, 0.9, 0.2],
  playful: [0.8, 0.6, 0.1],
  fun: [0.85, 0.65, 0.05],
  cheerful: [0.9, 0.55, 0.05],
  upbeat: [0.8, 0.65, 0.05],
  celebratory: [0.9, 0.8, 0.05],
  confident: [0.7, 0.45, 0.1],
  proud: [0.75, 0.5, 0.1],
  determined: [0.4, 0.6, 0.35],
  adventurous: [0.65, 0.7, 0.3],
  bold: [0.6, 0.7, 0.25],
  inspiring: [0.8, 0.55, 0.15],
  uplifting: [0.85, 0.5, 0.1],
  // bright, still
  calm: [0.6, -0.6, 0.1],
  peaceful: [0.75, -0.7, 0.05],
  serene: [0.75, -0.75, 0.05],
  relaxed: [0.7, -0.65, 0.05],
  tranquil: [0.7, -0.75, 0.05],
  content: [0.7, -0.4, 0.05],
  gentle: [0.6, -0.5, 0.05],
  tender: [0.65, -0.4, 0.1],
  warm: [0.7, -0.3, 0.05],
  cozy: [0.75, -0.5, 0.05],
  hopeful: [0.7, 0.1, 0.15],
  romantic: [0.75, -0.1, 0.15],
  loving: [0.85, 0.0, 0.05],
  grateful: [0.8, -0.2, 0.05],
  dreamy: [0.5, -0.45, 0.4],
  magical: [0.65, 0.1, 0.45],
  wonder: [0.65, 0.2, 0.4],
  curious: [0.4, 0.25, 0.4],
  innocent: [0.6, -0.3, 0.05],
  // in between, wistful
  nostalgic: [0.1, -0.35, 0.2],
  bittersweet: [0.0, -0.3, 0.25],
  wistful: [-0.1, -0.4, 0.2],
  reflective: [0.1, -0.5, 0.15],
  pensive: [-0.05, -0.45, 0.25],
  thoughtful: [0.2, -0.4, 0.15],
  longing: [-0.15, -0.2, 0.3],
  yearning: [-0.1, -0.1, 0.35],
  neutral: [0.0, 0.0, 0.2],
  mysterious: [0.0, -0.1, 0.55],
  quirky: [0.4, 0.35, 0.45],
  sneaky: [0.0, 0.2, 0.55],
  // dark, still
  sad: [-0.6, -0.5, 0.2],
  melancholy: [-0.5, -0.5, 0.2],
  melancholic: [-0.5, -0.5, 0.2],
  sorrowful: [-0.75, -0.45, 0.2],
  grief: [-0.85, -0.35, 0.3],
  grieving: [-0.85, -0.35, 0.3],
  mournful: [-0.75, -0.55, 0.2],
  lonely: [-0.65, -0.45, 0.25],
  heartbroken: [-0.85, -0.2, 0.3],
  depressed: [-0.8, -0.65, 0.25],
  gloomy: [-0.6, -0.45, 0.3],
  tired: [-0.3, -0.85, 0.1],
  bored: [-0.35, -0.75, 0.1],
  empty: [-0.55, -0.7, 0.2],
  regretful: [-0.6, -0.3, 0.3],
  tragic: [-0.85, 0.0, 0.4],
  somber: [-0.5, -0.6, 0.25],
  dark: [-0.5, -0.2, 0.5],
  // dark, unsettled
  uneasy: [-0.3, -0.2, 0.8],
  eerie: [-0.4, -0.3, 0.85],
  creepy: [-0.55, -0.1, 0.85],
  spooky: [-0.35, 0.05, 0.8],
  ominous: [-0.55, -0.1, 0.85],
  suspicious: [-0.35, 0.0, 0.7],
  anxious: [-0.55, 0.55, 0.8],
  nervous: [-0.45, 0.5, 0.75],
  worried: [-0.5, 0.25, 0.7],
  haunted: [-0.6, -0.15, 0.85],
  unsettling: [-0.45, -0.05, 0.85],
  suspense: [-0.25, 0.3, 0.85],
  suspenseful: [-0.25, 0.3, 0.85],
  lost: [-0.5, -0.3, 0.6],
  confused: [-0.3, 0.1, 0.65],
  // dark, energetic
  tense: [-0.5, 0.7, 0.8],
  scared: [-0.7, 0.75, 0.85],
  afraid: [-0.7, 0.7, 0.85],
  fearful: [-0.7, 0.7, 0.85],
  terrified: [-0.85, 0.9, 0.95],
  panic: [-0.8, 0.95, 0.95],
  angry: [-0.75, 0.85, 0.75],
  furious: [-0.85, 0.95, 0.8],
  aggressive: [-0.5, 0.9, 0.7],
  frantic: [-0.45, 0.95, 0.8],
  chaotic: [-0.4, 0.9, 0.85],
  urgent: [-0.2, 0.85, 0.7],
  intense: [-0.1, 0.85, 0.65],
  dramatic: [-0.1, 0.7, 0.6],
  dangerous: [-0.6, 0.65, 0.85],
  chase: [-0.3, 0.9, 0.75],
  action: [0.2, 0.9, 0.55],
  battle: [-0.3, 0.9, 0.7],
  menacing: [-0.65, 0.45, 0.85],
  villainous: [-0.6, 0.5, 0.8],
};

/** Where a typed word sits, or null if it is not in the list. Tries a few common word endings. */
export function lookupMoodWord(word: string): MoodPoint | null {
  const w = word.trim().toLowerCase();
  for (const k of [w, w.replace(/ly$/, ''), w.replace(/ness$/, ''), w.replace(/ed$/, ''), w.replace(/s$/, '')]) {
    const hit = W[k];
    if (hit) return { v: hit[0], a: hit[1], t: hit[2] };
  }
  return null;
}
