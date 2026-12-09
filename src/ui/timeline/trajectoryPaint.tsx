import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import type { MoodPoint } from '../../config/moodSpace';
import { paintBounds, paintLabel, paintTick, TICKS_PER_SECOND, type Paint } from '../../model/revise';
import { REPLAY_TENSION_TOLERANCE } from '../../model/reviseReplay';
import { sameTensionCurve, tensionStroke, type TensionPoint } from '../../model/tensionCurve';
import type { ReviseView } from '../../state/reviseSession';
import { wheelColor } from '../moodPalette';
import { auditRevise, holdReviseAudit } from '../reviseAuditClient';
import { INTENSITY_H, tensionAtY, tensionY } from './geometry';
import { SynthesisField } from './SynthesisField';

export type TrajectoryTool = 'mood' | 'tension';
export interface TrajectoryPaint {
  gestureKey: string;
  tool: TrajectoryTool | null;
  view: ReviseView;
  limit: number;
  target: MoodPoint;
  takeMoodAt: (seconds: number) => MoodPoint | undefined;
  prompt: string;
  draft: Paint | null;
  snapPaint?: (paint: Paint) => Paint | undefined;
  tensionGuide?: readonly TensionPoint[];
  onDraft: (paint: Paint | null) => void;
  onSubmit: (paint: Paint, strokeId: string) => void;
}

type Stroke = { id: number; strokeId: string; x: number; y: number; start: number; target: MoodPoint; prompt?: string;
  el: SVGSVGElement; latest: Paint | null; moved: boolean; samples?: Map<number, number>; releaseAudit?: () => void };
const DRAG_PX = 4;

/** On the trajectory, a tap still seeks; only a horizontal drag can paint. */
export function useTrajectoryPaint(px: number, config: TrajectoryPaint | undefined, picking: boolean, seek: (seconds: number) => void) {
  const gesture = useRef<Stroke | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const tool = config?.tool;
  const enabled = !!config?.tool && config.limit > 0 && !config.view.pending && !picking;
  const onDraft = config?.onDraft;
  const finish = useCallback((reason: string, end?: { endSeconds: number; paint: Paint | null }) => {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    setShowGuide(false);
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
  }, [enabled, finish, tool]);

  type Event = PointerEvent<SVGSVGElement>;
  const timeAt = (e: Event) => (e.clientX - e.currentTarget.getBoundingClientRect().left) / px;
  const tensionAt = (e: Event) => Math.round(tensionAtY(e.clientY - e.currentTarget.getBoundingClientRect().top) * 100) / 100;
  const distance = (g: Stroke, e: Event) => Math.hypot(e.clientX - g.x, e.clientY - g.y);
  const paintAt = (g: Stroke, e: Event): Paint | null => {
    if (!config || !enabled) return null;
    const time = timeAt(e);
    g.samples?.set(paintTick(time, config.limit), tensionAt(e));
    if (Math.abs(e.clientX - g.x) < DRAG_PX) return null;
    const range = paintBounds(g.start, time, config.limit);
    if (range.startTick >= range.endTick) return null;
    const paint = { ...range, target: g.target, ...(g.prompt ? { prompt: g.prompt } : {}) };
    if (!g.samples) return config.snapPaint?.(paint) ?? paint;
    const tensionCurve = tensionStroke(g.samples, range);
    // Tension is the drawn target. V/A are sampled from the parent, not the palette or Show reference.
    const parent = config.takeMoodAt(range.startTick / TICKS_PER_SECOND) ?? g.target;
    return { ...paint, target: { ...parent, t: tensionCurve[0].t }, tensionCurve };
  };
  const begin = (g: Stroke, e: Event) => {
    if (g.releaseAudit) return;
    g.releaseAudit = holdReviseAudit();
    auditRevise('paint.start', { strokeId: g.strokeId, anchorSeconds: g.start, limitSeconds: config?.limit,
      target: g.target, prompt: g.prompt, pointerType: e.pointerType });
  };

  return {
    enabled,
    tensionGuide: showGuide ? config?.tensionGuide : undefined,
    start(e: Event) {
      if (gesture.current) return true; // Do not start a second pointer gesture.
      if (!config || !enabled) return false;
      const t = timeAt(e);
      if (t < 0 || t >= config.limit) return false;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      gesture.current = { id: e.pointerId, strokeId: crypto.randomUUID(), x: e.clientX, y: e.clientY, start: t,
        target: config.target, prompt: config.prompt.trim() || undefined, el: e.currentTarget, latest: null, moved: false,
        samples: tool === 'tension' ? new Map([[paintTick(t, config.limit), tensionAt(e)]]) : undefined };
      const start = config.tensionGuide?.[0];
      if (tool === 'tension' && start && Math.abs(t * TICKS_PER_SECOND - start.tick) <= REPLAY_TENSION_TOLERANCE) setShowGuide(true);
      return true;
    },
    move(e: Event) {
      const g = gesture.current;
      if (!g || g.id !== e.pointerId) return;
      g.moved ||= distance(g, e) >= DRAG_PX;
      const paint = paintAt(g, e);
      const sameBounds = paint?.startTick === g.latest?.startTick && paint?.endTick === g.latest?.endTick;
      if (sameBounds && sameTensionCurve(paint?.tensionCurve, g.latest?.tensionCurve)) return;
      if (paint) begin(g, e);
      g.latest = paint;
      // Draw updates at a fixed tick need a preview, but the release is the authoritative audited curve.
      if (!sameBounds) auditRevise('paint.preview', { strokeId: g.strokeId, endSeconds: timeAt(e), paint });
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

export function PaintMarks({ px, config, tensionGuide }: { px: number; config: TrajectoryPaint; tensionGuide?: readonly TensionPoint[] }) {
  const { view, draft } = config;
  const active = draft ?? view.pending?.paint ?? view.failure?.paint;
  const activeState = draft ? 'draft' : view.pending ? 'pending' : 'failed';
  const inset = activeState === 'pending' ? 2 : 1;
  const geometry = (paint: Paint) => ({ x: paint.startTick / TICKS_PER_SECOND * px,
    width: Math.max(1, (paint.endTick - paint.startTick) / TICKS_PER_SECOND * px) });
  const color = ({ target }: Paint) => wheelColor(target.v, target.a);
  const span = active && geometry(active);
  const fieldInset = 4;
  const points = (curve: readonly TensionPoint[]) => curve.map(({ tick, t }) => `${tick / TICKS_PER_SECOND * px},${tensionY(t)}`).join(' ');
  return <g>
    {view.paints.map((paint, i) => <rect key={i} {...geometry(paint)} y={INTENSITY_H - 4} height={4} fill={color(paint)}>
      <title>{paintLabel(paint)} · {paint.tensionCurve ? 'Drawn tension target' : `Target V ${paint.target.v.toFixed(2)} · A ${paint.target.a.toFixed(2)} · T ${paint.target.t.toFixed(2)}`}{paint.prompt ? ` · Prompt: ${paint.prompt}` : ''}</title>
    </rect>)}
    {active && span && <rect {...span} y={inset} height={INTENSITY_H - 2 * inset} rx={2}
      className={`trajectory-paint-preview ${activeState}`} fill={color(active)} pointerEvents="none" />}
    {activeState === 'pending' && span && span.width > 2 * fieldInset && <SynthesisField
      x={span.x + fieldInset} y={inset + fieldInset}
      width={span.width - 2 * fieldInset} height={INTENSITY_H - 2 * (inset + fieldInset)} />}
    {tensionGuide && <g className="trajectory-tension-guide" aria-hidden="true">
      <polyline points={points(tensionGuide)} />
      {[tensionGuide[0], tensionGuide.at(-1)!].map(({ tick, t }) => <circle key={tick} cx={tick / TICKS_PER_SECOND * px} cy={tensionY(t)} r={3} />)}
    </g>}
    {active?.tensionCurve && <polyline className="trajectory-tension-target" aria-label="Drawn tension target" points={points(active.tensionCurve)} />}
  </g>;
}
