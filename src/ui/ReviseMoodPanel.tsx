import { useEffect, useRef, useState } from 'react';
import type { MoodPoint } from '../config/moodSpace';
import { MoodWheel } from './MoodWheel';
import { wheelColor } from './moodPalette';
import { auditRevise } from './reviseAuditClient';

const MIME = 'application/x-arc-revise-mood';
const PALETTE_KEY = 'arc-score:revise-mood-palette';
const same = (a: MoodPoint, b: MoodPoint) => a.v === b.v && a.a === b.a && a.t === b.t;
const label = ({ v, a, t }: MoodPoint) => `Valence ${v.toFixed(2)}, arousal ${a.toFixed(2)}, tension ${t.toFixed(2)}`;

function loadPalette(): MoodPoint[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(PALETTE_KEY) ?? '[]');
    if (Array.isArray(saved)) return saved.filter((item): item is MoodPoint => {
      if (!item || typeof item !== 'object') return false;
      const { v, a, t } = item as Partial<MoodPoint>;
      return typeof v === 'number' && v >= -1 && v <= 1 && typeof a === 'number' && a >= -1 && a <= 1
        && typeof t === 'number' && t >= 0 && t <= 1;
    });
  } catch { /* The palette still works without browser storage. */ }
  return [];
}

function Swatch({ point }: { point: MoodPoint }) {
  return <span className="revise-mood-dot" aria-hidden="true" style={{ background: wheelColor(point.v, point.a) }} />;
}

export function ReviseMoodPanel({ target, picking, togglePicker, onChange }: {
  target: MoodPoint;
  picking: boolean;
  togglePicker: () => void;
  onChange: (change: Partial<MoodPoint>, source: string) => void;
}) {
  const [palette, setPalette] = useState(loadPalette);
  const [dragging, setDragging] = useState(false);
  const pulled = useRef<MoodPoint | null>(null);

  useEffect(() => {
    try { window.localStorage.setItem(PALETTE_KEY, JSON.stringify(palette)); }
    catch { /* A storage failure should not prevent saving a mood for this visit. */ }
  }, [palette]);

  const saveMood = (point: MoodPoint, source: 'drop' | 'handle') => {
    if (palette.some((saved) => same(saved, point))) return;
    setPalette([...palette, { ...point }]);
    auditRevise('mood.reify', { mood: point, source });
  };
  const finishDrag = () => { pulled.current = null; setDragging(false); };

  return (
    <aside className="revise-mood" aria-label="Paint mood target">
      <div className="revise-mood-heading">
        <h2>Paint Mood</h2>
        <button type="button" className={`revise-mood-grip${dragging ? ' dragging' : ''}`} draggable
          aria-label={`Save current mood to palette. ${label(target)}`}
          title={`Drag to the mood palette or click to save. ${label(target)}`}
          onClick={() => saveMood(target, 'handle')}
          onDragStart={(e) => {
            pulled.current = { ...target };
            e.dataTransfer.effectAllowed = 'copy';
            e.dataTransfer.setData(MIME, JSON.stringify(pulled.current));
            setDragging(true);
          }}
          onDragEnd={finishDrag}>
          <Swatch point={target} />
          <svg aria-hidden="true" width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
            {[3, 7, 11].map((y) => <g key={y}><circle cx="3" cy={y} r="1" /><circle cx="7" cy={y} r="1" /></g>)}
          </svg>
        </button>
      </div>
      <MoodWheel point={target} customs={[]} onChange={onChange} />
      <label className="ms-coordinate ms-tension">
        <span>Tension</span>
        <input type="range" min="0" max="1" step="0.01" value={target.t}
          onChange={(e) => onChange({ t: Number(e.target.value) }, 'tension slider')} />
        <span>{target.t.toFixed(2)}</span>
      </label>
      <button type="button" className="revise-mood-picker" aria-pressed={picking} onClick={togglePicker}>Pick from trajectory</button>
      {picking && <p className="ms-note" role="status">Click the Mood trajectory row. Esc cancels.</p>}
      <section className={`revise-palette${dragging ? ' drop-active' : ''}`} aria-label="Mood palette"
        onDragOver={(e) => {
          if (!pulled.current || !e.dataTransfer.types.includes(MIME)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={(e) => {
          const point = pulled.current;
          if (!point || !e.dataTransfer.types.includes(MIME)) return;
          e.preventDefault();
          finishDrag();
          saveMood(point, 'drop');
        }}>
        <h3>Mood palette</h3>
        <p className="dim" aria-live="polite">{dragging ? 'Drop to save this mood.' : palette.length ? 'Click a swatch to use it.' : 'Drag the current swatch here.'}</p>
        {palette.length > 0 && <div className="revise-palette-swatches">
          {palette.map((point) => <button type="button" key={`${point.v}/${point.a}/${point.t}`}
            aria-label={`Use saved mood. ${label(point)}`} title={label(point)} aria-pressed={same(target, point)}
            onClick={() => onChange(point, 'mood palette')}>
            <Swatch point={point} /> <span>T {point.t.toFixed(2)}</span>
          </button>)}
        </div>}
      </section>
    </aside>
  );
}
