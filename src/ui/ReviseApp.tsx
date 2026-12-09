import BrushIcon from '@mui/icons-material/Brush';
import ColorizeIcon from '@mui/icons-material/ColorizeOutlined';
import DrawIcon from '@mui/icons-material/Draw';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { fixedPlayer, player } from '../audio/instance';
import type { MoodPoint } from '../config/moodSpace';
import { MAX_PAINT_SECONDS, REVISE_API, SCORE_END_TICK, TICKS_PER_SECOND, explainRevisionError, paintLabel, type Paint } from '../model/revise';
import { parsePhraseSliceTrajectory } from '../model/trajectory';
import { TENSION_CURVE_HEADER } from '../model/tensionCurve';
import { ReviseSession } from '../state/reviseSession';
import { useStore } from '../state/store';
import { Notice } from './App';
import { AgentTranscript } from './AgentTranscript';
import { ReviseMoodPanel } from './ReviseMoodPanel';
import { useReviseMoodPalette } from './ReviseMoodPalette';
import { ReferenceTeleprompt } from './ReferenceTeleprompt';
import { pickVideo } from './loadVideo';
import { wheelColor } from './moodPalette';
import { cancelRevision, closeRevisionSession, requestRevision } from './reviseClient';
import { auditRevise, bindReviseAudit, flushReviseAuditOnExit, reviseAuditHeaders } from './reviseAuditClient';
import { Timeline } from './timeline/Timeline';
import { moodAtTime } from './timeline/TrajectoryLayer';
import type { TrajectoryTool } from './timeline/trajectoryPaint';
import { VideoFileControls, VideoPane } from './VideoPane';

const BASE = `${REVISE_API}/baseline`;
const DEMO_ANALYSIS_MIN_MS = 1500;

function PaintEditor({ session, referenceEnd, trajectoryPlaceholder, tool, tools, pickingMood, setPickingMood }: {
  session: ReviseSession<HTMLAudioElement>;
  referenceEnd: number;
  trajectoryPlaceholder?: string;
  tool: TrajectoryTool | null;
  tools: ReactNode;
  pickingMood: boolean;
  setPickingMood: (picking: boolean) => void;
}) {
  const view = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const palette = useReviseMoodPalette();
  const [target, setTarget] = useState<MoodPoint>({ v: 0, a: 0, t: 0.35 });
  const [prompt, setPrompt] = useState('');
  const [draft, setDraft] = useState<Paint | null>(null);
  const [showReference, setShowReference] = useState(false);
  const [metadata, setMetadata] = useState<{ video: string; seconds: number }>();
  const video = useStore((s) => s.video?.url ?? '');
  const reference = useStore(s => s.history.present.moodTrajectory);
  const takeTrajectory = view.moodBase ?? reference;
  const trajectory = trajectoryPlaceholder ? undefined : showReference ? reference : takeTrajectory;
  const lastVideo = useRef(video);
  const limit = !trajectoryPlaceholder && video && metadata?.video === video
    ? Math.min(metadata.seconds, referenceEnd, SCORE_END_TICK / TICKS_PER_SECOND) : 0;

  useLayoutEffect(() => {
    if (lastVideo.current !== video) {
      lastVideo.current = video;
      setDraft(null);
      setShowReference(false);
      setPickingMood(false);
      session.reset(video ? 'video changed' : 'video removed');
      if (!video) useStore.getState().setVideoDuration(referenceEnd, true);
    }
  }, [video, session, referenceEnd, setPickingMood]);

  useEffect(() => {
    const playbackKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target;
      if (target instanceof HTMLElement && (target.isContentEditable
        || target.matches('textarea, input:not([type]), input:is([type=text], [type=search], [type=number], [type=email], [type=url], [type=tel], [type=password])'))) return;
      // Reserve Space for transport before a focused control can activate itself.
      e.preventDefault();
      e.stopPropagation();
      if (e.type !== 'keydown' || e.repeat) return;
      auditRevise('transport.toggle', { source: 'space', desiredPlaying: !player.isPlaying() });
      player.toggle();
    };
    window.addEventListener('keydown', playbackKey, true);
    window.addEventListener('keyup', playbackKey, true);
    return () => {
      window.removeEventListener('keydown', playbackKey, true);
      window.removeEventListener('keyup', playbackKey, true);
    };
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector(':popover-open')) return; // Esc only closes the popover
        if (pickingMood) { setPickingMood(false); return; }
        if (session.getSnapshot().pending) { session.cancel('escape'); return; }
      }
      if ((e.target as Element | null)?.closest('button,input,textarea,select,a,[contenteditable],[data-agent-transcript]')) return;
      if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        session.step(e.shiftKey || e.key.toLowerCase() === 'y' ? 1 : -1, e.key);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [session, pickingMood, setPickingMood]);

  const { assessments: applied } = view;
  const trajectoryView = { applied, showReference };
  const takeMoodAt = (time: number) => takeTrajectory && moodAtTime(takeTrajectory, time, { applied, showReference: false });
  const sampleLiveMood = useCallback((time: number) => trajectory &&
    moodAtTime(trajectory, Math.min(time, trajectory.duration_seconds), { applied, showReference }),
  [trajectory, applied, showReference]);
  const changeTarget = (change: Partial<MoodPoint>, source: string, timeSeconds?: number) => {
    const next = { ...target, ...change };
    auditRevise('mood.change', { source, previous: target, target: next, timeSeconds });
    setTarget(next);
    setPickingMood(false);
  };

  const pending = view.pending;
  const canReset = !!(view.canUndo || view.canRedo || pending || view.failure);
  const resetToBaseline = () => {
    if (!window.confirm('Restore the original score and mood trajectory? All edits and undo/redo history will be discarded. Your video will stay loaded.')) return;
    setDraft(null);
    setShowReference(false);
    setPickingMood(false);
    session.reset('reset to baseline');
  };
  const latest = view.paints.at(-1);
  const moodSource = view.assessments.at(-1)?.source;
  const shown = draft ?? pending?.paint ?? view.failure?.paint ?? latest;
  const status = draft ? 'Release to revise' : pending ? {
    revising: 'Revising…', rendering: 'Rendering…', analyzing: 'Analyzing mood…', loading: 'Loading take…',
  }[pending.phase] : view.failure ? 'Revision failed' : latest ? `Take ${view.paints.length + 1} active` : 'Original take active';

  return (
    <>
      <section className="stage revise-stage">
        <ReferenceTeleprompt key={`cue:${video}`} sampleMood={sampleLiveMood} palette={palette}
          placeholder={video ? trajectoryPlaceholder : 'Load a video to follow along. This panel will describe what the music is doing at each moment.'} />
        <div className="revise-video">
          <VideoPane key={video} fixed frameDrag transportBelow onDuration={(seconds) => setMetadata({ video, seconds })} />
        </div>
      </section>
      <ReviseMoodPanel target={target} palette={palette} picking={pickingMood}
        onChange={changeTarget} prompt={prompt} onPromptChange={setPrompt} />
      <section className="revise-bar" aria-label="Revision status and history">
        {tools}
        <div className="revise-readout">
          <div>
            <div role="status" aria-live={draft ? 'off' : 'polite'} aria-atomic="true">
              <b>{status}</b>{shown && <> <span className="revise-swatch" style={{ background: wheelColor(shown.target.v, shown.target.a) }} />
                <span className="revise-time">{paintLabel(shown)}</span> <span className="dim">· {shown.tensionCurve ? 'drawn tension target' : `target tension ${shown.target.t.toFixed(2)}`}</span></>}
            </div>
            <div className="dim revise-detail">
              {pending ? 'You can keep watching or seek in the current take.' : view.failure && !draft ? <>
                  {explainRevisionError(view.failure.error)} <code title={view.failure.requestId}>Log ref: {view.failure.requestId.slice(0, 8)}</code>
                </>
                : video && trajectoryPlaceholder ? 'The mood trajectory appears when the video is ready.'
                  : tool === 'tension' && limit > 0 && !pickingMood ? 'Draw higher for more tension, lower for less. Release to revise the music.'
                  : showReference ? 'Showing the original mood trajectory.'
                  : moodSource === 'predicted' ? 'Predicted mood · based on the revised score, not the rendered audio.'
                  : moodSource === 'assessed' ? 'Assessed mood · based on the rendered audio.'
                  : limit > 0 ? (tool === 'mood' ? `Pick a mood and drag on the Mood trajectory (up to ${MAX_PAINT_SECONDS} s).`
                    : 'Turn on Paint mood to revise a passage.')
                  : 'Load a video to select a passage.'}
            </div>
          </div>
        </div>
        <div className="revise-actions">
          <button aria-pressed={showReference} disabled={!!trajectoryPlaceholder}
            title="Compare with the original mood trajectory; audio stays on the current take"
            onClick={() => {
              auditRevise('trajectory.show_reference', { showReference: !showReference });
              setShowReference(!showReference);
            }}>Show reference</button>
          {pending ? <button onClick={() => session.cancel()}>Cancel</button> : view.failure && <button onClick={session.retry}>{view.failure.retryAnalysis ? 'Retry analysis' : 'Retry'}</button>}
          <button disabled={!view.canUndo} onClick={() => session.step(-1)}>Undo</button>
          <button disabled={!view.canRedo} onClick={() => session.step(1)}>Redo</button>
          <button type="button" disabled={!canReset} onClick={resetToBaseline}>Reset to baseline</button>
        </div>
      </section>
      <Timeline readOnly trajectory={trajectory} trajectoryPlaceholder={trajectoryPlaceholder}
        trajectoryLoading={!!video && !!trajectoryPlaceholder} trajectoryView={{ ...trajectoryView,
        pickMood: pickingMood ? (point, time) => changeTarget(point, 'trajectory picker', time) : undefined }}
        trajectoryPaint={{ gestureKey: `${video}:${view.sessionId}:${view.revision}`, tool, view, limit, target, takeMoodAt, prompt, draft,
          onDraft: setDraft, onSubmit: (paint, strokeId) => void session.submit(paint, { strokeId }) }} />
    </>
  );
}

function SessionTranscript({ session }: { session: ReviseSession<HTMLAudioElement> }) {
  const id = useSyncExternalStore(session.subscribe, () => session.getSnapshot().sessionId);
  return <AgentTranscript key={id} sessionId={id} />;
}

export function ReviseApp() {
  const [ready, setReady] = useState<{ session: ReviseSession<HTMLAudioElement>; referenceEnd: number; drawTension: boolean }>();
  const [error, setError] = useState('');
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [tool, setTool] = useState<TrajectoryTool | null>('mood');
  const [pickingMood, setPickingMood] = useState(false);
  const selectedTool = pickingMood ? null : tool;
  const toggleTool = (mode: TrajectoryTool) => {
    setPickingMood(false);
    setTool(selectedTool === mode ? null : mode);
  };
  const video = useStore((s) => s.video?.url ?? '');
  const frameStatus = useStore((s) => s.analysis.status);
  const [waitedForVideo, setWaitedForVideo] = useState('');
  useEffect(() => {
    if (!video) return;
    const hold = window.setTimeout(() => setWaitedForVideo(video), DEMO_ANALYSIS_MIN_MS);
    return () => window.clearTimeout(hold);
  }, [video]);
  // Frame previews are real; the score's mood is prerecorded, so a thumbnail error needn't block it.
  const trajectoryReady = !!video && waitedForVideo === video && (frameStatus === 'done' || frameStatus === 'error');
  const trajectoryPlaceholder = !video ? 'Load a video to generate a mood trajectory.'
    : trajectoryReady ? undefined : 'Analyzing video…';
  const tools = (
    <nav className="revise-tools" aria-label="Tools">
      <button type="button" className="rail-btn" aria-pressed={selectedTool === 'mood'} disabled={!trajectoryReady}
        title={selectedTool === 'mood' ? 'Turn off painting to seek by dragging' : 'Drag on the Mood trajectory to paint a revision'}
        onClick={() => toggleTool('mood')}>
        <span className="rail-icon"><BrushIcon fontSize="inherit" /></span>
        Paint mood
      </button>
      {ready?.drawTension && <button type="button" className="rail-btn" aria-pressed={selectedTool === 'tension'} disabled={!trajectoryReady}
        title="Draw target tension on the Mood trajectory, then release to revise the music" onClick={() => toggleTool('tension')}>
        <span className="rail-icon"><DrawIcon fontSize="inherit" /></span>
        Draw tension curve
      </button>}
      <button type="button" className="rail-btn" aria-pressed={pickingMood} disabled={!trajectoryReady}
        title="Click the Mood trajectory to use its mood as the Paint Mood target (Esc cancels)"
        onClick={() => setPickingMood(!pickingMood)}>
        <span className="rail-icon"><ColorizeIcon fontSize="inherit" /></span>
        Pick from trajectory
      </button>
    </nav>
  );

  useEffect(() => {
    const abort = new AbortController();
    let session: ReviseSession<HTMLAudioElement> | undefined;
    const audio = fixedPlayer!;
    const unbind = bindReviseAudit(() => {
      const state = useStore.getState();
      return {
        ...session?.auditContext(), video: state.video?.name ?? null, videoMuted: state.videoMuted,
        timelineDurationSeconds: state.history.present.duration, zoom: state.zoom,
        playheadSeconds: player.now(), playing: player.isPlaying(), volume: state.settings.volume,
      };
    });
    const pageHide = (event: PageTransitionEvent) => {
      auditRevise('page.hide', { persisted: event.persisted });
      if (event.persisted) session?.cancel('page hidden');
      else session?.reset('page closed');
      flushReviseAuditOnExit();
    };
    window.addEventListener('pagehide', pageHide);
    void (async () => {
      const response = await fetch(`${BASE}/score.phraseslice`, { headers: reviseAuditHeaders(), signal: abort.signal });
      if (!response.ok || !response.headers.get('Content-Type')?.includes('text/plain')) {
        const status = await response.json().catch(() => null);
        throw new Error(status?.error ?? 'Revise needs the Vite dev server. Run npm run prepare:revise first.');
      }
      const moodTrajectory = parsePhraseSliceTrajectory(await response.text());
      const original = await audio.prepareScore(`${BASE}/score.wav`, abort.signal);
      if (abort.signal.aborted) { audio.discardScore(original); return; }
      session = new ReviseSession(original, {
        request: requestRevision,
        prepare: (url, signal) => audio.prepareScore(url, signal),
        select: (take) => audio.selectScore(take),
        discard: (take) => audio.discardScore(take),
        cancel: cancelRevision,
        close: closeRevisionSession,
        audit: auditRevise,
      });
      useStore.getState().edit((doc) => ({ ...doc, duration: moodTrajectory.duration_seconds, moodTrajectory }));
      setReady({ session, referenceEnd: moodTrajectory.duration_seconds, drawTension: response.headers.get(TENSION_CURVE_HEADER) === '1' });
      auditRevise('page.ready', { referenceDurationSeconds: moodTrajectory.duration_seconds });
    })().catch((err: unknown) => {
      if (!abort.signal.aborted) {
        const message = err instanceof Error ? err.message : 'Could not load the score.';
        setError(message);
        auditRevise('page.error', { message });
      }
    });
    return () => {
      window.removeEventListener('pagehide', pageHide);
      abort.abort();
      session?.reset('app unmounted');
      unbind();
    };
  }, []);

  return (
    <div className="app revise-app">
      <header className="topbar">
        <span className="topbar-brand">Arc Score</span>
        <span className="revise-badge">Revise</span>
        {ready && video && <>
          <button onClick={pickVideo}>Change video…</button>
          <VideoFileControls />
        </>}
        {ready && <button className="agent-transcript-toggle" aria-pressed={transcriptOpen}
          onClick={() => setTranscriptOpen(open => !open)}>Agent transcript</button>}
        {ready && <>
          <button type="button" popoverTarget="revise-help" aria-label="Keyboard shortcuts" title="Keyboard shortcuts">?</button>
          <div id="revise-help" popover="auto" className="revise-help help">
            <b>Space</b> play/pause · <b>Click</b> ruler to seek · <b>Ctrl+wheel</b> zoom · <b>Esc</b> cancel
            <p>This demo uses a prerecorded mood trajectory.</p>
          </div>
        </>}
      </header>
      <main className="main">
        {ready ? <div className={`revise-editor${transcriptOpen ? ' show-transcript' : ''}`}>
          <PaintEditor session={ready.session} referenceEnd={ready.referenceEnd} trajectoryPlaceholder={trajectoryPlaceholder}
            tool={tool} tools={tools} pickingMood={pickingMood} setPickingMood={setPickingMood} />
          {transcriptOpen && <SessionTranscript session={ready.session} />}
        </div> : <p className="help" role="status">{error || 'Loading the original take…'}</p>}
      </main>
      <Notice />
    </div>
  );
}
