import { toWheel } from './moodWheelGeometry';
import type { MoodFrame } from '../model/trajectory';

// Angles are clockwise from twelve o'clock, matching CSS conic-gradient.
const rim: [number, string][] = [[0, '#ff9450'], [48, '#f4c04c'], [95, '#a2d466'], [140, '#4fc3bc'],
  [212, '#629dda'], [258, '#9a7ac8'], [322, '#dc6568'], [360, '#ff9450']];
const center = '#eeebea';
export const wheelBackground = `radial-gradient(circle closest-side, ${center}, transparent 100%),
  conic-gradient(in srgb, ${rim.map(([deg, hex]) => `${hex} ${deg}deg`).join(', ')})`;

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const stops = rim.map(([degree, hex]) => ({ degree, rgb: rgb(hex) }));
const neutral = rgb(center);
export function wheelColor(v: number, a: number) {
  const { x, y } = toWheel(v, a);
  const radius = Math.hypot(x, y);
  const angle = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
  const i = stops.findIndex((s, i) => i > 0 && angle <= s.degree);
  const left = stops[i - 1], right = stops[i];
  const f = (angle - left.degree) / (right.degree - left.degree);
  return '#' + neutral.map((n, j) => {
    const edge = left.rgb[j] + (right.rgb[j] - left.rgb[j]) * f;
    return Math.round(n + (edge - n) * radius).toString(16).padStart(2, '0');
  }).join('');
}

/** Sample in mood coordinates rather than mixing only the endpoint colors:
 * even a single interval between opposite moods should pass through neutral. */
export function trajectoryStops(frames: MoodFrame[]) {
  const out = [{ time: frames[0].time_seconds, color: wheelColor(frames[0].valence, frames[0].arousal) }];
  for (let i = 1; i < frames.length; i++) {
    const p = frames[i - 1], q = frames[i];
    const dv = q.valence - p.valence, da = q.arousal - p.arousal;
    const count = Math.max(1, Math.ceil(Math.max(Math.abs(dv), Math.abs(da)) * 12));
    for (let j = 1; j <= count; j++) {
      const f = j / count;
      out.push({ time: p.time_seconds + (q.time_seconds - p.time_seconds) * f,
        color: wheelColor(p.valence + dv * f, p.arousal + da * f) });
    }
  }
  return out;
}
