import { create } from 'zustand';
import { useStore } from '../state/store';
import { audioDiagnostics } from './instruments';
import { Player } from './player';

/** The one player. It reads the live document every tick, so edits are heard without any wiring. */
export const player = new Player(() => {
  const s = useStore.getState();
  return { doc: s.history.present, settings: s.settings };
});

/** Playhead position, kept apart from the main store so that only the playhead re-renders each frame. */
export const usePlayhead = create<{ time: number; playing: boolean }>(() => ({ time: 0, playing: false }));
player.subscribe((time, playing) => usePlayhead.setState({ time, playing }));

// The player and the store are singletons with timers and audio nodes. Hot-swapping
// them would leave two of each running, so a change here reloads the page instead.
if (import.meta.hot) import.meta.hot.dispose(() => window.location.reload());

if (import.meta.env.DEV) {
  // Handy in the console, and used to check signal levels without ears.
  (window as unknown as Record<string, unknown>).__arc = { player, store: useStore, audioDiagnostics };
}
