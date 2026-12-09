import { describe, expect, it } from 'vitest';
import cartoon from '../../scripts/revise/fixtures/phraseslices_score.txt?raw';
import { wheelColor, trajectoryStops } from '../ui/moodPalette';
import { parseProject, serializeProject } from './project';
import { parsePhraseSliceTrajectory, parseTrajectory, type MoodFrame } from './trajectory';
import { blankDoc, defaultSettings } from './types';

const frame = (time_seconds: number, valence = 0) => ({ time_seconds, valence, arousal: 0, tension: 0.5 });
const input = (...keyframes: MoodFrame[]) => ({ duration_seconds: 407, keyframes });

describe('mood trajectory', () => {
  it('loads the cartoon example with the abrupt 308–309s transition intact', () => {
    const t = parsePhraseSliceTrajectory(cartoon);
    expect(t.duration_seconds).toBe(407);
    expect(t.keyframes).toHaveLength(159);
    expect(t.keyframes[0]).toMatchObject({ description: 'Bright, theatrical opening anticipation.', musical_evidence: expect.any(String) });
    const change = t.keyframes.findIndex((f) => f.time_seconds === 308);
    expect(change).toBeGreaterThan(0);
    expect(t.keyframes.slice(change, change + 2).map((f) => [f.time_seconds, f.valence, f.tension]))
      .toEqual([[308, -0.5, 0.8], [309, 0.7, 0.15]]);
  });

  it('rejects duplicate, unordered, or out-of-bounds timestamps and values', () => {
    for (const bad of [input(frame(1), frame(1)), input(frame(2), frame(1)), input(frame(408)), input(frame(1, 2)), input()]) {
      expect(() => parseTrajectory(bad)).toThrow();
    }
  });

  it('round trips through the project file independently of the score', () => {
    const before = blankDoc(407);
    const data = parseTrajectory(input({ ...frame(10), description: 'Pause', uncertain_axes: ['tension'] }));
    const { doc } = parseProject(serializeProject({ ...before, moodTrajectory: data }, defaultSettings(), null));
    expect(doc.moodTrajectory).toEqual(data);
    expect(doc.curve).toEqual(before.curve);
    expect(doc.regions).toEqual(before.regions);
  });

  it('interpolates through the wheel center at the corresponding time', () => {
    const points = trajectoryStops([frame(100, -1), frame(102, 1)]);
    expect(points[0]).toEqual({ time: 100, color: wheelColor(-1, 0) });
    expect(points.find((p) => p.time === 101)?.color).toBe('#eeebea');
    expect(points.at(-1)).toEqual({ time: 102, color: wheelColor(1, 0) });
  });
});
