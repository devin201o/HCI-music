import { create } from 'zustand';
import { fixedMode } from '../config/wizard';
import { useStore } from '../state/store';
import { audioDiagnostics } from './instruments';
import { Player } from './player';
import { FixedPlayer } from './fixedPlayer';

export const fixedPlayer = fixedMode ? new FixedPlayer() : null;
/** Only one player is active: the demo never runs the procedural scheduler. */
export const player = fixedPlayer ?? new Player(() => {
  const s = useStore.getState();
  return { doc: s.history.present, settings: s.settings };
});

/** Playhead position, kept apart from the main store so that only the playhead re-renders each frame. */
export const usePlayhead = create<{ time: number; playing: boolean }>(() => ({ time: 0, playing: false }));
player.subscribe((time, playing) => usePlayhead.setState({ time, playing }));
if (fixedPlayer) {
  fixedPlayer.setVolume(useStore.getState().settings.volume);
  useStore.subscribe((s, prev) => {
    if (s.settings.volume !== prev.settings.volume) fixedPlayer.setVolume(s.settings.volume);
  });
}

// The player and the store are singletons with timers and audio nodes. Hot-swapping
// them would leave two of each running, so a change here reloads the page instead.
if (import.meta.hot) import.meta.hot.dispose(() => window.location.reload());

if (import.meta.env.DEV) {
  // Handy in the console, and used to check signal levels without ears.
  (window as unknown as Record<string, unknown>).__arc = { player, store: useStore, audioDiagnostics };
}
