import { useRef, useState } from 'react';
import { customMoodId, moodAt, moodConfig, moodPoint } from '../config/moodSpace';
import type { MoodPoint } from '../config/moodSpace';
import { lookupMoodWord } from '../config/moodWords';
import type { PlacedMood } from '../server/placeMood';
import { MOOD_NAMES } from '../model/types';
import type { Mood } from '../model/types';
import { useStore } from '../state/store';

const SIZE = 240;
const toX = (v: number) => ((v + 1) / 2) * SIZE;
const toY = (a: number) => ((1 - a) / 2) * SIZE;

/**
 * Make a custom mood: type a word to place it, or click/drag on the pad (valence across, arousal up)
 * and set tension. The preview shows which ingredients that point picks.
 */
export function MoodSpace({ customs }: { customs: Mood[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [point, setPoint] = useState<MoodPoint>({ v: 0, a: 0, t: 0.2 });
  const [unknown, setUnknown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [llmError, setLlmError] = useState('');
  /** The LLM's short name for the mood and why it put it there (empty when the word list placed it). */
  const [placed, setPlaced] = useState({ label: '', reason: '' });
  const preview = moodAt(point);
  const label = placed.label || name.trim().slice(0, 24);

  const place = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const v = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
    const a = Math.max(-1, Math.min(1, 1 - ((e.clientY - r.top) / r.height) * 2));
    setPoint((p) => ({ ...p, v, a }));
  };

  // Ask the LLM (dev server, see vite.config.ts); without a key or on any failure, use the word list.
  const find = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setUnknown(false);
    setLlmError('');
    try {
      const res = await fetch('/api/place-mood', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: name }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
      const p: PlacedMood = await res.json();
      setPoint({ v: p.v, a: p.a, t: p.t });
      setPlaced({ label: p.name, reason: p.reason });
    } catch (err) {
      const hit = lookupMoodWord(name);
      setUnknown(!hit);
      // ponytail: dev-facing message; fine while the LLM runs only under npm run dev
      setLlmError(err instanceof Error ? err.message : 'LLM request failed');
      if (hit) setPoint(hit);
      setPlaced({ label: '', reason: '' });
    } finally {
      setBusy(false);
    }
  };

  const add = () => {
    useStore.getState().addCustomMood(customMoodId(label || 'custom', point));
    dialog.current?.close();
  };

  const dot = (mood: Mood, key: string) => {
    const p = moodPoint(mood);
    const cfg = moodConfig(mood);
    return (
      <g key={key}>
        <circle cx={toX(p.v)} cy={toY(p.a)} r={5} fill={cfg.color} />
        <text
          x={toX(p.v) + (p.v > 0.3 ? -7 : 7)}
          y={toY(p.a) + 4}
          textAnchor={p.v > 0.3 ? 'end' : 'start'}
          className="ms-label"
        >
          {cfg.label}
        </text>
      </g>
    );
  };

  return (
    <>
      <button onClick={() => dialog.current?.showModal()} title="Make a mood from a word or a point in the mood space">
        + Mood
      </button>
      <dialog
        ref={dialog}
        className="mood-space"
        onClick={(e) => {
          // the backdrop and the dialog's own padding both report the dialog as target: close only outside its box
          const r = e.currentTarget.getBoundingClientRect();
          const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
          if (e.target === e.currentTarget && outside) e.currentTarget.close();
        }}
      >
        <form method="dialog" className="ms-row" onSubmit={(e) => { e.preventDefault(); find(); }}>
          <input
            value={name}
            placeholder="mood or scene, e.g. rainy sunday chase"
            maxLength={80}
            onChange={(e) => { setName(e.target.value); setUnknown(false); setLlmError(''); setPlaced({ label: '', reason: '' }); }}
          />
          <button type="submit" disabled={busy}>{busy ? 'Placing…' : 'Find'}</button>
        </form>
        {llmError && <p className="ms-note">LLM not used ({llmError}), so the word list was used.</p>}
        {unknown && <p className="ms-note">Could not place that. Place it on the pad instead.</p>}
        {placed.reason && <p className="ms-note">{placed.reason}</p>}

        <svg
          width={SIZE}
          height={SIZE}
          className="ms-pad"
          onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); place(e); }}
          onPointerMove={(e) => e.buttons && place(e)}
        >
          <line x1={SIZE / 2} y1={0} x2={SIZE / 2} y2={SIZE} className="ms-axis" />
          <line x1={0} y1={SIZE / 2} x2={SIZE} y2={SIZE / 2} className="ms-axis" />
          <text x={4} y={SIZE / 2 - 4} className="ms-axis-label">sad</text>
          <text x={SIZE - 4} y={SIZE / 2 - 4} textAnchor="end" className="ms-axis-label">happy</text>
          <text x={SIZE / 2 + 4} y={12} className="ms-axis-label">energetic</text>
          <text x={SIZE / 2 + 4} y={SIZE - 4} className="ms-axis-label">still</text>
          {MOOD_NAMES.map((m) => dot(m, m))}
          {customs.map((m) => dot(m, m))}
          <circle cx={toX(point.v)} cy={toY(point.a)} r={8} fill="none" stroke="var(--text)" strokeWidth={2} />
        </svg>

        <label className="ms-row">
          <span>settled</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={point.t}
            onChange={(e) => setPoint((p) => ({ ...p, t: Number(e.target.value) }))}
          />
          <span>unsettled</span>
        </label>

        <p className="ms-note">
          Sounds like: {preview.hint}.
        </p>
        <div className="ms-row">
          <button className="primary" onClick={add}>Add “{label || 'custom'}”</button>
          <button onClick={() => dialog.current?.close()}>Cancel</button>
        </div>
      </dialog>
    </>
  );
}
