import { MARKERS, MOODS, TEMPO } from '../config/mappings';
import { MARKER_TYPES, MOOD_NAMES } from '../model/types';
import { useStore } from '../state/store';
import { CommitNumber } from './Transport';

export function Toolbar() {
  const markerTool = useStore((s) => s.markerTool);
  const moodTool = useStore((s) => s.moodTool);
  const tempo = useStore((s) => s.settings.tempo);
  const store = useStore.getState;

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
        {MOOD_NAMES.map((m) => (
          <button
            key={m}
            className={`chip${moodTool === m ? ' active' : ''}`}
            style={{ ['--chip' as string]: MOODS[m].color }}
            aria-pressed={moodTool === m}
            title={`${MOODS[m].label}: ${MOODS[m].hint}. Select, then drag in the intensity lane to paint.`}
            onClick={() => store().set({ moodTool: m, curveTool: 'mood' })}
          >
            {MOODS[m].label}
          </button>
        ))}
      </div>

      <label className="group right field" title={`One tempo for the whole piece (${TEMPO.min}–${TEMPO.max} bpm). Moods never change it.`}>
        <span className="group-label">Tempo</span>
        <CommitNumber value={tempo} min={TEMPO.min} max={TEMPO.max} onCommit={(n) => store().setTempo(n)} />
        <span className="dim">bpm</span>
      </label>
    </div>
  );
}
