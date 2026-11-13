import type React from 'react';

interface DragHandlers {
  move?: (ev: PointerEvent) => void;
  /** moved is false for a plain click (pointer travelled less than a few pixels). */
  end?: (ev: PointerEvent, moved: boolean) => void;
}

/** Follow the pointer from a pointerdown until release, wherever it goes on the page. */
export function drag(e: React.PointerEvent, handlers: DragHandlers): void {
  e.preventDefault();
  const x0 = e.clientX;
  const y0 = e.clientY;
  let moved = false;
  const onMove = (ev: PointerEvent) => {
    if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return;
    moved = true;
    handlers.move?.(ev);
  };
  const onUp = (ev: PointerEvent) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    handlers.end?.(ev, moved);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

export function formatTime(t: number): string {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${rest < 10 ? '0' : ''}${rest.toFixed(1)}`;
}

export interface LaneProps {
  /** Pixels per second. */
  px: number;
  width: number;
}
