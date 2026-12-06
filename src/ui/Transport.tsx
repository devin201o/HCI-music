import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import SkipPreviousIcon from '@mui/icons-material/SkipPrevious';
import VolumeOffIcon from '@mui/icons-material/VolumeOff';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import { useEffect, useState } from 'react';
import { player, usePlayhead } from '../audio/instance';
import { useDoc, useStore } from '../state/store';
import { formatTime } from './timeline/drag';
import { auditRevise } from './reviseAuditClient';

function TimeReadout({ duration }: { duration: number }) {
  const time = usePlayhead((s) => s.time);
  return (
    <span className="time-readout">
      {formatTime(time)} <span className="dim">/ {formatTime(duration)}</span>
    </span>
  );
}

/** Number box that only commits on blur or Enter, so half-typed values are not applied. */
export function CommitNumber({ value, onCommit, min, max, step, id }: { value: number; onCommit: (n: number) => void; min: number; max: number; step?: number; id?: string }) {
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

export function Transport({ disabled = false }: { disabled?: boolean }) {
  const playing = usePlayhead((s) => s.playing);
  const doc = useDoc();
  const volume = useStore((s) => s.settings.volume);
  const store = useStore.getState;

  return (
    <div className="transport">
      <button className="play-btn" disabled={disabled} onClick={() => {
        auditRevise('transport.toggle', { source: 'play button', desiredPlaying: !player.isPlaying() });
        player.toggle();
      }} title="Play / pause (Space)">
        {playing ? <><PauseIcon fontSize="inherit" /> Pause</> : <><PlayArrowIcon fontSize="inherit" /> Play</>}
      </button>
      <button disabled={disabled} onClick={() => {
        auditRevise('transport.seek', { source: 'back to start button', requestedSeconds: 0 });
        player.seek(0);
      }} title="Back to start" aria-label="Back to start"><SkipPreviousIcon fontSize="inherit" /></button>
      <TimeReadout duration={doc.duration} />

      <label className="field volume-field" title={`Volume ${Math.round(volume * 100)}%`}>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          aria-label="Volume"
          onChange={(e) => {
            const volume = Number(e.target.value);
            auditRevise('transport.volume', { volume });
            store().setVolume(volume);
          }}
        />
        <span className="volume-icon" aria-hidden="true">{volume === 0 ? <VolumeOffIcon fontSize="inherit" /> : <VolumeUpIcon fontSize="inherit" />}</span>
      </label>

    </div>
  );
}
