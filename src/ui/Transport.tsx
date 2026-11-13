import { useEffect, useState } from 'react';
import { player, usePlayhead } from '../audio/instance';
import { TEMPO } from '../config/mappings';
import { useDoc, useStore } from '../state/store';
import { formatTime } from './timeline/drag';

function TimeReadout({ duration }: { duration: number }) {
  const time = usePlayhead((s) => s.time);
  return (
    <span className="time-readout">
      {formatTime(time)} <span className="dim">/ {formatTime(duration)}</span>
    </span>
  );
}

/** Number box that only commits on blur or Enter, so half-typed values are not applied. */
function CommitNumber({ value, onCommit, min, max, step, id }: { value: number; onCommit: (n: number) => void; min: number; max: number; step?: number; id?: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (Number.isFinite(n) && text.trim() !== '') onCommit(n);
    else setText(String(value));
  };
  return (
    <input
      id={id}
      type="number"
      className="num"
      min={min}
      max={max}
      step={step}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

export function Transport() {
  const playing = usePlayhead((s) => s.playing);
  const doc = useDoc();
  const tempo = useStore((s) => s.settings.tempo);
  const volume = useStore((s) => s.settings.volume);
  const hasVideo = useStore((s) => !!s.video);
  const store = useStore.getState;

  return (
    <div className="transport">
      <button className="play-btn" onClick={() => player.toggle()} title="Play / pause (Space)">
        {playing ? '❚❚ Pause' : '▶ Play'}
      </button>
      <button onClick={() => player.seek(0)} title="Back to start">⏮</button>
      <TimeReadout duration={doc.duration} />

      <label className="field" title="One tempo for the whole piece. Moods never change it.">
        Tempo
        <input
          type="range"
          min={TEMPO.min}
          max={TEMPO.max}
          value={tempo}
          onChange={(e) => store().setTempo(Number(e.target.value))}
        />
        <CommitNumber value={tempo} min={TEMPO.min} max={TEMPO.max} onCommit={(n) => store().setTempo(n)} />
        <span className="dim">bpm</span>
      </label>

      <label className="field">
        Volume
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(e) => store().setVolume(Number(e.target.value))}
        />
      </label>

      <label className="field" title={hasVideo ? 'Length is set by the video' : 'Length of the blank timeline'}>
        Length
        {hasVideo ? (
          <span className="dim">{doc.duration.toFixed(1)} s (from video)</span>
        ) : (
          <>
            <CommitNumber value={Math.round(doc.duration * 10) / 10} min={2} max={3600} step={1} onCommit={(n) => store().setUserDuration(n)} />
            <span className="dim">s</span>
          </>
        )}
      </label>
    </div>
  );
}
