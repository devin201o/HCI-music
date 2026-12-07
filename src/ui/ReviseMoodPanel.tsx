import ColorizeIcon from '@mui/icons-material/ColorizeOutlined';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import { useRef, useState } from 'react';
import type { MoodPoint } from '../config/moodSpace';
import { MAX_PAINT_PROMPT_LENGTH } from '../model/revise';
import { MoodWheel } from './MoodWheel';
import { MAX_NAME_LENGTH, MoodGrip, MoodSwatch, moodLabel, sameMood, snapshotMood, type RevisePalette, type SavedMood } from './ReviseMoodPalette';

function TensionGlyph({ value }: { value: number }) {
  // The quadratic's y coordinate is linear in value; its x coordinate follows the curve.
  return <svg className="revise-palette-tension" aria-hidden="true" viewBox="0 0 20 20" width="18" height="18">
    <path d="M3 17 Q3 10 17 3" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    <circle cx={3 + 14 * value ** 2} cy={17 - 14 * value} r="2.3" fill="var(--accent)" />
  </svg>;
}

export function ReviseMoodPanel({ target, palette, picking, togglePicker, onChange, prompt, onPromptChange }: {
  target: MoodPoint;
  palette: RevisePalette;
  picking: boolean;
  togglePicker: () => void;
  onChange: (change: Partial<MoodPoint>, source: string) => void;
  prompt: string;
  onPromptChange: (prompt: string) => void;
}) {
  const [name, setName] = useState('');
  const [removing, setRemoving] = useState(false);
  const [overTrash, setOverTrash] = useState(false);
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
        <MoodWheel point={target} onChange={onChange} cornerAction={
          <button type="button" className="revise-mood-picker" aria-pressed={picking}
            aria-label="Pick from trajectory" title="Pick from trajectory" onClick={togglePicker}>
            <ColorizeIcon fontSize="small" aria-hidden="true" />
          </button>
        } />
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
          <input type="text" value={prompt} maxLength={MAX_PAINT_PROMPT_LENGTH} placeholder="e.g. Let the clarinet lead"
            onChange={(e) => onPromptChange(e.target.value)} />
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
