import { describe, expect, it } from 'vitest';
import { parseProject, serializeProject } from '../model/project';
import { blankDoc, defaultSettings, MOOD_NAMES } from '../model/types';
import { MOODS } from './mappings';
import { MOOD_POINTS, customMoodId, isMood, moodAt, moodConfig, parseCustom } from './moodSpace';
import { lookupMoodWord } from './moodWords';

describe('mood space', () => {
  it.each(MOOD_NAMES)('at the %s anchor, picks that mood’s own ingredients', (m) => {
    const got = moodAt(MOOD_POINTS[m]);
    const want = MOODS[m];
    expect(got.scale).toEqual(want.scale);
    expect(got.progression).toEqual(want.progression);
    expect(got.melody.phrase).toEqual(want.melody.phrase);
    expect(got.bass).toEqual(want.bass);
    expect(got.rhythm).toEqual(want.rhythm);
    expect(got.details).toEqual(want.details);
    expect(got.timbre).toBe(want.timbre);
    expect(got.color).toBe(want.color);
  });

  it('round-trips a custom mood id and rejects malformed ones', () => {
    const id = customMoodId('Night@drive', { v: 0.123, a: -2, t: 0.5 });
    expect(id).toBe('Night drive@0.12,-1,0.5');
    expect(parseCustom(id)).toEqual({ name: 'Night drive', point: { v: 0.12, a: -1, t: 0.5 } });
    expect(moodConfig(id).label).toBe('Night drive');
    for (const bad of ['', 'x@1,2', 'x@0,0,2', '@0,0,0', 'happy', 42]) expect(isMood(bad), String(bad)).toBe(false);
    expect(isMood('calm')).toBe(true);
  });

  it('places mood words, with common endings', () => {
    expect(lookupMoodWord(' Nostalgic ')).toEqual({ v: 0.1, a: -0.35, t: 0.2 });
    expect(lookupMoodWord('sadness')).toEqual(lookupMoodWord('sad'));
    expect(lookupMoodWord('flibbertigibbet')).toBeNull();
  });

  it('neighbouring words get different music', () => {
    const hint = (w: string) => moodAt(lookupMoodWord(w)!).hint;
    expect(hint('nostalgic')).not.toBe(hint('calm'));
    expect(hint('eerie')).not.toBe(hint('angry'));
    expect(hint('dreamy')).not.toBe(hint('happy'));
  });

  it('keeps custom moods when a project is saved and opened', () => {
    const id = customMoodId('nostalgic', lookupMoodWord('nostalgic')!);
    const doc = { ...blankDoc(), defaultMood: id, regions: [{ id: 'r1', mood: id, start: 0, end: 5 }] };
    const back = parseProject(serializeProject(doc, defaultSettings(), null)).doc;
    expect(back.defaultMood).toBe(id);
    expect(back.regions.map((r) => r.mood)).toEqual([id]);
  });
});
