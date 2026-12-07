import { useState } from 'react';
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
        <button type="button" className="revise-mood-picker" aria-pressed={picking} onClick={togglePicker}>Pick from trajectory</button>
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
      <section className={`revise-palette${palette.dragging ? ' drop-active' : ''}`} aria-label="Mood palette"
        onDragOver={palette.dragOver} onDrop={palette.drop}>
        <h3>Mood palette</h3>
        <p className="dim" aria-live="polite">{palette.dragging ? 'Drop to save this mood.' : palette.items.length ? 'Click a swatch to use it.' : 'Drag a swatch here.'}</p>
        {palette.items.length > 0 && <div className="revise-palette-swatches">
          {palette.items.map((mood) => <button type="button" key={JSON.stringify(mood)}
            aria-label={`Use ${mood.name}. ${moodLabel(mood)}`} aria-pressed={sameMood(current, mood)} aria-description={mood.prompt || undefined}
            title={`${mood.name} · ${moodLabel(mood)}${mood.prompt ? `\nPrompt: ${mood.prompt}` : ''}`} onClick={() => useMood(mood)}>
            <MoodSwatch point={mood} />
            <span className="revise-palette-name">{mood.name}</span>
            <TensionGlyph value={mood.t} />
          </button>)}
        </div>}
      </section>
    </aside>
  );
}
