import { useEffect, useRef, useState } from 'react';
import { usePlayhead } from '../audio/instance';
import { estimateMoodName, type MoodPoint } from '../config/moodSpace';
import { MAX_PAINT_PROMPT_LENGTH } from '../model/revise';
import { MoodWheel, type WheelTrailSegment } from './MoodWheel';
import { wheelColor } from './moodPalette';
import { auditRevise } from './reviseAuditClient';

const MIME = 'application/x-arc-revise-mood';
const PALETTE_KEY = 'arc-score:revise-mood-palette';
const MAX_NAME_LENGTH = 64;
type SavedMood = MoodPoint & { name: string; prompt: string };
const same = (a: SavedMood, b: SavedMood) => a.v === b.v && a.a === b.a && a.t === b.t && a.name === b.name && a.prompt === b.prompt;
const label = ({ v, a, t }: MoodPoint) => `Valence ${v.toFixed(2)}, arousal ${a.toFixed(2)}, tension ${t.toFixed(2)}`;
const snapshot = (point: MoodPoint, name: string, prompt: string): SavedMood => ({
  ...point, name: name.trim().slice(0, MAX_NAME_LENGTH) || estimateMoodName(point),
  prompt: prompt.trim().slice(0, MAX_PAINT_PROMPT_LENGTH),
});

function loadPalette(): SavedMood[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(PALETTE_KEY) ?? '[]');
    if (Array.isArray(saved)) return saved.flatMap((item: unknown) => {
      if (!item || typeof item !== 'object') return [];
      const { v, a, t, name, prompt } = item as Partial<SavedMood>;
      if (typeof v !== 'number' || !(v >= -1 && v <= 1) || typeof a !== 'number' || !(a >= -1 && a <= 1)
        || typeof t !== 'number' || !(t >= 0 && t <= 1)) return [];
      return [snapshot({ v, a, t }, typeof name === 'string' ? name : '', typeof prompt === 'string' ? prompt : '')];
    });
  } catch { /* The palette still works without browser storage. */ }
  return [];
}

function Swatch({ point }: { point: MoodPoint }) {
  return <span className="revise-mood-dot" aria-hidden="true" style={{ background: wheelColor(point.v, point.a) }} />;
}

function useLiveTrail(sample?: (time: number) => MoodPoint) {
  const [trail, setTrail] = useState<WheelTrailSegment[]>([]);
  const id = useRef(0);
  useEffect(() => {
    const clear = () => setTrail(previous => previous.length ? [] : previous);
    clear();
    if (!sample) return;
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
      if (last) {
        const distance = Math.hypot(point.v - last.point.v, point.a - last.point.a);
        if (distance > 0.5) clear(); // Abrupt jumps between takes or cue spans are not motion paths.
        else if (distance > 0.001) {
          const segment = { id: id.current++, from: last.point, to: point };
          setTrail(previous => [...previous.slice(-150), segment]); // Keep a full 12 seconds of samples.
        }
      }
      last = { time, point };
    });
  }, [sample]);
  return sample ? trail : undefined;
}

export function ReviseMoodPanel({ target: selection, liveTargetAt, onFollowChange, picking, togglePicker, onChange, prompt, onPromptChange }: {
  target: MoodPoint;
  liveTargetAt?: (time: number) => MoodPoint;
  onFollowChange: (live: boolean) => void;
  picking: boolean;
  togglePicker: () => void;
  onChange: (change: Partial<MoodPoint>, source: string) => void;
  prompt: string;
  onPromptChange: (prompt: string) => void;
}) {
  const [palette, setPalette] = useState(loadPalette);
  const [name, setName] = useState('');
  const [dragging, setDragging] = useState(false);
  const pulled = useRef<SavedMood | null>(null);
  const time = usePlayhead(s => liveTargetAt ? s.time : 0);
  const target = liveTargetAt?.(time) ?? selection;
  const trail = useLiveTrail(liveTargetAt);
  const current = snapshot(target, name, prompt);

  useEffect(() => {
    try { window.localStorage.setItem(PALETTE_KEY, JSON.stringify(palette)); }
    catch { /* A storage failure should not prevent saving a mood for this visit. */ }
  }, [palette]);

  const saveMood = (mood: SavedMood, source: 'drop' | 'handle') => {
    if (palette.some((saved) => same(saved, mood))) return;
    setPalette([...palette, mood]);
    auditRevise('mood.reify', { mood, source });
  };
  const useMood = ({ v, a, t, name, prompt }: SavedMood) => {
    onChange({ v, a, t }, 'mood palette');
    setName(name);
    onPromptChange(prompt);
  };
  const finishDrag = () => { pulled.current = null; setDragging(false); };

  return (
    <aside className={`revise-mood${liveTargetAt ? ' is-live' : ''}`} aria-label="Paint mood target">
      <div className="revise-mood-heading">
        <h2>Paint Mood{liveTargetAt && <span className="revise-mood-live-badge" aria-hidden="true">LIVE</span>}</h2>
        <button type="button" className={`revise-mood-grip${dragging ? ' dragging' : ''}`} draggable
          aria-label={`Save ${current.name} to palette. ${label(target)}`}
          title={`Drag to the mood palette or click to save ${current.name}. ${label(target)}`}
          onClick={() => saveMood(current, 'handle')}
          onDragStart={(e) => {
            pulled.current = current;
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
      <label className="revise-mood-source" title="Follow the mood trajectory at the playhead">
        <input type="checkbox" role="switch" aria-label="Follow the mood trajectory at the playhead"
          checked={!!liveTargetAt} onChange={e => onFollowChange(e.target.checked)} />
        <span className="revise-mood-selection" aria-hidden="true">Selection</span>
        <span className="revise-mood-switch" aria-hidden="true" />
        <span className="revise-mood-live" aria-hidden="true">Live</span>
      </label>
      <MoodWheel point={target} customs={[]} trail={trail} onChange={onChange} />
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
          {palette.map((mood) => <button type="button" key={JSON.stringify(mood)}
            aria-label={`Use ${mood.name}. ${label(mood)}`} aria-pressed={same(current, mood)} aria-description={mood.prompt || undefined}
            title={`${mood.name} · ${label(mood)}${mood.prompt ? `\nPrompt: ${mood.prompt}` : ''}`} onClick={() => useMood(mood)}>
            <Swatch point={mood} /> <span className="revise-palette-name">{mood.name}</span> <span>T {mood.t.toFixed(2)}</span>
          </button>)}
        </div>}
      </section>
    </aside>
  );
}
