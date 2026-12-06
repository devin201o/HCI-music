import { player } from '../audio/instance';
import { fixedMode } from '../config/wizard';
import { useStore } from '../state/store';
import { auditRevise } from './reviseAuditClient';

/** Opens the browser's file picker and loads the chosen clip as the project's video. */
export function pickVideo() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = fixedMode ? 'video/mp4,.mp4' : 'video/*';
  auditRevise('video.picker_open', { accept: input.accept });
  input.oncancel = () => auditRevise('video.picker_cancel');
  input.onchange = () => {
    const file = input.files?.[0];
    if (!file) return;
    auditRevise('video.selected', { name: file.name, size: file.size, type: file.type, lastModified: file.lastModified });
    player.pause();
    useStore.getState().setVideo({ url: URL.createObjectURL(file), name: file.name });
  };
  input.click();
}
