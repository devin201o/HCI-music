import BrushIcon from '@mui/icons-material/Brush';
import ColorizeIcon from '@mui/icons-material/ColorizeOutlined';
import DrawIcon from '@mui/icons-material/Draw';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { demoVideoKey } from '../analysis/framePreviewCache';
import { fixedPlayer, player } from '../audio/instance';
import type { MoodPoint } from '../config/moodSpace';
import { BASE_REVISION, MAX_PAINT_SECONDS, REVISE_API, SCORE_END_TICK, TICKS_PER_SECOND, explainRevisionError, paintLabel, type Paint } from '../model/revise';
import { REPLAY_ADDENDUM, REPLAY_ADDENDUM_RANGE, REPLAY_HEADER, REPLAY_HINT, REPLAY_RANGE, REPLAY_TENSION_CURVE,
  REPLAY_TENSION_HINT, REPLAY_TENSION_RANGE, REPLAY_VIDEO_IDENTITY, snapReplayPaint, snapReplayTension } from '../model/reviseReplay';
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
const REPLAY_AXIS_RANGES = [
  { ...REPLAY_TENSION_RANGE, label: 'Draw tension curve', shortLabel: 'Tension' },
  { ...REPLAY_ADDENDUM_RANGE, label: 'Wicked glee', shortLabel: 'Glee' },
  { ...REPLAY_RANGE, label: 'Wry amusement', shortLabel: 'Wry' },
].map(({ startTick, endTick, ...label }) => ({ start: startTick / TICKS_PER_SECOND, end: endTick / TICKS_PER_SECOND, ...label }));

function PaintEditor({ session, referenceEnd, trajectoryPlaceholder, replay, tool, tools, pickingMood, setPickingMood }: {
  session: ReviseSession<HTMLAudioElement>;
  referenceEnd: number;
  trajectoryPlaceholder?: string;
  replay: boolean;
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
  const [tensionRetry, setTensionRetry] = useState(false);
  const [showReference, setShowReference] = useState(false);
  const [metadata, setMetadata] = useState<{ video: string; seconds: number }>();
  const video = useStore((s) => s.video?.url ?? '');
  const reference = useStore(s => s.history.present.moodTrajectory);
  const takeTrajectory = view.moodBase ?? reference;
  const trajectory = trajectoryPlaceholder ? undefined : showReference ? reference : takeTrajectory;
  const lastVideo = useRef(video);
  const limit = !trajectoryPlaceholder && video && metadata?.video === video
    ? Math.min(metadata.seconds, referenceEnd, SCORE_END_TICK / TICKS_PER_SECOND) : 0;

  useEffect(() => setTensionRetry(false), [video, tool, view.revision]);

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
  const guide = replay && tool === 'tension' && view.revision === BASE_REVISION && !prompt.trim()
    && limit * TICKS_PER_SECOND >= REPLAY_TENSION_RANGE.endTick ? REPLAY_TENSION_CURVE : undefined;
  const submit = (paint: Paint, strokeId: string) => {
    if (replay && paint.tensionCurve) {
      const snapped = snapReplayTension(paint, view.revision, limit);
      if (!snapped) { setTensionRetry(true); return; }
      paint = snapped;
      setTensionRetry(false);
    }
    void session.submit(paint, { strokeId });
  };
  const status = draft ? 'Release to revise' : pending ? {
    revising: 'Revising…', rendering: 'Rendering…', analyzing: 'Analyzing mood…', loading: 'Loading take…',
  }[pending.phase] : tensionRetry ? 'Try the replay curve again' : view.failure ? 'Revision failed' : latest ? `Take ${view.paints.length + 1} active` : 'Original take active';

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
        onChange={changeTarget} prompt={prompt} onPromptChange={setPrompt}
        promptCompletion={replay && view.revision === BASE_REVISION ? REPLAY_ADDENDUM : undefined} />
      <section className="revise-bar" aria-label="Revision status and history">
        {tools}
        <div className="revise-readout">
          <div>
            <div role="status" aria-live={draft ? 'off' : 'polite'} aria-atomic="true">
              <b>{status}</b>{shown && <> <span className="revise-swatch" style={{ background: wheelColor(shown.target.v, shown.target.a) }} />
                <span className="revise-time">{paintLabel(shown)}</span> <span className="dim">· {shown.tensionCurve ? 'drawn tension target' : `target tension ${shown.target.t.toFixed(2)}`}</span></>}
            </div>
            <div className="dim revise-detail">
              {pending ? 'You can keep watching or seek in the current take.' : tensionRetry && !draft ? REPLAY_TENSION_HINT : view.failure && !draft ? <>
                  {explainRevisionError(view.failure.error)} <code title={view.failure.requestId}>Log ref: {view.failure.requestId.slice(0, 8)}</code>
                </>
                : video && trajectoryPlaceholder ? 'The mood trajectory appears when the video is ready.'
                  : tool === 'tension' && limit > 0 && !pickingMood ? (replay ? REPLAY_TENSION_HINT : 'Draw higher for more tension, lower for less. Release to revise the music.')
                  : showReference ? 'Showing the original mood trajectory.'
                  : moodSource === 'predicted' ? 'Predicted mood · based on the revised score, not the rendered audio.'
                  : moodSource === 'assessed' ? 'Assessed mood · based on the rendered audio.'
                  : replay && limit > 0 ? REPLAY_HINT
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
        axisRanges={replay && video ? REPLAY_AXIS_RANGES : undefined}
        trajectoryLoading={!!video && !!trajectoryPlaceholder} trajectoryView={{ ...trajectoryView,
        pickMood: pickingMood ? (point, time) => changeTarget(point, 'trajectory picker', time) : undefined }}
        trajectoryPaint={{ gestureKey: `${video}:${view.sessionId}:${view.revision}`, tool, view, limit, target, takeMoodAt, prompt, draft,
          snapPaint: replay ? paint => snapReplayPaint(paint, view.revision, limit) : undefined, tensionGuide: guide,
          onDraft: setDraft, onSubmit: submit }} />
    </>
  );
}

function SessionTranscript({ session }: { session: ReviseSession<HTMLAudioElement> }) {
  const id = useSyncExternalStore(session.subscribe, () => session.getSnapshot().sessionId);
  return <AgentTranscript key={id} sessionId={id} />;
}

export function ReviseApp() {
  const [replay] = useState(() => new URLSearchParams(window.location.search).get('replay') === 'true');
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
  // The preview run owns the loading clock for both lanes. A thumbnail error doesn't block the prerecorded mood.
  const trajectoryReady = !!video && (frameStatus === 'done' || frameStatus === 'error');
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
      const query = replay ? '?replay=true' : '';
      const response = await fetch(`${BASE}/score.phraseslice${query}`,
        { headers: reviseAuditHeaders(), signal: abort.signal });
      if (!response.ok || !response.headers.get('Content-Type')?.includes('text/plain')) {
        const status = await response.json().catch(() => null);
        throw new Error(status?.error ?? 'Revise needs the Vite dev server. Run npm run prepare:revise first.');
      }
      if (replay && response.headers.get(REPLAY_HEADER) !== '1') throw new Error('This server did not enable replay.');
      const moodTrajectory = parsePhraseSliceTrajectory(await response.text());
      const original = await audio.prepareScore(`${BASE}/score.wav${query}`, abort.signal);
      if (abort.signal.aborted) { audio.discardScore(original); return; }
      const durable = response.headers.get(TENSION_CURVE_HEADER) === '1';
      session = new ReviseSession(original, {
        request: async (intent, signal, onProgress, analysisRetry) => {
          if (replay) {
            const file = useStore.getState().video?.file;
            if (!file || file.size !== REPLAY_VIDEO_IDENTITY[1]) throw new Error('Load the original demo clip to use replay.');
            intent = { ...intent, replayVideoKey: await demoVideoKey(file, REPLAY_VIDEO_IDENTITY) };
            signal.throwIfAborted();
          }
          if (durable && !analysisRetry) setTranscriptOpen(true);
          return requestRevision(intent, signal, onProgress, analysisRetry);
        },
        prepare: (url, signal) => audio.prepareScore(url, signal),
        select: (take) => audio.selectScore(take),
        discard: (take) => audio.discardScore(take),
        cancel: intent => cancelRevision(intent, replay),
        close: closeRevisionSession,
        audit: auditRevise,
      });
      useStore.getState().edit((doc) => ({ ...doc, duration: moodTrajectory.duration_seconds, moodTrajectory }));
      setReady({ session, referenceEnd: moodTrajectory.duration_seconds, drawTension: durable });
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
  }, [replay]);

  return (
    <div className="app revise-app">
      <header className="topbar">
        <span className="topbar-brand">Thalia</span>
        <span className="revise-badge">{replay ? 'Revise · Replay' : 'Revise'}</span>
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
          <PaintEditor session={ready.session} referenceEnd={ready.referenceEnd} trajectoryPlaceholder={trajectoryPlaceholder} replay={replay}
            tool={tool} tools={tools} pickingMood={pickingMood} setPickingMood={setPickingMood} />
          {transcriptOpen && <SessionTranscript session={ready.session} />}
        </div> : <p className="help" role="status">{error || 'Loading the original take…'}</p>}
      </main>
      <Notice />
    </div>
  );
}
