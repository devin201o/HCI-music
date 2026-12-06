import { useEffect, useState } from 'react';
import { player } from '../audio/instance';
import { LAYERS } from '../config/mappings';
import { deleteMarker, deletePoint, deleteRegion } from '../model/edits';
import { useStore } from '../state/store';
import { SuggestionsBar } from './SuggestionsBar';
import { ToolRail } from './ToolRail';
import { TopBar } from './TopBar';
import { Toolbar } from './Toolbar';
import { saveProject } from './saveProject';
import { VideoPane } from './VideoPane';
import { Timeline } from './timeline/Timeline';

export function Notice() {
  const notice = useStore((s) => s.notice);
  const [visibleId, setVisibleId] = useState(0);
  useEffect(() => {
    if (!notice) return;
    setVisibleId(notice.id);
    const timer = setTimeout(() => setVisibleId(0), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice || visibleId !== notice.id) return null;
  return <div className="notice" role="status">{notice.text}</div>;
}

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      const store = useStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if (mod && key === 'y') {
        e.preventDefault();
        store.redo();
      } else if (mod && key === 's') {
        e.preventDefault();
        saveProject();
      } else if (typing) {
        return;
      } else if (e.code === 'Space') {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur?.();
        player.toggle();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        const sel = store.selection;
        if (!sel) return;
        e.preventDefault();
        const ok = store.edit((d) =>
          sel.kind === 'point' ? deletePoint(d, sel.id) : sel.kind === 'marker' ? deleteMarker(d, sel.id) : deleteRegion(d, sel.id),
        );
        if (ok) store.set({ selection: null });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export function App() {
  useKeyboard();
  return (
    <div className="app">
      <TopBar />
      <header className="top">
        <p className="tagline">
          Shape the emotional arc; the music follows. Higher curve = more layers:{' '}
          <span className="ladder">
            pads → bass ({LAYERS.bass.threshold}) → melody ({LAYERS.melody.threshold}) → rhythm ({LAYERS.rhythm.threshold}) → details (
            {LAYERS.details.threshold})
          </span>
        </p>
      </header>
      <div className="workspace">
        <ToolRail />
        <main className="main">
          <section className="stage">
            <VideoPane />
          </section>
          <SuggestionsBar />
          <Toolbar />
          <Timeline />
        </main>
      </div>
      <footer className="help">
        <b>Space</b> play/pause · <b>Click</b> a lane to add · <b>Drag</b> to move or paint · <b>Double-click</b> or <b>Delete</b> to
        remove · <b>Ctrl+Z</b> / <b>Ctrl+Shift+Z</b> undo/redo · <b>Ctrl+wheel</b> zoom
      </footer>
      <Notice />
    </div>
  );
}
