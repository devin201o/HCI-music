import { useStore } from '../../state/store';

/** Accept / dismiss buttons drawn next to a ghost suggestion inside an SVG lane. */
export function GhostButtons({ id, x, y }: { id: string; x: number; y: number }) {
  const stop = (e: React.PointerEvent) => e.stopPropagation();
  return (
    <g className="ghost-buttons">
      <g
        className="ghost-btn accept"
        transform={`translate(${x - 9}, ${y})`}
        onPointerDown={stop}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={() => useStore.getState().acceptSuggestion(id)}
      >
        <title>Accept this suggestion</title>
        <circle r={7.5} />
        <path d="M-3.5 0 L-1 2.8 L3.8 -2.8" />
      </g>
      <g
        className="ghost-btn dismiss"
        transform={`translate(${x + 9}, ${y})`}
        onPointerDown={stop}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={() => useStore.getState().dismissSuggestion(id)}
      >
        <title>Dismiss this suggestion</title>
        <circle r={7.5} />
        <path d="M-3 -3 L3 3 M3 -3 L-3 3" />
      </g>
    </g>
  );
}
