import { useRef, useState } from 'react';
import { moodConfig } from '../../config/moodSpace';
import { deleteRegion, paintRegion, resizeRegion } from '../../model/edits';
import type { MoodRegion } from '../../model/types';
import { clamp } from '../../model/types';
import { useDoc, useStore } from '../../state/store';
import type { LaneProps } from './drag';
import { drag } from './drag';

/**
 * Mood regions drawn as the background of the intensity lane (rendered inside its SVG).
 * Only interactive while the "Paint mood" tool is active; otherwise clicks fall through to the curve.
 */
export function MoodLayer({ px, width, height, active }: LaneProps & { height: number; active: boolean }) {
  const doc = useDoc();
  const selection = useStore((s) => s.selection);
  const moodTool = useStore((s) => s.moodTool);
  const ref = useRef<SVGRectElement>(null);
  const [paint, setPaint] = useState<{ a: number; b: number } | null>(null);
  const store = useStore.getState;

  const timeAt = (clientX: number) =>
    clamp((clientX - ref.current!.getBoundingClientRect().left) / px, 0, doc.duration);

  /** Drag paints the selected mood; a plain click on a region selects it. */
  const onDown = (e: React.PointerEvent, region: MoodRegion | null) => {
    if (e.button !== 0 || !active) return;
    e.stopPropagation();
    const a = timeAt(e.clientX);
    drag(e, {
      move: (ev) => setPaint({ a, b: timeAt(ev.clientX) }),
      end: (ev, moved) => {
        setPaint(null);
        if (moved) store().edit((d) => paintRegion(d, a, timeAt(ev.clientX), store().moodTool));
        else store().set({ selection: region ? { kind: 'region', id: region.id } : null });
      },
    });
  };

  const onEdge = (e: React.PointerEvent, r: MoodRegion, edge: 'start' | 'end') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    store().set({ selection: { kind: 'region', id: r.id } });
    store().beginGesture();
    drag(e, {
      move: (ev) => store().edit((d) => resizeRegion(d, r.id, edge, timeAt(ev.clientX))),
      end: () => store().endGesture(),
    });
  };

  const def = moodConfig(doc.defaultMood);
  const labelY = height - 7;
  return (
    <g className={`mood-layer${active ? ' active' : ''}`}>
      <defs>
        <pattern id="mood-default" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="8" height="8" fill={def.color} opacity="0.06" />
          <line x1="0" y1="0" x2="0" y2="8" stroke={def.color} strokeWidth="3" opacity="0.12" />
        </pattern>
      </defs>
      <rect ref={ref} className="mood-bg" x={0} y={0} width={width} height={height} fill="url(#mood-default)" onPointerDown={(e) => onDown(e, null)} />
      {doc.regions.length === 0 && (
        <text className="lane-hint mood-hint" x={8} y={labelY}>
          Mood: {def.label} by default. Pick a mood in the toolbar, then drag here to paint it.
        </text>
      )}
      {doc.regions.map((r) => {
        const x = r.start * px;
        const w = (r.end - r.start) * px;
        const cfg = moodConfig(r.mood);
        const selected = selection?.kind === 'region' && selection.id === r.id;
        return (
          <g key={r.id} className={`mood-region${selected ? ' selected' : ''}`}>
            <title>{`${cfg.label}: ${cfg.hint}. In Paint mood: drag edges to resize, double-click to delete.`}</title>
            <rect
              className="mood-fill"
              x={x}
              y={0}
              width={Math.max(2, w)}
              height={height}
              fill={cfg.color}
              onPointerDown={(e) => onDown(e, r)}
              onDoubleClick={(e) => {
                if (!active) return;
                e.stopPropagation();
                store().edit((d) => deleteRegion(d, r.id));
              }}
            />
            {w > 50 && (
              <text className="mood-label" x={x + 7} y={labelY} fill={cfg.color}>
                {cfg.label}
              </text>
            )}
            {active && (
              <>
                <rect className="resize-handle" x={x - 1} y={0} width={7} height={height} onPointerDown={(e) => onEdge(e, r, 'start')} />
                <rect className="resize-handle" x={x + w - 6} y={0} width={7} height={height} onPointerDown={(e) => onEdge(e, r, 'end')} />
              </>
            )}
          </g>
        );
      })}
      {paint && (
        <rect
          className="paint-preview"
          x={Math.min(paint.a, paint.b) * px}
          y={0}
          width={Math.abs(paint.b - paint.a) * px}
          height={height}
          fill={moodConfig(moodTool).color}
        />
      )}
    </g>
  );
}
