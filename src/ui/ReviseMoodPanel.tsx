import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import type { MoodPoint } from '../config/moodSpace';
import { MAX_PAINT_PROMPT_LENGTH } from '../model/revise';
import { MoodWheel } from './MoodWheel';
import { auditRevise } from './reviseAuditClient';
import { describeVideoFrame, hasVideoFrame, readVideoFrame } from './videoFrame';
import { MAX_NAME_LENGTH, MoodGrip, MoodSwatch, moodLabel, sameMood, snapshotMood, type RevisePalette, type SavedMood } from './ReviseMoodPalette';

function TensionGlyph({ value }: { value: number }) {
  // The quadratic's y coordinate is linear in value; its x coordinate follows the curve.
  return <svg className="revise-palette-tension" aria-hidden="true" viewBox="0 0 20 20" width="18" height="18">
    <path d="M3 17 Q3 10 17 3" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    <circle cx={3 + 14 * value ** 2} cy={17 - 14 * value} r="2.3" fill="var(--accent)" />
  </svg>;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** Accept a frame dragged from the video, describe it with the LLM and add the description to the prompt. */
function useFrameDrop(prompt: string, onPromptChange: (prompt: string) => void) {
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const latest = useRef(prompt);
  latest.current = prompt;
  const pending = useRef<AbortController>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const dragOver = (e: DragEvent) => {
    if (!hasVideoFrame(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setOver(true);
  };
  const dragLeave = () => setOver(false);
  const drop = async (e: DragEvent) => {
    if (!hasVideoFrame(e.dataTransfer)) return;
    e.preventDefault();
    setOver(false);
    const frame = readVideoFrame(e.dataTransfer);
    if (!frame) return;
    pending.current?.abort();
    const abort = pending.current = new AbortController();
    setBusy(true);
    setError('');
    auditRevise('prompt.frame_drop', { seconds: frame.seconds });
    try {
      const description = await describeVideoFrame(frame.image, abort.signal);
      const scene = `Scene at ${clock(frame.seconds)}: ${description}`;
      const current = latest.current.trim();
      onPromptChange((current ? `${current} ${scene}` : scene).slice(0, MAX_PAINT_PROMPT_LENGTH));
      auditRevise('prompt.frame_described', { seconds: frame.seconds, description });
    } catch (err) {
      if (abort.signal.aborted) return;
      const message = err instanceof Error ? err.message : 'LLM request failed.';
      setError(message);
      auditRevise('prompt.frame_error', { seconds: frame.seconds, message });
    } finally {
      if (pending.current === abort) {
        pending.current = null;
        setBusy(false);
      }
    }
  };
  return { over, busy, error, dragOver, dragLeave, drop };
}

export function ReviseMoodPanel({ target, palette, picking, onChange, prompt, onPromptChange }: {
  target: MoodPoint;
  palette: RevisePalette;
  picking: boolean;
  onChange: (change: Partial<MoodPoint>, source: string) => void;
  prompt: string;
  onPromptChange: (prompt: string) => void;
}) {
  const [name, setName] = useState('');
  const [removing, setRemoving] = useState(false);
  const [overTrash, setOverTrash] = useState(false);
  const frame = useFrameDrop(prompt, onPromptChange);
  const swatches = useRef<HTMLDivElement>(null);
  const trash = useRef<HTMLButtonElement>(null);
  const draggingSwatch = palette.dragging === 'swatch';
  const draggingToSave = !!palette.dragging && !draggingSwatch;
  const current = snapshotMood(target, name, prompt);
  const useMood = ({ v, a, t, name, prompt }: SavedMood) => {
    onChange({ v, a, t }, 'mood palette');
    setName(name);
    onPromptChange(prompt);
  };

  return (
    <aside className="revise-mood" aria-label="Paint mood target">
      <div className="revise-mood-controls">
        <div className="revise-mood-heading">
          <h2>Paint Mood</h2>
          <MoodGrip mood={current} palette={palette} origin="selection" />
        </div>
        <MoodWheel point={target} onChange={onChange} />
        <label className="ms-coordinate ms-tension">
          <span>Tension</span>
          <input type="range" min="0" max="1" step="0.01" value={target.t}
            onChange={(e) => onChange({ t: Number(e.target.value) }, 'tension slider')} />
          <span>{target.t.toFixed(2)}</span>
        </label>
        {picking && <p className="ms-note" role="status">Click the Mood trajectory row. Esc cancels.</p>}
        <label className="revise-mood-field">
          <span>Name <span className="dim">(optional)</span></span>
          <input type="text" value={name} maxLength={MAX_NAME_LENGTH} placeholder={current.name}
            onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="revise-mood-field">
          <span>Prompt <span className="dim">(optional)</span></span>
          <textarea rows={3} value={prompt} maxLength={MAX_PAINT_PROMPT_LENGTH}
            className={frame.over ? 'drop-active' : undefined} aria-busy={frame.busy}
            placeholder="e.g. Let the clarinet lead. Or drag the video picture here."
            // One line of text that wraps: Enter finishes the prompt instead of starting a new line.
            onChange={(e) => onPromptChange(e.target.value.replace(/[ \t]*\r?\n\s*/g, ' '))}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.currentTarget.blur();
            }}
            onDragEnter={frame.dragOver} onDragOver={frame.dragOver} onDragLeave={frame.dragLeave} onDrop={frame.drop} />
          {(frame.busy || frame.error) && <span className={frame.error ? 'revise-mood-error' : 'dim'} role="status">
            {frame.busy ? 'Describing the frame…' : `Could not describe the frame: ${frame.error}`}
          </span>}
        </label>
      </div>
      <section className={`revise-palette${draggingToSave ? ' drop-active' : ''}${draggingSwatch || removing ? ' expanded' : ''}`}
        aria-label="Mood palette" onDragOver={palette.dragOver} onDrop={palette.drop}
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setRemoving(false); }}
        onKeyDown={e => {
          if (e.key !== 'Escape' || !removing) return;
          e.stopPropagation();
          setRemoving(false);
          trash.current?.focus();
        }}>
        <h3>Mood palette</h3>
        <p className="dim" aria-live="polite">{draggingToSave ? 'Drop to save this mood.'
          : removing ? 'Choose a swatch to delete.'
            : draggingSwatch ? 'Drop on the trash to delete.' : palette.items.length ? 'Click a swatch to use it.' : 'Drag a swatch here.'}</p>
        {palette.items.length > 0 && <div className="revise-palette-swatches" ref={swatches}>
          {palette.items.map((mood) => <button type="button" key={JSON.stringify(mood)} draggable
            aria-label={`${removing ? 'Delete' : 'Use'} ${mood.name}. ${moodLabel(mood)}`}
            aria-pressed={removing ? undefined : sameMood(current, mood)} aria-description={mood.prompt || undefined}
            title={`${mood.name} · ${moodLabel(mood)}${mood.prompt ? `\nPrompt: ${mood.prompt}` : ''}`}
            onClick={() => {
              if (!removing) return useMood(mood);
              palette.remove(mood, 'button');
              setRemoving(false);
              trash.current?.focus();
            }}
            onDragStart={e => { setRemoving(false); palette.start(e.dataTransfer, mood, 'swatch'); }}
            onDragEnd={() => { palette.finish(); setOverTrash(false); }}>
            <MoodSwatch point={mood} />
            <span className="revise-palette-name">{mood.name}</span>
            <TensionGlyph value={mood.t} />
          </button>)}
        </div>}
        <button type="button" ref={trash} className={`revise-palette-trash${draggingSwatch && overTrash ? ' drop-active' : ''}`}
          aria-label="Delete a saved mood" aria-pressed={removing} aria-disabled={!palette.items.length}
          title="Drop a swatch here to delete it, or click to choose a swatch."
          onDragOver={e => { if (palette.trashOver(e)) setOverTrash(true); }}
          onDragLeave={() => setOverTrash(false)}
          onDrop={e => { palette.trashDrop(e); setOverTrash(false); }}
          onClick={() => {
            if (!palette.items.length) return;
            setRemoving(!removing);
            if (!removing) swatches.current?.querySelector('button')?.focus();
          }}>
          <DeleteOutlineIcon fontSize="small" />
        </button>
      </section>
    </aside>
  );
}
