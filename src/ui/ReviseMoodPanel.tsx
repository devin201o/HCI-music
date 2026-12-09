import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { customMoodId, type MoodPoint } from '../config/moodSpace';
import { MAX_PAINT_PROMPT_LENGTH } from '../model/revise';
import { WICKED_GLEE_TARGET } from '../model/reviseReplay';
import { MOOD_NAMES } from '../model/types';
import { findMood, MAX_MOOD_TEXT_LENGTH, type FoundMood } from './findMood';
import { MoodWheel } from './MoodWheel';
import { auditRevise } from './reviseAuditClient';
import { describeVideoFrame, hasVideoFrame, readVideoFrame } from './videoFrame';
import { MAX_NAME_LENGTH, MoodGrip, MoodSwatch, moodLabel, sameMood, snapshotMood, type RevisePalette, type SavedMood } from './ReviseMoodPalette';

const REVISE_MOOD_ANCHORS = MOOD_NAMES.filter(mood => mood !== 'tense');
const ANXIOUS_URGENCY = customMoodId('Anxious urgency', { v: -0.5, a: 0.85, t: 0.8 });
const WRY_AMUSEMENT = customMoodId('Wry amusement', { v: 0.55, a: 0.35, t: 0.2 });
const WICKED_GLEE = customMoodId('Wicked glee', WICKED_GLEE_TARGET);

function TensionGlyph({ value }: { value: number }) {
  // The quadratic's y coordinate is linear in value; its x coordinate follows the curve.
  return <svg className="revise-palette-tension" aria-hidden="true" viewBox="0 0 20 20" width="18" height="18">
    <path d="M3 17 Q3 10 17 3" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    <circle cx={3 + 14 * value ** 2} cy={17 - 14 * value} r="2.3" fill="var(--accent)" />
  </svg>;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** Accept a frame dragged from the video, describe it with the LLM and make the description the prompt. */
function useFrameDrop(onPromptChange: (prompt: string) => void) {
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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
      // A new frame replaces whatever the prompt said before.
      onPromptChange(`Scene at ${clock(frame.seconds)}: ${description}`.slice(0, MAX_PAINT_PROMPT_LENGTH));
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

export function ReviseMoodPanel({ target, palette, picking, onChange, prompt, onPromptChange, promptCompletion }: {
  target: MoodPoint;
  palette: RevisePalette;
  picking: boolean;
  onChange: (change: Partial<MoodPoint>, source: string) => void;
  prompt: string;
  onPromptChange: (prompt: string) => void;
  promptCompletion?: string;
}) {
  const [name, setName] = useState('');
  const [removing, setRemoving] = useState(false);
  const [overTrash, setOverTrash] = useState(false);
  const frame = useFrameDrop(onPromptChange);
  const [promptAtEnd, setPromptAtEnd] = useState(false);
  const caretAtEnd = (field: HTMLTextAreaElement) => field.selectionStart === field.value.length && field.selectionEnd === field.value.length;
  const updatePromptCaret = (field: HTMLTextAreaElement) => setPromptAtEnd(caretAtEnd(field));
  const completion = promptCompletion && !frame.busy && prompt.length >= 3 && prompt.length < promptCompletion.length
    && promptCompletion.toLowerCase().startsWith(prompt.toLowerCase()) ? promptCompletion : undefined;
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

  const [text, setText] = useState('');
  const [found, setFound] = useState<FoundMood | null>(null);
  const [busy, setBusy] = useState(false);
  const [alsoPrompt, setAlsoPrompt] = useState(true);
  const search = useRef(0);
  const finder = useRef<HTMLInputElement>(null);
  const suggestion = found?.point
    ? snapshotMood(found.point, found.name || text, alsoPrompt ? text : '') : null;
  /** Drop the preview and any answer still on its way. */
  const clearFound = () => {
    search.current++;
    setFound(null);
    setBusy(false);
  };
  const find = async () => {
    const query = text.trim();
    if (!query) return;
    clearFound();
    const id = search.current;
    setBusy(true);
    const result = await findMood(query);
    if (id !== search.current) return;
    setBusy(false);
    setFound(result);
    auditRevise('mood.find', { text: query, ...result });
  };
  const acceptSuggestion = () => {
    if (!suggestion) return;
    const { v, a, t, name } = suggestion;
    auditRevise('mood.find.use', { mood: suggestion, alsoPrompt });
    onChange({ v, a, t }, 'mood finder');
    setName(name);
    if (alsoPrompt) onPromptChange(suggestion.prompt);
    clearFound();
    finder.current?.focus();
  };
  const dismiss = () => {
    auditRevise('mood.find.dismiss', { text: text.trim() });
    clearFound();
    finder.current?.focus();
  };
  const saved = !!suggestion && palette.items.some((mood) => sameMood(mood, suggestion));

  const paletteStrip = (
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
  );

  return (
    <aside className="revise-mood" aria-label="Paint mood target">
      <div className="revise-mood-controls">
        <div className="revise-mood-heading">
          <h2>Paint Mood</h2>
          <MoodGrip mood={current} palette={palette} origin="selection" />
        </div>
        <div onKeyDown={e => {
          if (e.key !== 'Escape' || !(found || busy)) return;
          e.stopPropagation(); // Escape elsewhere cancels a pending edit
          dismiss();
        }}>
          <form className="revise-mood-finder" onSubmit={(e) => { e.preventDefault(); void find(); }}>
            <input ref={finder} type="text" value={text} maxLength={MAX_MOOD_TEXT_LENGTH}
              aria-label="Describe a mood or scene" placeholder="Describe a mood or scene"
              onChange={(e) => { setText(e.target.value); clearFound(); }} />
            <button type="submit" disabled={busy || !text.trim()}>{busy ? 'Placing…' : 'Find'}</button>
          </form>
          <div role="status">
            {found && !found.point && <p className="ms-note">Could not place that. Pick on the wheel instead.{found.modelError && ` Model error: ${found.modelError}`}</p>}
            {suggestion && <div className="revise-mood-found">
              <p><MoodSwatch point={suggestion} /> <b>{suggestion.name}</b></p>
              <p className="ms-note">{moodLabel(suggestion)}</p>
              {found?.reason && <p className="ms-note">{found.reason}</p>}
              {found?.modelError && <p className="ms-note" title={found.modelError}>Model not available, used the word list.</p>}
              <label>
                <input type="checkbox" checked={alsoPrompt} onChange={(e) => setAlsoPrompt(e.target.checked)} />
                Also use my text as prompt
              </label>
              <div>
                <button type="button" className="primary" onClick={acceptSuggestion}>Use</button>
                <button type="button" disabled={saved} onClick={() => palette.save(suggestion, 'handle', 'finder')}>
                  {saved ? 'Saved' : 'Save to palette'}
                </button>
                <button type="button" onClick={dismiss}>Dismiss</button>
              </div>
            </div>}
          </div>
        </div>
        <MoodWheel point={target} preview={suggestion ?? undefined} onChange={onChange} anchors={REVISE_MOOD_ANCHORS} customs={[ANXIOUS_URGENCY, WRY_AMUSEMENT, WICKED_GLEE]}
          hintAsTooltip below={paletteStrip} />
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
          <span>Prompt <span className="dim">(optional)</span>
            {completion && promptAtEnd && <span className="revise-prompt-tab dim">Tab to complete</span>}
          </span>
          <span className="revise-prompt-input">
            <textarea rows={3} value={prompt} maxLength={MAX_PAINT_PROMPT_LENGTH}
              className={frame.over ? 'drop-active' : undefined} aria-busy={frame.busy}
              placeholder="e.g. Let the clarinet lead. Or drag the video picture here."
              onFocus={(e) => updatePromptCaret(e.currentTarget)} onBlur={() => setPromptAtEnd(false)}
              onSelect={(e) => updatePromptCaret(e.currentTarget)}
              // One line of text that wraps: Enter finishes the prompt instead of starting a new line.
              onChange={(e) => {
                updatePromptCaret(e.currentTarget);
                onPromptChange(e.currentTarget.value.replace(/[ \t]*\r?\n\s*/g, ' '));
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && completion && caretAtEnd(e.currentTarget)) {
                  e.preventDefault();
                  onPromptChange(completion);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              onDragEnter={frame.dragOver} onDragOver={frame.dragOver} onDragLeave={frame.dragLeave} onDrop={frame.drop} />
            {completion && promptAtEnd && <span className="revise-prompt-ghost" aria-hidden="true">
              <span>{prompt}</span>{completion.slice(prompt.length)}
            </span>}
          </span>
          {(frame.busy || frame.error) && <span className={frame.error ? 'revise-mood-error' : 'dim'} role="status">
            {frame.busy ? 'Describing the frame…' : `Could not describe the frame: ${frame.error}`}
          </span>}
        </label>
      </div>
    </aside>
  );
}
