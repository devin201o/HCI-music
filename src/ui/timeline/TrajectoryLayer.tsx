import { useId, useMemo } from 'react';
import type { MoodTrajectory } from '../../model/trajectory';
import { trajectoryStops } from '../moodPalette';
import type { LaneProps } from './drag';
import { formatTime } from './drag';
import { INTENSITY_H } from './geometry';

export function TrajectoryLayer({ trajectory, px, width }: LaneProps & { trajectory: MoodTrajectory }) {
  const gradient = useId();
  const frames = trajectory.keyframes;
  const end = trajectory.duration_seconds;
  const stops = useMemo(() => trajectoryStops(frames), [frames]);
  // Keep tension visually separate from the editable intensity curve.
  const y = (t: number) => INTENSITY_H - 4 - t * 14;
  const tension = [
    `0,${y(frames[0].tension)}`,
    ...frames.map((f) => `${f.time_seconds * px},${y(f.tension)}`),
    `${end * px},${y(frames[frames.length - 1].tension)}`,
  ].join(' ');

  return (
    <g className="trajectory-layer" aria-label="Mood reference: background color shows valence and arousal; the dashed line near the bottom shows tension.">
      <defs>
        <linearGradient id={gradient}>
          {stops.map((stop, i) => <stop key={i} offset={stop.time / end} stopColor={stop.color} />)}
        </linearGradient>
      </defs>
      <rect className="trajectory-fill" width={end * px} height={INTENSITY_H} fill={`url(#${gradient})`} />
      <polyline className="trajectory-tension" points={tension} />
      {frames.map((f, i) => {
        // Give each keyframe a hover target out to the halfway point on either side.
        const left = i === 0 ? 0 : (f.time_seconds + frames[i - 1].time_seconds) / 2;
        const right = i === frames.length - 1 ? end : (f.time_seconds + frames[i + 1].time_seconds) / 2;
        if (left * px >= width) return null;
        const uncertain = f.uncertain_axes?.join(', ');
        return (
          <g key={f.time_seconds}>
            {uncertain && <circle className="trajectory-uncertain" cx={f.time_seconds * px} cy={4} r={1.5} />}
            <rect x={left * px} width={(right - left) * px} height={INTENSITY_H} fill="transparent">
              <title>{[
                `${formatTime(f.time_seconds)} — V ${f.valence} · A ${f.arousal} · T ${f.tension}`,
                f.description, f.musical_evidence, uncertain && `Uncertain: ${uncertain}`,
              ].filter(Boolean).join('\n')}</title>
            </rect>
          </g>
        );
      })}
    </g>
  );
}
