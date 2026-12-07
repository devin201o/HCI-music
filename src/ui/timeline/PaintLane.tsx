import { useCallback, useEffect, useRef } from 'react';
import type { MoodPoint } from '../../config/moodSpace';
import { paintBounds, paintLabel, TICKS_PER_SECOND, type Paint } from '../../model/revise';
import type { ReviseView } from '../../state/reviseSession';
import { wheelColor } from '../moodPalette';
import { auditRevise, holdReviseAudit } from '../reviseAuditClient';
import type { LaneProps } from './drag';
import { PAINT_H } from './geometry';

interface Props extends LaneProps {
  view: ReviseView;
  limit: number;
  target: MoodPoint;
  prompt: string;
  draft: Paint | null;
  onDraft: (paint: Paint | null) => void;
  onSubmit: (paint: Paint, strokeId: string) => void;
}

export function PaintLane({ px, width, view, limit, target, prompt, draft, onDraft, onSubmit }: Props) {
  const gesture = useRef<{ id: number; strokeId: string; x: number; start: number; target: MoodPoint; prompt?: string;
    el: SVGSVGElement; latest: Paint | null; releaseAudit: () => void } | null>(null);
  const finish = useCallback((reason: string, end?: { endSeconds: number; paint: Paint | null }) => {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    if (g.el.hasPointerCapture(g.id)) g.el.releasePointerCapture(g.id);
    auditRevise(reason === 'pointerup' ? 'paint.release' : 'paint.cancel', {
      strokeId: g.strokeId, reason, anchorSeconds: g.start, target: g.target, prompt: g.prompt, lastPreview: g.latest, ...end,
    });
    g.releaseAudit();
    onDraft(null);
  }, [onDraft]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') finish('escape'); };
    const blur = () => finish('window blur');
    window.addEventListener('keydown', key);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', blur);
      finish('lane unmounted');
    };
  }, [finish]);

  const timeAt = (e: React.PointerEvent) => (e.clientX - e.currentTarget.getBoundingClientRect().left) / px;
  const paintAt = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId || Math.abs(e.clientX - g.x) < 4 || !limit || view.pending) return null;
    const range = paintBounds(g.start, timeAt(e), limit);
    return range.startTick < range.endTick ? { ...range, target: g.target, ...(g.prompt ? { prompt: g.prompt } : {}) } : null;
  };
  const historic = view.paints.map((paint, i) => ({ paint, state: 'committed', key: i }));
  const active = draft ?? view.pending?.paint ?? view.failure?.paint;
  const enabled = limit > 0 && !view.pending;

  return (
    <svg
      width={width} height={PAINT_H} className={`lane paint-lane${enabled ? ' enabled' : ''}`}
      aria-label="Paint Mood timeline" role="img"
      onPointerDown={(e) => {
        if (gesture.current || e.button !== 0 || !e.isPrimary) return;
        const t = timeAt(e);
        if (!enabled || t > limit) {
          auditRevise('paint.ignored', { anchorSeconds: t, limitSeconds: limit, target, busy: !!view.pending });
          return;
        }
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const strokeId = crypto.randomUUID();
        const direction = prompt.trim() || undefined;
        gesture.current = { id: e.pointerId, strokeId, x: e.clientX, start: t, target, prompt: direction, el: e.currentTarget,
          latest: null, releaseAudit: holdReviseAudit() };
        auditRevise('paint.start', { strokeId, anchorSeconds: t, limitSeconds: limit, target, prompt: direction, pointerType: e.pointerType });
      }}
      onPointerMove={(e) => {
        const g = gesture.current;
        if (!g || g.id !== e.pointerId) return;
        const paint = paintAt(e);
        if (paint?.startTick === g.latest?.startTick && paint?.endTick === g.latest?.endTick) return;
        g.latest = paint;
        auditRevise('paint.preview', { strokeId: g.strokeId, endSeconds: timeAt(e), paint });
        onDraft(paint);
      }}
      onPointerUp={(e) => {
        const g = gesture.current;
        if (!g || g.id !== e.pointerId) return;
        const paint = paintAt(e);
        finish('pointerup', { endSeconds: timeAt(e), paint });
        if (paint) onSubmit(paint, g.strokeId);
      }}
      onPointerCancel={(e) => { if (gesture.current?.id === e.pointerId) finish('pointercancel'); }}
      onLostPointerCapture={(e) => { if (gesture.current?.id === e.pointerId) finish('lost pointer capture'); }}
    >
      <rect className="paint-editable" width={limit * px} height={PAINT_H} />
      {!active && !historic.length && <text x={9} y={24}>
        {limit > 0 ? 'Drag to request a new take for a passage' : 'Load a video to paint a passage'}
      </text>}
      {[...historic, ...(active ? [{ paint: active, state: draft ? 'draft' : view.pending ? 'pending' : 'failed', key: -1 }] : [])]
        .map(({ paint, state, key }) => {
          const x = paint.startTick / TICKS_PER_SECOND * px;
          const w = Math.max(1, (paint.endTick - paint.startTick) / TICKS_PER_SECOND * px);
          const color = wheelColor(paint.target.v, paint.target.a);
          return <g key={key} className={`paint-mark ${state}`}>
            <title>{paintLabel(paint)} · Valence {paint.target.v.toFixed(2)}, arousal {paint.target.a.toFixed(2)}, tension {paint.target.t.toFixed(2)}{paint.prompt ? ` · Prompt: ${paint.prompt}` : ''}</title>
            <rect x={x} y={5} width={w} height={PAINT_H - 11} rx={3} fill={color} stroke={color} />
            {w > 55 && <text x={x + 5} y={24}>{`T ${paint.target.t.toFixed(2)}`}</text>}
          </g>;
        })}
    </svg>
  );
}
