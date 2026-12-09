import { useRef } from 'react';
import { MARKERS, TEMPO } from '../config/mappings';
import { isBuiltin, moodConfig } from '../config/moodSpace';
import { MARKER_TYPES, MOOD_NAMES } from '../model/types';
import { useStore } from '../state/store';
import { MoodSpace } from './MoodSpace';
import { CommitNumber } from './Transport';

export function Toolbar() {
  const markerTool = useStore((s) => s.markerTool);
  const moodTool = useStore((s) => s.moodTool);
  const slots = useStore((s) => s.moodSlots);
  const more = useRef<HTMLDivElement>(null);
  // "More" opens on hover (and on click, for keyboard and touch); a short delay lets the pointer cross the gap.
  const closeTimer = useRef(0);
  const openMore = () => {
    clearTimeout(closeTimer.current);
    if (!more.current?.matches(':popover-open')) more.current?.showPopover();
  };
  const closeMore = () => {
    closeTimer.current = window.setTimeout(() => more.current?.hidePopover(), 200);
  };
  const hover = { onMouseEnter: openMore, onMouseLeave: closeMore };
  const tempo = useStore((s) => s.settings.tempo);
  const sessionMoods = useStore((s) => s.customMoods);
  const doc = useStore((s) => s.history.present);
  // custom moods made this session plus any the project already uses (e.g. after opening a file)
  const customs = [...new Set([...sessionMoods, doc.defaultMood, ...doc.regions.map((r) => r.mood)])].filter(
    (m) => !isBuiltin(m),
  );
  const store = useStore.getState;

  // Chips = the 5 slots the user set (built-ins at first); every other mood is in "More", where it can be
  // dragged onto a chip to take its place.
  const hidden = [...MOOD_NAMES, ...customs].filter((m) => !slots.includes(m));
  const MIME = 'application/x-arc-mood';
  const dropOn = (i: number) => ({
    onDragOver: (e: React.DragEvent) => e.dataTransfer.types.includes(MIME) && e.preventDefault(),
    onDrop: (e: React.DragEvent) => store().setMoodSlot(i, e.dataTransfer.getData(MIME)),
  });
  const dragOut = (m: string) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => e.dataTransfer.setData(MIME, m),
  });
  const used = (m: string) => doc.defaultMood === m || doc.regions.some((r) => r.mood === m);

  const row = (m: string) => (
    <li key={m}>
      <button
        className="mm-pick"
        title={`${moodConfig(m).hint}. Drag onto a mood in the toolbar to put it there.`}
        {...dragOut(m)}
        onClick={() => { store().pickMood(m); more.current?.hidePopover(); }}
      >
        <span className="mm-dot" style={{ background: moodConfig(m).color }} />
        {moodConfig(m).label}
      </button>
      {!isBuiltin(m) && (
        <button
          className="mm-remove"
          disabled={used(m)}
          title={used(m) ? 'Used in the project' : `Remove ${moodConfig(m).label}`}
          aria-label={`Remove ${moodConfig(m).label}`}
          onClick={() => store().removeCustomMood(m)}
        >
          ×
        </button>
      )}
    </li>
  );

  return (
    <div className="toolbar">
      <div className="group">
        <span className="group-label">Marker</span>
        {MARKER_TYPES.map((t) => (
          <button
            key={t}
            className={`chip${markerTool === t ? ' active' : ''}`}
            style={{ ['--chip' as string]: MARKERS[t].color }}
            aria-pressed={markerTool === t}
            title={MARKERS[t].hint}
            onClick={() => store().set({ markerTool: t })}
          >
            {MARKERS[t].label}
          </button>
        ))}
      </div>

      <div className="group">
        <span className="group-label">Mood</span>
        {slots.map((m, i) => (
          <button
            key={m}
            {...dragOut(m)}
            {...dropOn(i)}
            className={`chip${moodTool === m ? ' active' : ''}`}
            style={{ ['--chip' as string]: moodConfig(m).color }}
            aria-pressed={moodTool === m}
            title={`${moodConfig(m).label}: ${moodConfig(m).hint}. Select, then drag in the intensity lane to paint. Drag onto another mood chip to swap them.`}
            onClick={() => store().pickMood(m)}
          >
            {moodConfig(m).label}
          </button>
        ))}
        {hidden.length > 0 && (
          <>
            <button
              className={`chip mood-more-btn${slots.includes(moodTool) ? '' : ' active'}`}
              style={slots.includes(moodTool) ? undefined : { ['--chip' as string]: moodConfig(moodTool).color }}
              title="All moods. Drag one onto a toolbar mood to replace it."
              aria-haspopup="true"
              onClick={openMore}
              {...hover}
            >
              More ▾
            </button>
            <div ref={more} id="mood-more" popover="auto" className="mood-more" {...hover}>
              <p className="mm-head">Drag onto a toolbar mood to replace it</p>
              <ul>{hidden.map(row)}</ul>
            </div>
          </>
        )}
        <MoodSpace customs={customs} />
      </div>

      <label className="group right field" title={`One tempo for the whole piece (${TEMPO.min}–${TEMPO.max} bpm). Moods never change it.`}>
        <span className="group-label">Tempo</span>
        <CommitNumber value={tempo} min={TEMPO.min} max={TEMPO.max} onCommit={(n) => store().setTempo(n)} />
        <span className="dim">bpm</span>
      </label>
    </div>
  );
}
