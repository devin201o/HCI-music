/** Snapshot undo/redo. Documents are immutable, so a snapshot is just a reference. */
export interface History<T> {
  past: T[];
  present: T;
  future: T[];
}

const LIMIT = 200;

export function initHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] };
}

/** Record a new state. `from` is the state to return to on undo (defaults to the current one). */
export function commit<T>(h: History<T>, next: T, from: T = h.present): History<T> {
  if (next === from) return h.present === next ? h : { ...h, present: next };
  return { past: [...h.past, from].slice(-LIMIT), present: next, future: [] };
}

export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return h;
  return {
    past: h.past.slice(0, -1),
    present: h.past[h.past.length - 1],
    future: [h.present, ...h.future],
  };
}

export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) };
}
