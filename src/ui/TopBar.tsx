import AddIcon from '@mui/icons-material/Add';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import RedoIcon from '@mui/icons-material/Redo';
import SaveIcon from '@mui/icons-material/Save';
import UndoIcon from '@mui/icons-material/Undo';
import { useRef } from 'react';
import { player } from '../audio/instance';
import { parseProject } from '../model/project';
import { useStore } from '../state/store';
import { saveProject } from './saveProject';
import { TrajectoryImport } from './TrajectoryImport';

/** Slim application bar across the top: project file actions and undo/redo. */
export function TopBar() {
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

  const onNew = () => {
    if (window.confirm('Start a new blank project? Unsaved changes will be lost.')) {
      player.pause();
      player.seek(0);
      store().newProject();
    }
  };

  return (
    <div className="topbar" role="toolbar" aria-label="Project">
      <span className="topbar-brand">Arc Score</span>
      <div className="topbar-group">
        <button className="topbar-btn" onClick={onNew} title="Start a new blank project">
          <span className="topbar-icon"><AddIcon fontSize="inherit" /></span>New
        </button>
        <button className="topbar-btn" onClick={() => fileInput.current?.click()} title="Open a project JSON file">
          <span className="topbar-icon"><FolderOpenIcon fontSize="inherit" /></span>Open
        </button>
        <button className="topbar-btn" onClick={saveProject} title="Save the project as a JSON file (Ctrl+S)">
          <span className="topbar-icon"><SaveIcon fontSize="inherit" /></span>Save
        </button>
        <TrajectoryImport />
        <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={onLoad} />
      </div>
      <div className="topbar-sep" />
      <div className="topbar-group">
        <button className="topbar-btn" disabled={!canUndo} onClick={() => store().undo()} title="Undo (Ctrl+Z)">
          <span className="topbar-icon"><UndoIcon fontSize="inherit" /></span>Undo
        </button>
        <button className="topbar-btn" disabled={!canRedo} onClick={() => store().redo()} title="Redo (Ctrl+Shift+Z)">
          <span className="topbar-icon"><RedoIcon fontSize="inherit" /></span>Redo
        </button>
      </div>
    </div>
  );
}
