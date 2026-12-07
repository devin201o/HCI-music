import { useRef, useState } from 'react';
import { LAYERS } from '../../config/mappings';
import { simplify } from '../../model/curve';
import { addPoint, deletePoint, movePoint, replaceCurveRange } from '../../model/edits';
import { LAYER_NAMES, clamp, uid } from '../../model/types';
import { useDoc, useStore } from '../../state/store';
import { GhostButtons } from './GhostButtons';
import { MoodLayer } from './MoodLane';
import { TrajectoryLayer } from './TrajectoryLayer';
import type { LaneProps } from './drag';
import { drag } from './drag';
import { INTENSITY_H, INTENSITY_PAD as PAD, intensityY, valueAtY } from './geometry';

export function IntensityLane({ px, width }: LaneProps) {
  const doc = useDoc();
  const selection = useStore((s) => s.selection);
  const tool = useStore((s) => s.curveTool);
  const suggestions = useStore((s) => s.suggestions);
  const ref = useRef<SVGSVGElement>(null);
  /** Freehand stroke in progress: y for each x pixel the pointer has passed over. */
  const [stroke, setStroke] = useState<Map<number, number> | null>(null);
  const store = useStore.getState;

  const local = (ev: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: clamp(ev.clientX - r.left, 0, doc.duration * px), y: clamp(ev.clientY - r.top, PAD, INTENSITY_H - PAD) };
  };

  const dragPoint = (e: React.PointerEvent, id: string) => {
    drag(e, {
      move: (ev) => {
        const p = local(ev);
        store().edit((d) => movePoint(d, id, p.x / px, valueAtY(p.y)));
      },
      end: () => store().endGesture(),
    });
  };

  const draw = (e: React.PointerEvent) => {
    const buckets = new Map<number, number>();
    let last = local(e);
    buckets.set(Math.round(last.x), last.y);
    setStroke(new Map(buckets));
    drag(e, {
      move: (ev) => {
        const p = local(ev);
        // fill every pixel column between the last position and this one, so fast strokes leave no gaps
        const x0 = Math.round(last.x);
        const x1 = Math.round(p.x);
        const stepDir = x1 >= x0 ? 1 : -1;
        for (let x = x0; x !== x1 + stepDir; x += stepDir) {
          const u = x1 === x0 ? 1 : (x - x0) / (x1 - x0);
          buckets.set(x, last.y + (p.y - last.y) * u);
        }
        last = p;
        setStroke(new Map(buckets));
      },
      end: (_ev, moved) => {
        setStroke(null);
        if (!moved || buckets.size < 2) return;
        const raw = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([x, y]) => ({ x, y }));
        const reduced = simplify(raw, 2.5);
        store().edit((d) => replaceCurveRange(d, reduced.map((p) => ({ t: p.x / px, v: valueAtY(p.y) }))));
      },
    });
  };

  const onBackground = (e: React.PointerEvent) => {
    if (e.button !== 0 || tool === 'mood') return;
    if (tool === 'draw') {
      draw(e);
      return;
    }
    const p = local(e);
    const id = uid('p');
    store().beginGesture();
    if (!store().edit((d) => addPoint(d, p.x / px, valueAtY(p.y), id))) {
      store().endGesture();
      return;
    }
    store().set({ selection: { kind: 'point', id } });
    dragPoint(e, id);
  };

  const onPoint = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    store().set({ selection: { kind: 'point', id } });
    store().beginGesture();
    dragPoint(e, id);
  };

  const curve = doc.curve;
  const first = curve[0];
  const lastPt = curve[curve.length - 1];
  const linePts: [number, number][] = curve.length
    ? [[0, intensityY(first.v)], ...curve.map((p): [number, number] => [p.t * px, intensityY(p.v)]), [width, intensityY(lastPt.v)]]
    : [[0, intensityY(0.5)], [width, intensityY(0.5)]];
  const line = linePts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const area = `${line} L${width} ${intensityY(0)} L0 ${intensityY(0)} Z`;

  const ghosts = suggestions.filter((s) => s.kind === 'point');
  const ghostLine = ghosts.map((s, i) => `${i ? 'L' : 'M'}${(s.t * px).toFixed(1)} ${intensityY(s.v).toFixed(1)}`).join(' ');
  const strokePath = stroke
    ? [...stroke.entries()].sort((a, b) => a[0] - b[0]).map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y.toFixed(1)}`).join(' ')
    : '';

  return (
    <svg
      ref={ref}
      className={`lane intensity-lane tool-${tool}`}
      width={width}
      height={INTENSITY_H}
      onPointerDown={onBackground}
    >
      {doc.moodTrajectory && <TrajectoryLayer px={px} width={width} trajectory={doc.moodTrajectory} behindIntensity />}
      <MoodLayer px={px} width={width} height={INTENSITY_H} active={tool === 'mood'} />
      {LAYER_NAMES.filter((l) => LAYERS[l].threshold > 0).map((l) => (
        <line key={l} className="threshold" x1={0} x2={width} y1={intensityY(LAYERS[l].threshold)} y2={intensityY(LAYERS[l].threshold)} />
      ))}
      <path className="curve-area" d={area} />
      <path className="curve-line" d={line} />

      {ghosts.length > 0 && (
        <g className="ghost">
          <path className="ghost-line" d={ghostLine} />
          {ghosts.map((s) => {
            const x = clamp(s.t * px, 8, width - 8);
            const y = intensityY(s.v);
            const above = y > 40;
            return (
              <g key={s.id}>
                <circle className="ghost-point" cx={s.t * px} cy={y} r={5} />
                <text x={x} y={above ? y - 24 : y + 34} textAnchor={x < 50 ? 'start' : x > width - 50 ? 'end' : 'middle'}>
                  {s.reason}
                </text>
                <GhostButtons id={s.id} x={clamp(x, 18, width - 18)} y={above ? y - 13 : y + 15} />
              </g>
            );
          })}
        </g>
      )}

      {curve.map((p) => (
        <circle
          key={p.id}
          className={`curve-point${selection?.kind === 'point' && selection.id === p.id ? ' selected' : ''}`}
          cx={p.t * px}
          cy={intensityY(p.v)}
          r={5.5}
          onPointerDown={(e) => onPoint(e, p.id)}
          onDoubleClick={(e) => {
            e.stopPropagation();
            store().edit((d) => deletePoint(d, p.id));
          }}
        >
          <title>{`Intensity ${p.v.toFixed(2)}. Drag to move, double-click to delete.`}</title>
        </circle>
      ))}
      {stroke && <path className="stroke-preview" d={strokePath} />}
    </svg>
  );
}
