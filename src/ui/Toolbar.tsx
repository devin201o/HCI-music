import { useRef } from 'react';
import { player } from '../audio/instance';
import { MARKERS } from '../config/mappings';
import { isBuiltin, moodConfig } from '../config/moodSpace';
import { MoodSpace } from './MoodSpace';
import { parseProject } from '../model/project';
import { MARKER_TYPES, MOOD_NAMES } from '../model/types';
import { useStore } from '../state/store';
import { saveProject } from './saveProject';

export function Toolbar() {
  const markerTool = useStore((s) => s.markerTool);
  const curveTool = useStore((s) => s.curveTool);
  const moodTool = useStore((s) => s.moodTool);
  const zoom = useStore((s) => s.zoom);
  const sessionMoods = useStore((s) => s.customMoods);
  const doc = useStore((s) => s.history.present);
  // custom moods made this session plus any the project already uses (e.g. after opening a file)
  const customs = [...new Set([...sessionMoods, doc.defaultMood, ...doc.regions.map((r) => r.mood)])].filter(
    (m) => !isBuiltin(m),
  );
  const canUndo = useStore((s) => s.history.past.length > 0);
  const canRedo = useStore((s) => s.history.future.length > 0);
  const fileInput = useRef<HTMLInputElement>(null);
  const store = useStore.getState;

  const onLoad = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const project = parseProject(await file.text());
      player.pause();
      player.seek(0);
      store().loadProject(project);
      store().notify(
        project.videoName ? `Project loaded. Re-select the video "${project.videoName}" to continue with it.` : 'Project loaded.',
      );
    } catch (err) {
      store().notify(err instanceof Error ? err.message : 'Could not load that file.');
    }
  };

  return (
    <div className="toolbar">
      <div className="group">
        <button disabled={!canUndo} onClick={() => store().undo()} title="Undo (Ctrl+Z)">↶ Undo</button>
        <button disabled={!canRedo} onClick={() => store().redo()} title="Redo (Ctrl+Shift+Z)">↷ Redo</button>
      </div>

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
        <span className="group-label">Curve</span>
        <button
          className={`chip${curveTool === 'edit' ? ' active' : ''}`}
          aria-pressed={curveTool === 'edit'}
          title="Click to add a point, drag to move, double-click to delete"
          onClick={() => store().set({ curveTool: 'edit' })}
        >
          Points
        </button>
        <button
          className={`chip${curveTool === 'draw' ? ' active' : ''}`}
          aria-pressed={curveTool === 'draw'}
          title="Draw the curve freehand; the stroke is simplified into points"
          onClick={() => store().set({ curveTool: 'draw' })}
        >
          ✎ Draw
        </button>
      </div>

      <div className="group">
        <span className="group-label">Mood</span>
        {[...MOOD_NAMES, ...customs].map((m) => (
          <button
            key={m}
            className={`chip${moodTool === m ? ' active' : ''}`}
            style={{ ['--chip' as string]: moodConfig(m).color }}
            aria-pressed={moodTool === m}
            title={`${moodConfig(m).label}: ${moodConfig(m).hint}. Drag in the mood lane to paint.`}
            onClick={() => store().set({ moodTool: m })}
          >
            {moodConfig(m).label}
          </button>
        ))}
        <MoodSpace customs={customs} />
      </div>

      <div className="group">
        <span className="group-label">Zoom</span>
        <input
          type="range"
          min={1}
          max={24}
          step={0.1}
          value={zoom}
          title="Zoom (or Ctrl + mouse wheel over the timeline)"
          onChange={(e) => store().set({ zoom: Number(e.target.value) })}
        />
        <button onClick={() => store().set({ zoom: 1 })} title="Fit the whole timeline">Fit</button>
      </div>

      <div className="group right">
        <button
          onClick={() => {
            if (window.confirm('Start a new blank project? Unsaved changes will be lost.')) {
              player.pause();
              player.seek(0);
              store().newProject();
            }
          }}
        >
          New
        </button>
        <button onClick={saveProject} title="Save the project as a JSON file (Ctrl+S)">Save</button>
        <button onClick={() => fileInput.current?.click()} title="Load a project JSON file">Open</button>
        <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={onLoad} />
      </div>
    </div>
  );
}
