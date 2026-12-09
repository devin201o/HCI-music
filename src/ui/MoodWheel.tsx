import type { ReactNode } from 'react';
import { moodConfig, moodPoint } from '../config/moodSpace';
import type { MoodPoint } from '../config/moodSpace';
import { MOOD_NAMES, type BuiltinMood, type Mood } from '../model/types';
import { fromWheel, toWheel } from './moodWheelGeometry';
import { wheelBackground, wheelColor } from './moodPalette';

type Plane = Pick<MoodPoint, 'v' | 'a'>;
export type WheelTrailSegment = { id: number; from: Plane; to: Plane };

const HINT = 'Right is more positive; up is more energetic. Move toward the rim for a less neutral mood.';

export function MoodWheel({ point, preview, anchors = MOOD_NAMES, customs = [], trail, onChange, hintAsTooltip, below }: {
  point: Plane;
  /** A suggested point, drawn as a dashed ring until the user accepts it. */
  preview?: Plane;
  anchors?: readonly BuiltinMood[];
  customs?: Mood[];
  trail?: readonly WheelTrailSegment[];
  hintAsTooltip?: boolean;
  /** Content between the wheel and its sliders. */
  below?: ReactNode;
  onChange?: (plane: Plane, source: 'wheel' | 'valence slider' | 'arousal slider') => void;
}) {
  const selected = toWheel(point.v, point.a);
  const ghost = preview && toWheel(preview.v, preview.a);
  const place = (event: React.PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onChange?.(fromWheel(2 * (event.clientX - box.left) / box.width - 1, 2 * (event.clientY - box.top) / box.height - 1), 'wheel');
  };

  const wheel = (
      <svg
        viewBox="-100 -100 200 200"
        className={onChange ? 'ms-wheel with-axis-labels' : 'ms-wheel'}
        style={{ background: wheelBackground }}
        role="img"
        aria-label={onChange ? 'Mood wheel: valence increases to the right, arousal increases upwards. Use the coordinate sliders below to adjust.' : 'Live mood wheel'}
        onPointerDown={onChange ? (e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          place(e);
        } : undefined}
        onPointerMove={onChange ? (e) => e.currentTarget.hasPointerCapture(e.pointerId) && place(e) : undefined}
      >
        {hintAsTooltip && <title>{HINT}</title>}
        <g aria-hidden="true" pointerEvents="none">
          <path d="M-100 0H100 M0 -100V100" className="ms-axis" />
          {onChange && <>
            <text x={94} y={-7} textAnchor="end" className="ms-axis-label">Valence →</text>
            <text x={0} y={-107} textAnchor="middle" className="ms-axis-label arousal">↑ Arousal</text>
          </>}
        </g>
        {trail && <g className="ms-live-trail" aria-hidden="true" pointerEvents="none">
          {trail.map(({ id, from, to }) => {
            const start = toWheel(from.v, from.a), end = toWheel(to.v, to.a);
            return <line key={id} x1={start.x * 100} y1={start.y * 100} x2={end.x * 100} y2={end.y * 100} />;
          })}
        </g>}
        {[...anchors, ...customs].map((m) => {
          const p = moodPoint(m);
          const { x, y } = toWheel(p.v, p.a);
          const cfg = moodConfig(m);
          return (
            <g key={m} transform={`translate(${x * 100} ${y * 100})`}>
              <circle r={2.8} fill={cfg.color} stroke="#242430" strokeWidth={0.8} />
              {onChange && <text x={x > 0 ? -4 : 4} y={3} textAnchor={x > 0 ? 'end' : 'start'} className="ms-label">{cfg.label}</text>}
            </g>
          );
        })}
        <g transform={`translate(${100 * selected.x} ${100 * selected.y})`} fill="none">
          <circle r={5} stroke="#161823" strokeWidth={3} />
          <circle r={5} stroke="white" strokeWidth={1.5} fill={onChange ? 'none' : wheelColor(point.v, point.a)} />
        </g>
        {ghost && <g transform={`translate(${100 * ghost.x} ${100 * ghost.y})`} className="ms-preview" aria-hidden="true" pointerEvents="none">
          <circle r={7} stroke="#161823" strokeWidth={3} fill="none" />
          <circle r={7} stroke="white" strokeWidth={1.5} strokeDasharray="3 2.5" fill={wheelColor(preview.v, preview.a)} />
        </g>}
      </svg>
  );

  return (
    <>
      {onChange && !hintAsTooltip && <p className="ms-note">{HINT}</p>}
      {wheel}
      {below}
      {onChange && (['v', 'a'] as const).map((axis) => (
        <label className="ms-coordinate" key={axis}>
          <span>{axis === 'v' ? 'Valence' : 'Arousal'}</span>
          <input type="range" min={-1} max={1} step={0.01} value={point[axis]}
            onChange={(e) => onChange({ v: point.v, a: point.a, [axis]: Number(e.target.value) }, axis === 'v' ? 'valence slider' : 'arousal slider')} />
          <span>{point[axis].toFixed(2)}</span>
        </label>
      ))}
    </>
  );
}
