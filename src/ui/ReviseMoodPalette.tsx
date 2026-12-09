import { useEffect, useRef, useState, type DragEvent } from 'react';
import { estimateMoodName, type MoodPoint } from '../config/moodSpace';
import { MAX_PAINT_PROMPT_LENGTH } from '../model/revise';
import { wheelColor } from './moodPalette';
import { auditRevise } from './reviseAuditClient';

const MIME = 'application/x-arc-revise-mood';
const SWATCH_MIME = 'application/x-arc-revise-swatch';
const PALETTE_KEY = 'arc-score:revise-mood-palette';
export const MAX_NAME_LENGTH = 64;
export type SavedMood = MoodPoint & { name: string; prompt: string };
type Origin = 'selection' | 'live' | 'finder';
type DragOrigin = Origin | 'swatch';
export const sameMood = (a: SavedMood, b: SavedMood) => a.v === b.v && a.a === b.a && a.t === b.t && a.name === b.name && a.prompt === b.prompt;
export const moodLabel = ({ v, a, t }: MoodPoint) => `Valence ${v.toFixed(2)}, arousal ${a.toFixed(2)}, tension ${t.toFixed(2)}`;
export const snapshotMood = (point: MoodPoint, name = '', prompt = ''): SavedMood => ({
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
      return [snapshotMood({ v, a, t }, typeof name === 'string' ? name : '', typeof prompt === 'string' ? prompt : '')];
    });
  } catch { /* The palette still works without browser storage. */ }
  return [];
}

export function useReviseMoodPalette() {
  const [items, setItems] = useState(loadPalette);
  const [dragging, setDragging] = useState<DragOrigin | null>(null);
  const pulled = useRef<{ mood: SavedMood; origin: DragOrigin } | null>(null);

  useEffect(() => {
    try { window.localStorage.setItem(PALETTE_KEY, JSON.stringify(items)); }
    catch { /* A storage failure should not prevent saving a mood for this visit. */ }
  }, [items]);

  const save = (mood: SavedMood, source: 'drop' | 'handle', origin: Origin) => {
    if (items.some(saved => sameMood(saved, mood))) return;
    setItems([...items, mood]);
    auditRevise('mood.reify', { mood, source, origin });
  };
  const remove = (mood: SavedMood, source: 'drop' | 'button') => {
    setItems(items => items.filter(saved => !sameMood(saved, mood)));
    auditRevise('mood.delete', { mood, source });
  };
  const finish = () => { pulled.current = null; setDragging(null); };
  const draggedSwatch = (e: DragEvent) =>
    pulled.current?.origin === 'swatch' && e.dataTransfer.types.includes(SWATCH_MIME) ? pulled.current.mood : undefined;

  return {
    items, dragging, save, remove, finish,
    start(data: DataTransfer, mood: SavedMood, origin: DragOrigin) {
      data.effectAllowed = origin === 'swatch' ? 'move' : 'copy';
      if (origin === 'swatch') data.setData(SWATCH_MIME, '1');
      else data.setData(MIME, JSON.stringify(mood));
      pulled.current = { mood, origin };
      setDragging(origin);
    },
    dragOver(e: DragEvent) {
      if (!pulled.current || pulled.current.origin === 'swatch' || !e.dataTransfer.types.includes(MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    drop(e: DragEvent) {
      const snapshot = pulled.current;
      if (!snapshot || snapshot.origin === 'swatch' || !e.dataTransfer.types.includes(MIME)) return;
      e.preventDefault();
      finish();
      save(snapshot.mood, 'drop', snapshot.origin);
    },
    trashOver(e: DragEvent) {
      if (!draggedSwatch(e)) return false;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      return true;
    },
    trashDrop(e: DragEvent) {
      const mood = draggedSwatch(e);
      if (!mood) return;
      e.preventDefault();
      finish();
      remove(mood, 'drop');
    },
  };
}

export type RevisePalette = ReturnType<typeof useReviseMoodPalette>;

export function MoodSwatch({ point }: { point: MoodPoint }) {
  return <span className="revise-mood-dot" aria-hidden="true" style={{ background: wheelColor(point.v, point.a) }} />;
}

export function MoodGrip({ mood, palette, origin, capture }: {
  mood: SavedMood;
  palette: RevisePalette;
  origin: Origin;
  capture?: () => SavedMood | undefined;
}) {
  const getSnapshot = () => capture ? capture() : mood;
  const name = origin === 'live' ? 'live mood' : mood.name;
  return <button type="button" className={`revise-mood-grip${palette.dragging === origin ? ' dragging' : ''}`} draggable
    aria-label={`Save ${name} to palette. ${moodLabel(mood)}`}
    title={`Drag to the mood palette or click to save ${name}. ${moodLabel(mood)}`}
    onClick={() => { const snapshot = getSnapshot(); if (snapshot) palette.save(snapshot, 'handle', origin); }}
    onDragStart={e => {
      const snapshot = getSnapshot();
      if (snapshot) palette.start(e.dataTransfer, snapshot, origin);
      else e.preventDefault();
    }}
    onDragEnd={palette.finish}>
    <MoodSwatch point={mood} />
    <svg aria-hidden="true" width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
      {[3, 7, 11].map(y => <g key={y}><circle cx="3" cy={y} r="1" /><circle cx="7" cy={y} r="1" /></g>)}
    </svg>
  </button>;
}
