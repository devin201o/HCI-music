import { useRef, useState } from 'react';
import { customMoodId, moodAt } from '../config/moodSpace';
import type { MoodPoint } from '../config/moodSpace';
import { lookupMoodWord } from '../config/moodWords';
import type { PlacedMood } from '../server/placeMood';
import { MoodWheel } from './MoodWheel';
import type { Mood } from '../model/types';
import { useStore } from '../state/store';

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


  return (
    <>
      <button onClick={() => dialog.current?.showModal()} title="Make a mood from a word or a point in the mood space">
        + Mood
      </button>
      <dialog
        ref={dialog}
        className="mood-space"
        aria-label="Create a mood"
        onClick={(e) => {
          // the backdrop and the dialog's own padding both report the dialog as target: close only outside its box
          const r = e.currentTarget.getBoundingClientRect();
          const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
          if (e.target === e.currentTarget && outside) e.currentTarget.close();
        }}
      >
        <h2>Mood wheel</h2>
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
        {unknown && <p className="ms-note">Could not place that. Place it on the wheel instead.</p>}
        {placed.reason && <p className="ms-note">{placed.reason}</p>}

        <MoodWheel point={point} customs={customs} onChange={(plane) => setPoint((p) => ({ ...p, ...plane }))} />

        <label className="ms-coordinate ms-tension">
          <span>Tension</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            aria-label="Tension: settled to unsettled"
            value={point.t}
            onChange={(e) => setPoint((p) => ({ ...p, t: Number(e.target.value) }))}
          />
          <span>{point.t.toFixed(2)}</span>
        </label>
        <p className="ms-note">Settled → unsettled. Timeline intensity is independent.</p>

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
