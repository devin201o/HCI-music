import { useRef, useState } from 'react';
import { moodConfig } from '../../config/moodSpace';
import { deleteRegion, paintRegion, resizeRegion } from '../../model/edits';
import type { MoodRegion } from '../../model/types';
import { clamp } from '../../model/types';
import { useDoc, useStore } from '../../state/store';
import type { LaneProps } from './drag';
import { drag } from './drag';
import { MOOD_H } from './geometry';

export function MoodLane({ px, width }: LaneProps) {
  const doc = useDoc();
  const selection = useStore((s) => s.selection);
  const moodTool = useStore((s) => s.moodTool);
  const ref = useRef<SVGSVGElement>(null);
  const [paint, setPaint] = useState<{ a: number; b: number } | null>(null);
  const store = useStore.getState;

  const timeAt = (clientX: number) =>
    clamp((clientX - ref.current!.getBoundingClientRect().left) / px, 0, doc.duration);

  /** Drag paints the selected mood; a plain click on a region selects it. */
  const onDown = (e: React.PointerEvent, region: MoodRegion | null) => {
    if (e.button !== 0) return;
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
  return (
    <svg ref={ref} className="lane mood-lane" width={width} height={MOOD_H} onPointerDown={(e) => onDown(e, null)}>
      <defs>
        <pattern id="mood-default" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="8" height="8" fill={def.color} opacity="0.12" />
          <line x1="0" y1="0" x2="0" y2="8" stroke={def.color} strokeWidth="3" opacity="0.28" />
        </pattern>
      </defs>
      <rect x={0} y={3} width={width} height={MOOD_H - 6} fill="url(#mood-default)" />
      {doc.regions.length === 0 && (
        <text className="lane-hint" x={8} y={MOOD_H / 2 + 4}>
          {def.label} by default. Pick a mood above and drag here to paint it.
        </text>
      )}
      {doc.regions.map((r) => {
        const x = r.start * px;
        const w = (r.end - r.start) * px;
        const cfg = moodConfig(r.mood);
        const selected = selection?.kind === 'region' && selection.id === r.id;
        return (
          <g key={r.id} className={`region${selected ? ' selected' : ''}`}>
            <title>{`${cfg.label}: ${cfg.hint}. Drag edges to resize, double-click to delete.`}</title>
            <rect
              x={x}
              y={3}
              width={Math.max(2, w)}
              height={MOOD_H - 6}
              rx={3}
              fill={cfg.color}
              onPointerDown={(e) => onDown(e, r)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                store().edit((d) => deleteRegion(d, r.id));
              }}
            />
            {w > 50 && <text x={x + 9} y={MOOD_H / 2 + 4}>{cfg.label}</text>}
            <rect className="resize-handle" x={x - 1} y={3} width={7} height={MOOD_H - 6} onPointerDown={(e) => onEdge(e, r, 'start')} />
            <rect className="resize-handle" x={x + w - 6} y={3} width={7} height={MOOD_H - 6} onPointerDown={(e) => onEdge(e, r, 'end')} />
          </g>
        );
      })}
      {paint && (
        <rect
          className="paint-preview"
          x={Math.min(paint.a, paint.b) * px}
          y={3}
          width={Math.abs(paint.b - paint.a) * px}
          height={MOOD_H - 6}
          rx={3}
          fill={moodConfig(moodTool).color}
        />
      )}
    </svg>
  );
}
