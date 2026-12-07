import { useCallback, useEffect, useRef, type PointerEvent } from 'react';
import type { MoodPoint } from '../../config/moodSpace';
import { paintBounds, paintLabel, TICKS_PER_SECOND, type Paint } from '../../model/revise';
import type { ReviseView } from '../../state/reviseSession';
import { wheelColor } from '../moodPalette';
import { auditRevise, holdReviseAudit } from '../reviseAuditClient';
import { INTENSITY_H } from './geometry';
import { SynthesisField } from './SynthesisField';

export interface TrajectoryPaint {
  gestureKey: string;
  enabled: boolean;
  view: ReviseView;
  limit: number;
  target: MoodPoint;
  prompt: string;
  draft: Paint | null;
  onDraft: (paint: Paint | null) => void;
  onSubmit: (paint: Paint, strokeId: string) => void;
}

type Stroke = { id: number; strokeId: string; x: number; y: number; start: number; target: MoodPoint; prompt?: string;
  el: SVGSVGElement; latest: Paint | null; moved: boolean; releaseAudit?: () => void };
const DRAG_PX = 4;

/** On the trajectory, a tap still seeks; only a horizontal drag can paint. */
export function useTrajectoryPaint(px: number, config: TrajectoryPaint | undefined, picking: boolean, seek: (seconds: number) => void) {
  const gesture = useRef<Stroke | null>(null);
  const enabled = !!config?.enabled && config.limit > 0 && !config.view.pending && !picking;
  const onDraft = config?.onDraft;
  const finish = useCallback((reason: string, end?: { endSeconds: number; paint: Paint | null }) => {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    if (g.el.hasPointerCapture(g.id)) g.el.releasePointerCapture(g.id);
    if (g.releaseAudit) {
      auditRevise(reason === 'pointerup' ? 'paint.release' : 'paint.cancel', {
        strokeId: g.strokeId, reason, anchorSeconds: g.start, target: g.target, prompt: g.prompt, lastPreview: g.latest, ...end,
      });
      g.releaseAudit();
      onDraft?.(null);
    }
  }, [onDraft]);
  useEffect(() => {
    if (!enabled) return;
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') finish('escape'); };
    const blur = () => finish('window blur');
    window.addEventListener('keydown', key);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', blur);
      finish('paint disabled or row unmounted');
    };
  }, [enabled, finish]);

  type Event = PointerEvent<SVGSVGElement>;
  const timeAt = (e: Event) => (e.clientX - e.currentTarget.getBoundingClientRect().left) / px;
  const distance = (g: Stroke, e: Event) => Math.hypot(e.clientX - g.x, e.clientY - g.y);
  const paintAt = (g: Stroke, e: Event) => {
    if (!config || !enabled || Math.abs(e.clientX - g.x) < DRAG_PX) return null;
    const range = paintBounds(g.start, timeAt(e), config.limit);
    return range.startTick < range.endTick ? { ...range, target: g.target, ...(g.prompt ? { prompt: g.prompt } : {}) } : null;
  };
  const begin = (g: Stroke, e: Event) => {
    if (g.releaseAudit) return;
    g.releaseAudit = holdReviseAudit();
    auditRevise('paint.start', { strokeId: g.strokeId, anchorSeconds: g.start, limitSeconds: config?.limit,
      target: g.target, prompt: g.prompt, pointerType: e.pointerType });
  };

  return {
    enabled,
    start(e: Event) {
      if (gesture.current) return true; // Do not start a second pointer gesture.
      if (!config || !enabled) return false;
      const t = timeAt(e);
      if (t < 0 || t >= config.limit) return false;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      gesture.current = { id: e.pointerId, strokeId: crypto.randomUUID(), x: e.clientX, y: e.clientY, start: t,
        target: config.target, prompt: config.prompt.trim() || undefined, el: e.currentTarget, latest: null, moved: false };
      return true;
    },
    move(e: Event) {
      const g = gesture.current;
      if (!g || g.id !== e.pointerId) return;
      g.moved ||= distance(g, e) >= DRAG_PX;
      const paint = paintAt(g, e);
      if (paint?.startTick === g.latest?.startTick && paint?.endTick === g.latest?.endTick) return;
      if (paint) begin(g, e);
      g.latest = paint;
      auditRevise('paint.preview', { strokeId: g.strokeId, endSeconds: timeAt(e), paint });
      onDraft?.(paint);
    },
    end(e: Event) {
      const g = gesture.current;
      if (!g || g.id !== e.pointerId) return;
      const paint = paintAt(g, e);
      if (paint) begin(g, e);
      finish('pointerup', { endSeconds: timeAt(e), paint });
      if (paint) config?.onSubmit(paint, g.strokeId);
      else if (!g.moved && distance(g, e) < DRAG_PX) seek(timeAt(e));
    },
    cancel(e: Event) { if (gesture.current?.id === e.pointerId) finish(e.type); },
  };
}

export function PaintMarks({ px, config }: { px: number; config: TrajectoryPaint }) {
  const { view, draft } = config;
  const active = draft ?? view.pending?.paint ?? view.failure?.paint;
  const activeState = draft ? 'draft' : view.pending ? 'pending' : 'failed';
  const inset = activeState === 'pending' ? 2 : 1;
  const geometry = (paint: Paint) => ({ x: paint.startTick / TICKS_PER_SECOND * px,
    width: Math.max(1, (paint.endTick - paint.startTick) / TICKS_PER_SECOND * px) });
  const color = ({ target }: Paint) => wheelColor(target.v, target.a);
  const span = active && geometry(active);
  const fieldInset = 4;
  return <g>
    {view.paints.map((paint, i) => <rect key={i} {...geometry(paint)} y={INTENSITY_H - 4} height={4} fill={color(paint)}>
      <title>{paintLabel(paint)} · Target V {paint.target.v.toFixed(2)} · A {paint.target.a.toFixed(2)} · T {paint.target.t.toFixed(2)}{paint.prompt ? ` · Prompt: ${paint.prompt}` : ''}</title>
    </rect>)}
    {active && span && <rect {...span} y={inset} height={INTENSITY_H - 2 * inset} rx={2}
      className={`trajectory-paint-preview ${activeState}`} fill={color(active)} pointerEvents="none" />}
    {activeState === 'pending' && span && span.width > 2 * fieldInset && <SynthesisField
      x={span.x + fieldInset} y={inset + fieldInset}
      width={span.width - 2 * fieldInset} height={INTENSITY_H - 2 * (inset + fieldInset)} />}
  </g>;
}
