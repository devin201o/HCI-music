import { useRef } from 'react';
import { MARKERS } from '../../config/mappings';
import { addMarker, deleteMarker, moveMarker, setMarkerLength } from '../../model/edits';
import type { Marker } from '../../model/types';
import { clamp, uid } from '../../model/types';
import { useDoc, useStore } from '../../state/store';
import { GhostButtons } from './GhostButtons';
import type { LaneProps } from './drag';
import { drag } from './drag';
import { MARKER_H } from './geometry';

export function MarkerLane({ px, width }: LaneProps) {
  const doc = useDoc();
  const selection = useStore((s) => s.selection);
  const suggestions = useStore((s) => s.suggestions);
  const ref = useRef<SVGSVGElement>(null);
  const store = useStore.getState;

  const timeAt = (clientX: number) =>
    clamp((clientX - ref.current!.getBoundingClientRect().left) / px, 0, doc.duration);

  const dragMarker = (e: React.PointerEvent, id: string, grab: number) => {
    drag(e, {
      move: (ev) => store().edit((d) => moveMarker(d, id, timeAt(ev.clientX) - grab)),
      end: () => store().endGesture(),
    });
  };

  const onBackground = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const id = uid('m');
    const t = timeAt(e.clientX);
    store().beginGesture();
    if (!store().edit((d) => addMarker(d, store().markerTool, t, id))) {
      store().endGesture();
      return;
    }
    store().set({ selection: { kind: 'marker', id } });
    dragMarker(e, id, 0);
  };

  const onMarker = (e: React.PointerEvent, m: Marker) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    store().set({ selection: { kind: 'marker', id: m.id } });
    store().beginGesture();
    dragMarker(e, m.id, timeAt(e.clientX) - m.t);
  };

  const onResize = (e: React.PointerEvent, m: Marker) => {
    e.stopPropagation();
    store().set({ selection: { kind: 'marker', id: m.id } });
    store().beginGesture();
    drag(e, {
      move: (ev) => store().edit((d) => setMarkerLength(d, m.id, timeAt(ev.clientX) - m.t)),
      end: () => store().endGesture(),
    });
  };

  const remove = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    store().edit((d) => deleteMarker(d, id));
  };

  return (
    <svg ref={ref} className="lane marker-lane" width={width} height={MARKER_H} onPointerDown={onBackground}>
      {suggestions.map((s) => {
        if (s.kind !== 'marker') return null;
        const x = s.t * px;
        return (
          <g key={s.id} className="ghost">
            <line x1={x} x2={x} y1={0} y2={MARKER_H} stroke={MARKERS.transition.color} />
            <text x={x + 5} y={12}>{s.reason}</text>
            <GhostButtons id={s.id} x={x + 15} y={30} />
          </g>
        );
      })}
      {doc.markers.map((m) => {
        const x = m.t * px;
        const cfg = MARKERS[m.type];
        const selected = selection?.kind === 'marker' && selection.id === m.id;
        const cls = `marker ${m.type}${selected ? ' selected' : ''}`;
        const common = {
          onPointerDown: (e: React.PointerEvent) => onMarker(e, m),
          onDoubleClick: (e: React.MouseEvent) => remove(e, m.id),
        };
        if (m.type === 'silence') {
          const w = Math.max(6, (m.length ?? 0) * px);
          return (
            <g key={m.id} className={cls} {...common}>
              <title>{`Silence, ${(m.length ?? 0).toFixed(1)} s: ${cfg.hint}`}</title>
              <rect x={x} y={8} width={w} height={MARKER_H - 16} rx={3} fill={cfg.color} />
              {w > 46 && <text x={x + 6} y={MARKER_H / 2 + 4}>silence</text>}
              <rect
                className="resize-handle"
                x={x + w - 6}
                y={8}
                width={8}
                height={MARKER_H - 16}
                onPointerDown={(e) => onResize(e, m)}
              />
            </g>
          );
        }
        return (
          <g key={m.id} className={cls} {...common}>
            <title>{`${cfg.label}: ${cfg.hint}`}</title>
            <rect x={x - 7} y={0} width={14} height={MARKER_H} fill="transparent" />
            <line x1={x} x2={x} y1={m.type === 'accent' ? 16 : 4} y2={MARKER_H} stroke={cfg.color} />
            {m.type === 'accent' ? (
              <path d={`M${x} 6 L${x + 8} 16 L${x} 26 L${x - 8} 16 Z`} fill={cfg.color} />
            ) : (
              <path d={`M${x - 14} 8 L${x - 4} 16 L${x - 14} 24 M${x - 8} 8 L${x + 2} 16 L${x - 8} 24`} stroke={cfg.color} fill="none" />
            )}
          </g>
        );
      })}
    </svg>
  );
}
