import { useEffect, useRef, useState } from 'react';
import { player, usePlayhead } from '../audio/instance';
import type { MoodPoint } from '../config/moodSpace';
import { paintTime, TICKS_PER_SECOND } from '../model/revise';
import { useStore } from '../state/store';
import { MoodWheel, type WheelTrailSegment } from './MoodWheel';
import { MoodGrip, snapshotMood, type RevisePalette } from './ReviseMoodPalette';

type SampleMood = (time: number) => MoodPoint | undefined;

function useLiveTrail(sample: SampleMood) {
  const [trail, setTrail] = useState<WheelTrailSegment[]>([]);
  const id = useRef(0);
  useEffect(() => {
    const clear = () => setTrail(previous => previous.length ? [] : previous);
    clear();
    let last: { time: number; point: MoodPoint } | undefined;
    return usePlayhead.subscribe(({ time, playing }, prev) => {
      const dt = time - prev.time;
      if (dt < 0 || dt > 0.2 || (!playing && !prev.playing && dt !== 0)) {
        last = undefined;
        clear(); // A seek should not draw a line across the wheel.
      }
      if (!playing) { last = undefined; return; } // Let the existing trail fade naturally.
      if (last && time - last.time < 0.08) return;
      const point = sample(time);
      if (!point) { last = undefined; return; }
      if (last) {
        const distance = Math.hypot(point.v - last.point.v, point.a - last.point.a);
        if (distance > 0.5) clear(); // Abrupt jumps between cues are not motion paths.
        else if (distance > 0.001) {
          const segment = { id: id.current++, from: last.point, to: point };
          setTrail(previous => [...previous.slice(-150), segment]); // Keep a full 12 seconds of samples.
        }
      }
      last = { time, point };
    });
  }, [sample]);
  return trail;
}

function LiveMoodWheel({ sample, palette }: { sample: SampleMood; palette: RevisePalette }) {
  const time = usePlayhead(s => s.time);
  const point = sample(time);
  const trail = useLiveTrail(sample);
  const caption = point ? `Live mood: valence ${point.v.toFixed(2)}, arousal ${point.a.toFixed(2)}, tension ${point.t.toFixed(2)}` : 'No live mood at this time';
  return <div className="frame-live-mood" role="group" aria-label={caption} title={caption}>
    <div className="frame-live-mood-heading">
      <span>Live mood</span>
      {point && <MoodGrip mood={snapshotMood(point)} palette={palette} origin="live" capture={() => {
        const current = sample(player.now());
        return current && snapshotMood(current);
      }} />}
    </div>
    {point && <MoodWheel point={point} trail={trail} />}
  </div>;
}

export function ReferenceTeleprompt({ sampleMood, palette, placeholder }: {
  sampleMood: SampleMood;
  palette: RevisePalette;
  /** Shown instead of the cue, e.g. while no video is loaded. */
  placeholder?: string;
}) {
  const trajectory = useStore(s => s.history.present.moodTrajectory);
  const cue = usePlayhead(({ time }) => {
    if (!trajectory || time < 0 || time > trajectory.duration_seconds) return undefined;
    const frames = trajectory.keyframes;
    const next = frames.findIndex(frame => frame.time_seconds > time);
    return next === -1 ? frames.at(-1) : frames[next - 1];
  });
  return (
    <section className="frame-teleprompt" aria-label="Reference cue and live mood">
      <div className="frame-teleprompt-cue" tabIndex={0}>
        <header>
          <span>Reference cue</span>
          {!placeholder && cue && <>
            <span>{paintTime(cue.time_seconds * TICKS_PER_SECOND)}</span>
            <span className="frame-teleprompt-mood">V {cue.valence.toFixed(2)} · A {cue.arousal.toFixed(2)} · T {cue.tension.toFixed(2)}</span>
          </>}
        </header>
        {placeholder ? <p className="dim">{placeholder}</p> : cue ? <>
          {cue.description && <p className="frame-teleprompt-description">{cue.description}</p>}
          {cue.musical_evidence && <p>{cue.musical_evidence}</p>}
        </> : <p className="dim">No reference cue at this time.</p>}
      </div>
      <LiveMoodWheel sample={sampleMood} palette={palette} />
    </section>
  );
}
