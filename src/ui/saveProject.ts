import { serializeProject } from '../model/project';
import { useStore } from '../state/store';

/** Download the project as a JSON file. The video is not included, only its file name. */
export function saveProject(): void {
  const s = useStore.getState();
  const text = serializeProject(s.history.present, s.settings, s.video?.name ?? s.expectedVideoName);
  const base = (s.video?.name ?? s.expectedVideoName ?? 'untitled').replace(/\.[^.]+$/, '');
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${base}.arcscore.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
