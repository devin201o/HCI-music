import { player } from '../audio/instance';
import { fixedMode, reviseMode } from '../config/wizard';
import { useStore } from '../state/store';
import { auditRevise } from './reviseAuditClient';

export function loadVideo(file: File, source: 'picker' | 'drop') {
  const store = useStore.getState();
  if (!file.type.startsWith('video/') && !/\.(mp4|m4v|webm|mov|ogv|mkv|avi)$/i.test(file.name)) {
    store.notify('Choose a video file, such as an MP4 or WebM.');
    return;
  }
  auditRevise('video.selected', { source, name: file.name, size: file.size, type: file.type, lastModified: file.lastModified });
  player.pause();
  store.setVideo({ url: URL.createObjectURL(file), name: file.name, ...(reviseMode && { file }) });
}

/** Opens the browser's file picker and loads the chosen clip as the project's video. */
export function pickVideo() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = fixedMode ? 'video/mp4,.mp4' : 'video/*';
  auditRevise('video.picker_open', { accept: input.accept });
  input.oncancel = () => auditRevise('video.picker_cancel');
  input.onchange = () => {
    const file = input.files?.[0];
    if (file) loadVideo(file, 'picker');
  };
  input.click();
}
