import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { player, usePlayhead } from '../../audio/instance';
import { LAYERS, MARKERS } from '../../config/mappings';
import type { BarInputs } from '../../engine/resolve';
import { barSeconds, layoutBars } from '../../engine/resolve';
import { deriveSegments } from '../../model/segments';
import type { LayerName, Segment } from '../../model/types';
import { clamp } from '../../model/types';
import { auditRevise } from '../reviseAuditClient';
import { useDoc, useStore } from '../../state/store';
import { IntensityLane } from './IntensityLane';
import { MarkerLane } from './MarkerLane';
import { SynthesisField } from './SynthesisField';
import { moodAtTime, TrajectoryLayer, type TrajectoryView } from './TrajectoryLayer';
import { PaintMarks, useTrajectoryPaint, type TrajectoryPaint } from './trajectoryPaint';
import type { MoodTrajectory } from '../../model/trajectory';
import type { LaneProps } from './drag';
import { drag, formatTime } from './drag';
import { AXIS_H, INTENSITY_H, MARKER_H, VIDEO_H, intensityY } from './geometry';

const MAX_ZOOM = 24;

/** Stacked like the intensity axis: the layer that needs the most intensity is on top. */
const LAYER_ORDER: LayerName[] = ['details', 'rhythm', 'melody', 'bass', 'pads'];

type Bar = BarInputs;

function seekAt(requestedSeconds: number, source: string, phase: 'start' | 'move' = 'start') {
  auditRevise('transport.seek', { source, phase, requestedSeconds });
  player.seek(requestedSeconds);
}

function seekDrag(e: React.PointerEvent, px: number, source: string) {
  if (e.button !== 0) return;
  const el = e.currentTarget;
  const seek = (clientX: number, phase: 'start' | 'move') => seekAt((clientX - el.getBoundingClientRect().left) / px, source, phase);
  seek(e.clientX, 'start');
  drag(e, { move: (ev) => seek(ev.clientX, 'move') });
}

export type AxisRange = { start: number; end: number; label: string; shortLabel: string };

function TimeAxis({ px, width, duration, ranges }: LaneProps & { duration: number; ranges?: readonly AxisRange[] }) {
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * px >= 64) ?? 300;
  const ticks: number[] = [];
  for (let t = 0; t <= duration + 1e-6; t += step) ticks.push(t);
  return (
    <svg className="lane axis-lane" width={width} height={AXIS_H} onPointerDown={(e) => seekDrag(e, px, 'ruler')}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={t * px} x2={t * px} y1={AXIS_H - 7} y2={AXIS_H} />
          <text x={t * px + 3} y={12}>{formatTime(t)}</text>
        </g>
      ))}
      {ranges?.map(({ start, end, label, shortLabel }) => {
        const x1 = start * px, x2 = end * px;
        return <g key={start} className="axis-range">
          <title>{label} · {formatTime(start)}–{formatTime(end)}</title>
          <rect x={x1} y={AXIS_H - 10} width={x2 - x1} height={10} fill="transparent" />
          <path d={`M ${x1} 20 v 2 H ${x2} v -2`} />
          {px >= 1.5 && <text x={(x1 + x2) / 2} y={20} textAnchor="middle">{shortLabel}</text>}
        </g>;
      })}
    </svg>
  );
}

function VideoLane({ px, width, readOnly }: LaneProps & { readOnly: boolean }) {
  const video = useStore((s) => s.video);
  const thumbs = useStore((s) => s.thumbs);
  const cuts = useStore((s) => s.cuts);
  const analysis = useStore((s) => s.analysis);
  const hint = !video
    ? readOnly ? 'Load a video to start playback.' : 'No video loaded: blank timeline. Click here or on the ruler to move the playhead.'
    : analysis.status === 'error' ? 'Could not read frame previews. Click here to seek.'
      : analysis.status === 'running' ? `Reading frames… ${Math.round(analysis.progress * 100)}%`
        : analysis.status === 'done' ? 'Click to seek within the video.' : 'Reading frames…';
  const tileW = 96;
  const tiles = useMemo(() => {
    if (!thumbs.length) return [];
    const out: { x: number; url: string }[] = [];
    for (let x = 0; x < width; x += tileW) {
      const t = (x + tileW / 2) / px;
      let best = thumbs[0];
      for (const th of thumbs) if (Math.abs(th.t - t) < Math.abs(best.t - t)) best = th;
      out.push({ x, url: best.url });
    }
    return out;
  }, [thumbs, width, px]);

  return (
    <div className="lane video-lane" style={{ width, height: VIDEO_H }} onPointerDown={(e) => seekDrag(e, px, 'video lane')}>
      {tiles.map((t) => (
        <img key={t.x} src={t.url} alt="" draggable={false} style={{ left: t.x, width: tileW, height: VIDEO_H }} />
      ))}
      {!tiles.length && (
        <span className="lane-hint html">
          {hint}
        </span>
      )}
      {cuts.map((t) => (
        <div key={t} className="cut-mark" style={{ left: t * px }} title={`Cut detected at ${formatTime(t)}`} />
      ))}
    </div>
  );
}

/** Lines and shading that span several lanes: bar grid, segment boundaries, locked ranges. */
function Overlay({ px, width, height, segments, tempo, bars: allBars }: LaneProps & { height: number; segments: Segment[]; tempo: number; bars: Bar[] }) {
  const bars = barSeconds(tempo) * px >= 7 ? allBars.filter((b) => b.barIndex > 0).map((b) => b.start) : [];
  const editTop = VIDEO_H;
  const editH = MARKER_H + INTENSITY_H;
  return (
    <svg className="overlay" width={width} height={height}>
      <defs>
        <pattern id="locked-hatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <line x1="0" y1="0" x2="0" y2="10" stroke="#fff" strokeWidth="2" opacity="0.13" />
        </pattern>
      </defs>
      {bars.map((t) => (
        <line key={t} className="bar-line" x1={t * px} x2={t * px} y1={editTop} y2={height} />
      ))}
      {segments.slice(1).map((s) => (
        <line key={s.key} className="segment-line" x1={s.start * px} x2={s.start * px} y1={editTop} y2={height} />
      ))}
      {segments.filter((s) => s.locked).map((s) => (
        <g key={s.key}>
          <rect className="locked-shade" x={s.start * px} y={editTop} width={(s.end - s.start) * px} height={editH} />
          <rect x={s.start * px} y={editTop} width={(s.end - s.start) * px} height={editH} fill="url(#locked-hatch)" />
        </g>
      ))}
    </svg>
  );
}

function Playhead({ px, scroller }: { px: number; scroller: React.RefObject<HTMLDivElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const place = ({ time, playing }: { time: number; playing: boolean }) => {
      const x = time * px;
      if (ref.current) ref.current.style.transform = `translateX(${x}px)`;
      const sc = scroller.current;
      // keep the playhead in view while playing
      if (sc && playing && (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - 30)) {
        sc.scrollLeft = Math.max(0, x - 60);
      }
    };
    place(usePlayhead.getState());
    return usePlayhead.subscribe(place);
  }, [px, scroller]);
  return <div ref={ref} className="playhead" />;
}

function ReferenceLane({ px, width, trajectory, view, paint }: LaneProps & {
  trajectory?: MoodTrajectory; view?: TrajectoryView; paint?: TrajectoryPaint;
}) {
  const picking = !!view?.pickMood;
  const gesture = useTrajectoryPaint(px, paint, picking, (time) => seekAt(time, 'reference lane'));
  const pick = (time: number) => {
    const mood = trajectory && moodAtTime(trajectory, time, view);
    if (mood) view?.pickMood?.(mood, time);
  };
  return (
    <svg width={width} height={INTENSITY_H} className={`lane trajectory-lane${picking ? ' mood-picking' : gesture.enabled ? ' trajectory-painting' : ''}`}
      onPointerDown={picking ? undefined : (e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        if (!gesture.start(e)) seekDrag(e, px, 'reference lane');
      }}
      onPointerMove={gesture.move} onPointerUp={gesture.end}
      onPointerCancel={gesture.cancel} onLostPointerCapture={gesture.cancel}
      onClick={picking ? (e) => pick((e.clientX - e.currentTarget.getBoundingClientRect().left) / px) : undefined}
      role={picking ? 'button' : undefined} tabIndex={picking ? 0 : undefined}
      aria-label={picking ? 'Pick mood at the playhead with Enter, or click a time on the trajectory'
        : gesture.enabled ? (paint?.tool === 'tension' ? 'Mood trajectory. Drag to draw target tension or click to seek.'
          : 'Mood trajectory. Drag to revise or click to seek.') : undefined}
      onKeyDown={picking ? (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        pick(player.now());
      } : undefined}>
      {trajectory && <TrajectoryLayer px={px} width={width} trajectory={trajectory} view={view} />}
      {paint && <PaintMarks px={px} config={paint} tensionGuide={gesture.tensionGuide} />}
    </svg>
  );
}

export function Timeline({ readOnly = false, trajectory, trajectoryPaint, trajectoryView, trajectoryPlaceholder, trajectoryLoading, axisRanges }: {
  readOnly?: boolean; trajectory?: MoodTrajectory; trajectoryPaint?: TrajectoryPaint; trajectoryView?: TrajectoryView;
  trajectoryPlaceholder?: string;
  trajectoryLoading?: boolean;
  axisRanges?: readonly AxisRange[];
}) {
  const doc = useDoc();
  const tempo = useStore((s) => s.settings.tempo);
  const zoom = useStore((s) => s.zoom);
  const scroller = useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = useState(900);
  /** After a zoom, keep this time under this screen offset. */
  const anchor = useRef<{ t: number; offset: number } | null>(null);

  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => setViewW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const px = (Math.max(200, viewW - 2) / doc.duration) * zoom;
  const width = Math.round(doc.duration * px);

  useLayoutEffect(() => {
    const a = anchor.current;
    if (a && scroller.current) scroller.current.scrollLeft = a.t * px - a.offset;
    anchor.current = null;
  }, [px]);

  useEffect(() => {
    const el = scroller.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const offset = e.clientX - el.getBoundingClientRect().left;
      const state = useStore.getState();
      const currentPx = el.scrollWidth / state.history.present.duration;
      anchor.current = { t: (el.scrollLeft + offset) / currentPx, offset };
      const zoom = clamp(state.zoom * Math.exp(-e.deltaY * 0.002), 1, MAX_ZOOM);
      auditRevise('timeline.zoom', { previous: state.zoom, zoom, anchorSeconds: anchor.current.t, deltaY: e.deltaY });
      state.set({ zoom });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const segments = readOnly ? [] : deriveSegments(doc);
  const bars = useMemo<Bar[]>(() => readOnly ? [] : layoutBars(doc, tempo), [doc, tempo, readOnly]);

  const lane: LaneProps = { px, width };
  const bodyH = VIDEO_H + (readOnly ? 0 : MARKER_H) + INTENSITY_H;
  const markerTool = useStore((s) => s.markerTool);
  const moodSource = trajectoryView?.showReference ? undefined : trajectoryView?.applied.at(-1)?.source;

  return (
    <div className="timeline">
      <div className="tl-headers">
        <div className="tl-head" style={{ height: AXIS_H }}>
          <span className="dim">time</span>
        </div>
        <div className="tl-head" style={{ height: VIDEO_H }}>Video</div>
        {!readOnly && (
          <div className="tl-head" style={{ height: MARKER_H }} title={MARKERS[markerTool].hint}>
            Markers
            <span className="dim small">click to add {MARKERS[markerTool].label.toLowerCase()}</span>
          </div>
        )}
        <div className="tl-head plot-head" style={{ height: INTENSITY_H }}>
          <span className="head-title" title={trajectoryPlaceholder ? undefined : trajectoryPaint ? `${moodSource ? `${moodSource} mood` : 'mood reference'} · color: mood · dashed line: tension`
            : doc.moodTrajectory ? 'Color: mood. Dashed line: tension.' : undefined}>{readOnly ? 'Mood trajectory' : 'Intensity'}</span>
          {readOnly && !trajectoryPlaceholder && <span className="dim small">{trajectoryView?.pickMood ? 'Click to pick mood'
            : trajectoryPaint && !trajectoryPaint.tool ? 'Click or drag to seek'
              : trajectoryPaint && trajectoryPaint.limit > 0 && !trajectoryPaint.view.pending
                ? trajectoryPaint.tool === 'tension' ? 'Draw tension · click to seek' : 'Drag to revise · click to seek'
              : trajectoryPaint ? null : 'mood reference · dashed line: tension'}</span>}
          {!readOnly && LAYER_ORDER.map((l) => (
            <span key={l} className="threshold-label" style={{ top: intensityY(LAYERS[l].threshold) - 13 }}>
              + {LAYERS[l].label.toLowerCase()} <b>{LAYERS[l].threshold.toFixed(1)}</b>
            </span>
          ))}
        </div>
      </div>

      <div className="tl-scroll" ref={scroller}
        onScroll={(e) => auditRevise('timeline.scroll', { offsetPx: e.currentTarget.scrollLeft, seconds: e.currentTarget.scrollLeft / px })}>
        <div className="tl-content" style={{ width }}>
          <TimeAxis {...lane} duration={doc.duration} ranges={axisRanges} />
          <div className="tl-body" style={{ height: bodyH }}>
            <VideoLane {...lane} readOnly={readOnly} />
            {readOnly ? (trajectoryPlaceholder
              ? <div className={`lane trajectory-lane trajectory-placeholder${trajectoryLoading ? ' analyzing' : ''}`} style={{ width, height: INTENSITY_H }}>
                {trajectoryLoading && <svg width={width} height={INTENSITY_H} aria-hidden="true">
                  <SynthesisField x={0} y={0} width={width} height={INTENSITY_H} />
                </svg>}
                <span className="lane-hint html" role="status">{trajectoryPlaceholder}</span>
              </div>
              : <ReferenceLane key={trajectoryPaint?.gestureKey} {...lane} trajectory={trajectory ?? doc.moodTrajectory} view={trajectoryView} paint={trajectoryPaint} />
            ) : (
              <>
                <MarkerLane {...lane} />
                <IntensityLane {...lane} />
                <Overlay {...lane} height={bodyH} segments={segments} tempo={tempo} bars={bars} />
              </>
            )}
          </div>
          <Playhead px={px} scroller={scroller} />
        </div>
      </div>
    </div>
  );
}
