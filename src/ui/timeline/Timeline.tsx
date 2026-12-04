import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { player, usePlayhead } from '../../audio/instance';
import { LAYERS, MARKERS } from '../../config/mappings';
import { moodConfig } from '../../config/moodSpace';
import type { BarNotes } from '../../engine/generate';
import { layerGain } from '../../engine/levels';
import type { BarInputs } from '../../engine/resolve';
import { barSeconds, beatSeconds, layoutBars, notesFor } from '../../engine/resolve';
import { deriveSegments } from '../../model/segments';
import type { LayerName, Segment } from '../../model/types';
import { clamp } from '../../model/types';
import { useDoc, useStore } from '../../state/store';
import { IntensityLane } from './IntensityLane';
import { MarkerLane } from './MarkerLane';
import { MoodLane } from './MoodLane';
import type { LaneProps } from './drag';
import { drag, formatTime } from './drag';
import { AXIS_H, INTENSITY_H, LAYER_H, MARKER_H, MOOD_H, SEGMENT_H, VIDEO_H, intensityY } from './geometry';

const MAX_ZOOM = 24;

/** Stacked like the intensity axis: the layer that needs the most intensity is on top. */
const LAYER_ORDER: LayerName[] = ['details', 'rhythm', 'melody', 'bass', 'pads'];

interface Bar extends BarInputs {
  notes: BarNotes;
}

function seekDrag(e: React.PointerEvent, px: number) {
  if (e.button !== 0) return;
  const el = e.currentTarget as Element;
  const seek = (clientX: number) => player.seek((clientX - el.getBoundingClientRect().left) / px);
  seek(e.clientX);
  drag(e, { move: (ev) => seek(ev.clientX) });
}

function TimeAxis({ px, width, duration }: LaneProps & { duration: number }) {
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * px >= 64) ?? 300;
  const ticks: number[] = [];
  for (let t = 0; t <= duration + 1e-6; t += step) ticks.push(t);
  return (
    <svg className="lane axis-lane" width={width} height={AXIS_H} onPointerDown={(e) => seekDrag(e, px)}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={t * px} x2={t * px} y1={AXIS_H - 7} y2={AXIS_H} />
          <text x={t * px + 3} y={12}>{formatTime(t)}</text>
        </g>
      ))}
    </svg>
  );
}

function VideoLane({ px, width }: LaneProps) {
  const video = useStore((s) => s.video);
  const thumbs = useStore((s) => s.thumbs);
  const cuts = useStore((s) => s.cuts);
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
    <div className="lane video-lane" style={{ width, height: VIDEO_H }} onPointerDown={(e) => seekDrag(e, px)}>
      {tiles.map((t) => (
        <img key={t.x} src={t.url} alt="" draggable={false} style={{ left: t.x, width: tileW, height: VIDEO_H }} />
      ))}
      {!tiles.length && (
        <span className="lane-hint html">
          {video ? 'Reading frames…' : 'No video loaded: blank timeline. Click here or on the ruler to move the playhead.'}
        </span>
      )}
      {cuts.map((t) => (
        <div key={t} className="cut-mark" style={{ left: t * px }} title={`Cut detected at ${formatTime(t)}`} />
      ))}
    </div>
  );
}

function SegmentStrip({ px, width, segments }: LaneProps & { segments: Segment[] }) {
  const store = useStore.getState;
  return (
    <div className="lane segment-lane" style={{ width, height: SEGMENT_H }}>
      {segments.map((s, i) => {
        const w = (s.end - s.start) * px;
        return (
          <div
            key={s.key}
            className={`segment${s.locked ? ' locked' : ''}`}
            style={{ left: s.start * px, width: w, borderColor: moodConfig(s.mood).color }}
          >
            <button
              className="seg-btn lock"
              title={s.locked ? 'Locked: music and controls are frozen. Click to unlock.' : 'Lock this segment: freeze its music and its controls'}
              aria-pressed={s.locked}
              onClick={() => store().setLocked(s.key, !s.locked)}
            >
              {s.locked ? '🔒' : '🔓'}
            </button>
            {w > 150 && <span className="seg-name">Segment {i + 1}</span>}
            {w > 74 && (
              <button
                className="seg-btn"
                disabled={s.locked}
                title="New variation: same curve and mood, different notes, only in this segment"
                onClick={() => store().newVariation(s.key)}
              >
                ↻ vary
              </button>
            )}
            {w > 120 && s.seedCount > 1 && (
              <span className="seg-history" title="Flip between the last few variations to compare">
                <button className="seg-btn" disabled={s.locked || s.seedIndex === 0} onClick={() => store().stepVariation(s.key, -1)}>
                  ‹
                </button>
                {s.seedIndex + 1}/{s.seedCount}
                <button
                  className="seg-btn"
                  disabled={s.locked || s.seedIndex === s.seedCount - 1}
                  onClick={() => store().stepVariation(s.key, 1)}
                >
                  ›
                </button>
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function LayerLane({ px, width, layer, bars, tempo }: LaneProps & { layer: LayerName; bars: Bar[]; tempo: number }) {
  const muted = useStore((s) => s.settings.mutes[layer]);
  const barLen = barSeconds(tempo);
  const beat = beatSeconds(tempo);
  const showNotes = barLen * px >= 40;
  return (
    <svg className={`lane layer-lane${muted ? ' muted' : ''}`} width={width} height={LAYER_H}>
      {bars.map((b) => {
        const notes = b.notes[layer];
        if (!notes.length) return null;
        const level = layerGain(layer, b.intensity) / LAYERS[layer].gain;
        const x = b.start * px;
        const w = (b.end - b.start) * px;
        const color = moodConfig(b.mood).color;
        return (
          <g key={b.start}>
            <rect x={x + 0.5} y={3} width={Math.max(1, w - 1)} height={LAYER_H - 6} rx={2} fill={color} opacity={0.14 + 0.5 * level} />
            {showNotes &&
              notes.map((n, i) => {
                const t = b.start + n.t * beat;
                if (t >= b.end) return null;
                const h = 4 + n.vel * (LAYER_H - 12);
                return <rect key={i} x={t * px + 1} y={LAYER_H - 4 - h} width={2} height={h} fill={color} />;
              })}
          </g>
        );
      })}
    </svg>
  );
}

/** Lines and shading that span several lanes: bar grid, segment boundaries, locked ranges. */
function Overlay({ px, width, height, segments, tempo, bars: allBars }: LaneProps & { height: number; segments: Segment[]; tempo: number; bars: Bar[] }) {
  const bars = barSeconds(tempo) * px >= 7 ? allBars.filter((b) => b.barIndex > 0).map((b) => b.start) : [];
  const editTop = VIDEO_H;
  const editH = MARKER_H + INTENSITY_H + MOOD_H + SEGMENT_H;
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

/** Small light that follows a layer's actual output level. */
function LevelDot({ layer }: { layer: LayerName }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const levels = player.levels();
      if (ref.current) ref.current.style.opacity = String(levels ? clamp(0.15 + levels[layer] * 6, 0.15, 1) : 0.15);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [layer]);
  return <span ref={ref} className="level-dot" />;
}

export function Timeline() {
  const doc = useDoc();
  const tempo = useStore((s) => s.settings.tempo);
  const mutes = useStore((s) => s.settings.mutes);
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
      state.set({ zoom: clamp(state.zoom * Math.exp(-e.deltaY * 0.002), 1, MAX_ZOOM) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const segments = deriveSegments(doc);
  const bars = useMemo<Bar[]>(() => layoutBars(doc, tempo).map((b) => ({ ...b, notes: notesFor(b) })), [doc, tempo]);

  const lane: LaneProps = { px, width };
  const bodyH = VIDEO_H + MARKER_H + INTENSITY_H + MOOD_H + SEGMENT_H + LAYER_H * LAYER_ORDER.length;
  const store = useStore.getState;
  const markerTool = useStore((s) => s.markerTool);

  return (
    <div className="timeline">
      <div className="tl-headers">
        <div className="tl-head" style={{ height: AXIS_H }}>
          <span className="dim">time</span>
        </div>
        <div className="tl-head" style={{ height: VIDEO_H }}>Video</div>
        <div className="tl-head" style={{ height: MARKER_H }} title={MARKERS[markerTool].hint}>
          Markers
          <span className="dim small">click to add {MARKERS[markerTool].label.toLowerCase()}</span>
        </div>
        <div className="tl-head intensity-head" style={{ height: INTENSITY_H }}>
          <span className="head-title">Intensity</span>
          {LAYER_ORDER.map((l) => (
            <span key={l} className="threshold-label" style={{ top: intensityY(LAYERS[l].threshold) - 13 }}>
              + {LAYERS[l].label.toLowerCase()} <b>{LAYERS[l].threshold.toFixed(1)}</b>
            </span>
          ))}
        </div>
        <div className="tl-head" style={{ height: MOOD_H }}>Mood</div>
        <div className="tl-head" style={{ height: SEGMENT_H }} title="The timeline splits at transition markers and mood edges">
          Segments
        </div>
        {LAYER_ORDER.map((l) => (
          <div key={l} className="tl-head layer-head" style={{ height: LAYER_H }}>
            <LevelDot layer={l} />
            <span>{LAYERS[l].label}</span>
            <button
              className={`mute-btn${mutes[l] ? ' on' : ''}`}
              aria-pressed={mutes[l]}
              title={mutes[l] ? `Unmute ${l}` : `Mute ${l}`}
              onClick={() => store().toggleMute(l)}
            >
              M
            </button>
          </div>
        ))}
      </div>

      <div className="tl-scroll" ref={scroller}>
        <div className="tl-content" style={{ width }}>
          <TimeAxis {...lane} duration={doc.duration} />
          <div className="tl-body" style={{ height: bodyH }}>
            <VideoLane {...lane} />
            <MarkerLane {...lane} />
            <IntensityLane {...lane} />
            <MoodLane {...lane} />
            <SegmentStrip {...lane} segments={segments} />
            {LAYER_ORDER.map((l) => (
              <LayerLane key={l} {...lane} layer={l} bars={bars} tempo={tempo} />
            ))}
            <Overlay {...lane} height={bodyH} segments={segments} tempo={tempo} bars={bars} />
          </div>
          <Playhead px={px} scroller={scroller} />
        </div>
      </div>
    </div>
  );
}
