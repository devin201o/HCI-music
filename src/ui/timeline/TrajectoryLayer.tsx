import { useId, useMemo } from 'react';
import type { MoodPoint } from '../../config/moodSpace';
import { TICKS_PER_SECOND, type RevisionMoodSpan, type Paint } from '../../model/revise';
import type { MoodTrajectory } from '../../model/trajectory';
import { trajectoryStops } from '../moodPalette';
import type { LaneProps } from './drag';
import { formatTime } from './drag';
import { INTENSITY_H } from './geometry';

export interface TrajectoryView {
  applied: readonly RevisionMoodSpan[];
  preview?: Paint;
  showReference: boolean;
  pickMood?: (point: MoodPoint, timeSeconds: number) => void;
}

function visibleSpans(view?: TrajectoryView) {
  return view && !view.showReference ? view.applied : [];
}

export function moodAtTime(trajectory: MoodTrajectory, time: number, view?: TrajectoryView): MoodPoint | undefined {
  if (!(time >= 0 && time <= trajectory.duration_seconds)) return;
  const spans = visibleSpans(view);
  let frames = trajectory.keyframes;
  // The last drawn span wins; each span ends just before its right edge.
  for (let i = spans.length - 1; i >= 0; --i) {
    const span = spans[i];
    if (time >= span.startTick / TICKS_PER_SECOND && time < span.endTick / TICKS_PER_SECOND) {
      frames = span.keyframes;
      break;
    }
  }
  const index = frames.findIndex((frame) => frame.time_seconds >= time);
  const right = index === -1 ? frames.at(-1)! : frames[index];
  const left = index > 0 ? frames[index - 1] : right;
  const f = left === right ? 0 : (time - left.time_seconds) / (right.time_seconds - left.time_seconds);
  const mix = (a: number, b: number) => a + (b - a) * f;
  return { v: mix(left.valence, right.valence), a: mix(left.arousal, right.arousal), t: mix(left.tension, right.tension) };
}

export function TrajectoryLayer({ trajectory, px, width, view }: LaneProps & { trajectory: MoodTrajectory; view?: TrajectoryView }) {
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

  const applied = visibleSpans(view);
  const preview = view && !view.showReference ? view.preview : undefined;
  const xAt = (tick: number) => tick / TICKS_PER_SECOND * px;

  return (
    <g className="trajectory-layer" aria-label={applied.length
      ? `Mood trajectory with ${applied.at(-1)?.source} edits. Color shows valence and arousal; the dashed line shows tension.`
      : 'Mood reference: color shows valence and arousal; the dashed line shows tension.'}>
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
      {/* Opaque spans preserve the parent outside the edit, including discontinuities at the edges. */}
      {applied.map(({ source, startTick, endTick, keyframes, limitations }, i) => {
        const start = startTick / TICKS_PER_SECOND, end = endTick / TICKS_PER_SECOND;
        const left = start * px, right = end * px;
        const id = `${gradient}-assessment-${i}`;
        const colors = trajectoryStops(keyframes);
        const assessedTension = keyframes.map((frame) => `${frame.time_seconds * px},${y(frame.tension)}`);
        assessedTension.push(`${right},${y(keyframes.at(-1)!.tension)}`);
        return (
          <g key={i} className="trajectory-applied">
            <defs>
              <linearGradient id={id}>
                {colors.map((stop, j) => <stop key={j} offset={(stop.time - start) / (end - start)} stopColor={stop.color} />)}
                <stop offset={1} stopColor={colors.at(-1)!.color} />
              </linearGradient>
            </defs>
            <rect x={left} width={right - left} height={INTENSITY_H} fill={`url(#${id})`} />
            <polyline className="trajectory-tension" points={assessedTension.join(' ')} />
            {keyframes.map((frame, j) => {
              const before = j === 0 ? start : (keyframes[j - 1].time_seconds + frame.time_seconds) / 2;
              const after = j === keyframes.length - 1 ? end : (frame.time_seconds + keyframes[j + 1].time_seconds) / 2;
              const uncertain = frame.uncertain_axes?.join(', ');
              return (
                <g key={frame.time_seconds}>
                  {uncertain && <circle className="trajectory-uncertain" cx={frame.time_seconds * px} cy={4} r={1.5} />}
                  <rect x={before * px} width={(after - before) * px} height={INTENSITY_H} fill="transparent">
                    <title>{[
                      `${source === 'predicted' ? 'Predicted' : 'Assessed'} mood · ${formatTime(frame.time_seconds)} — V ${frame.valence} · A ${frame.arousal} · T ${frame.tension}`,
                      frame.description, frame.musical_evidence, uncertain && `Uncertain: ${uncertain}`, ...(limitations ?? []),
                    ].filter(Boolean).join('\n')}</title>
                  </rect>
                </g>
              );
            })}
          </g>
        );
      })}
      {preview && <rect className="trajectory-preview" pointerEvents="none"
        x={xAt(preview.startTick)} y={1}
        width={xAt(preview.endTick - preview.startTick)} height={INTENSITY_H - 2} />}
    </g>
  );
}
