import { player } from '../audio/instance';
import { useStore } from '../state/store';

/** Opens the browser's file picker and loads the chosen clip as the project's video. */
export function pickVideo() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'video/*';
  input.onchange = () => {
    const file = input.files?.[0];
    if (!file) return;
    player.pause();
    useStore.getState().setVideo({ url: URL.createObjectURL(file), name: file.name });
  };
  input.click();
}
