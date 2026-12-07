import { usePlayhead } from '../audio/instance';
import { paintTime, TICKS_PER_SECOND } from '../model/revise';
import { useStore } from '../state/store';

export function ReferenceTeleprompt() {
  const trajectory = useStore(s => s.history.present.moodTrajectory);
  // Select the frame itself so the box only updates at cue boundaries or on a seek.
  const cue = usePlayhead(({ time }) => {
    if (!trajectory || time < 0 || time > trajectory.duration_seconds) return undefined;
    const frames = trajectory.keyframes;
    const next = frames.findIndex(frame => frame.time_seconds > time);
    return next === -1 ? frames.at(-1) : frames[next - 1];
  });
  return (
    <section className="frame-teleprompt" aria-label="Current reference cue" tabIndex={0}>
      <header>
        <span>Reference cue</span>
        {cue && <>
          <span>{paintTime(cue.time_seconds * TICKS_PER_SECOND)}</span>
          <span className="frame-teleprompt-mood">V {cue.valence.toFixed(2)} · A {cue.arousal.toFixed(2)} · T {cue.tension.toFixed(2)}</span>
        </>}
      </header>
      {cue ? <>
        {cue.description && <p className="frame-teleprompt-description">{cue.description}</p>}
        {cue.musical_evidence && <p>{cue.musical_evidence}</p>}
        {!!cue.uncertain_axes?.length && <p className="frame-teleprompt-uncertain">Uncertain: {cue.uncertain_axes.join(', ')}</p>}
      </> : <p className="dim">No reference cue at this time.</p>}
    </section>
  );
}
