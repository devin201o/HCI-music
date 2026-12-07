import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { fixedPlayer, player, usePlayhead } from '../audio/instance';
import type { MoodPoint } from '../config/moodSpace';
import { MAX_PAINT_SECONDS, REVISE_API, SCORE_END_TICK, TICKS_PER_SECOND, explainRevisionError, paintLabel, type Paint } from '../model/revise';
import { parsePhraseSliceTrajectory } from '../model/trajectory';
import { ReviseSession } from '../state/reviseSession';
import { useStore } from '../state/store';
import { Notice } from './App';
import { AgentTranscript } from './AgentTranscript';
import { ReviseMoodPanel } from './ReviseMoodPanel';
import { ReferenceTeleprompt } from './ReferenceTeleprompt';
import { pickVideo } from './loadVideo';
import { wheelColor } from './moodPalette';
import { cancelRevision, closeRevisionSession, requestRevision } from './reviseClient';
import { auditRevise, bindReviseAudit, flushReviseAuditOnExit, reviseAuditHeaders } from './reviseAuditClient';
import { Timeline } from './timeline/Timeline';
import { moodAtTime } from './timeline/TrajectoryLayer';
import { VideoPane } from './VideoPane';

const BASE = `${REVISE_API}/baseline`;

function PaintEditor({ session, referenceEnd }: { session: ReviseSession<HTMLAudioElement>; referenceEnd: number }) {
  const view = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [target, setTarget] = useState<MoodPoint>({ v: 0, a: 0, t: 0.35 });
  const [followMood, setFollowMood] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [draft, setDraft] = useState<Paint | null>(null);
  const [showReference, setShowReference] = useState(false);
  const [pickingMood, setPickingMood] = useState(false);
  const [metadata, setMetadata] = useState<{ video: string; seconds: number }>();
  const video = useStore((s) => s.video?.url ?? '');
  const trajectory = useStore(s => s.history.present.moodTrajectory);
  const lastVideo = useRef(video);
  const limit = video && metadata?.video === video ? Math.min(metadata.seconds, referenceEnd, SCORE_END_TICK / TICKS_PER_SECOND) : 0;

  useLayoutEffect(() => {
    if (lastVideo.current !== video) {
      lastVideo.current = video;
      setDraft(null);
      setShowReference(false);
      setPickingMood(false);
      session.reset(video ? 'video changed' : 'video removed');
      if (!video) useStore.getState().setVideoDuration(referenceEnd, true);
    }
  }, [video, session, referenceEnd]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pickingMood) { setPickingMood(false); return; }
        if (session.getSnapshot().pending) { session.cancel('escape'); return; }
      }
      if ((e.target as Element | null)?.closest('button,input,textarea,select,a,[contenteditable],[data-agent-transcript]')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        auditRevise('transport.toggle', { source: 'space', desiredPlaying: !player.isPlaying() });
        player.toggle();
      }
      if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        session.step(e.shiftKey || e.key.toLowerCase() === 'y' ? 1 : -1, e.key);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [session, pickingMood]);

  const { assessments: applied } = view;
  const trajectoryView = { applied, showReference };
  const sampleLiveTarget = useCallback((time: number) => trajectory
    ? moodAtTime(trajectory, Math.min(time, trajectory.duration_seconds), { applied, showReference }) ?? target : target,
  [trajectory, applied, showReference, target]);
  const liveTargetAt = followMood ? sampleLiveTarget : undefined;
  const getTarget = () => liveTargetAt?.(usePlayhead.getState().time) ?? target;
  const changeTarget = (change: Partial<MoodPoint>, source: string, timeSeconds?: number) => {
    const previous = getTarget();
    const next = { ...previous, ...change };
    auditRevise('mood.change', { source, previous, target: next, timeSeconds });
    setTarget(next);
    setFollowMood(false);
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
        <div className="revise-video">
          <VideoPane key={video} fixed onDuration={(seconds) => setMetadata({ video, seconds })} />
          {video && <ReferenceTeleprompt />}
        </div>
        <ReviseMoodPanel target={target} liveTargetAt={liveTargetAt} onFollowChange={live => {
          auditRevise('mood.follow', { live });
          setFollowMood(live);
          if (live) setPickingMood(false);
        }} picking={pickingMood} togglePicker={() => setPickingMood(!pickingMood)}
          onChange={changeTarget} prompt={prompt} onPromptChange={setPrompt} />
      </section>
      <section className="revise-bar" aria-label="Revision status and history">
        <div className="revise-readout">
          <div>
            <div role="status" aria-live={draft ? 'off' : 'polite'} aria-atomic="true">
              <b>{status}</b>{shown && <> <span className="revise-swatch" style={{ background: wheelColor(shown.target.v, shown.target.a) }} />
                <span className="revise-time">{paintLabel(shown)}</span> <span className="dim">· target tension {shown.target.t.toFixed(2)}</span></>}
            </div>
            <div className="dim revise-detail">
              {pending ? 'You can keep watching or seek in the current take.' : view.failure && !draft ? <>
                  {explainRevisionError(view.failure.error)} <code title={view.failure.requestId}>Log ref: {view.failure.requestId.slice(0, 8)}</code>
                </>
                : showReference ? 'Showing the original mood trajectory.'
                  : moodSource === 'predicted' ? 'Predicted mood · based on the revised score, not the rendered audio.'
                  : moodSource === 'assessed' ? 'Assessed mood · based on the rendered audio.'
                  : limit > 0 ? `Pick a mood and drag on the Mood trajectory (up to ${MAX_PAINT_SECONDS} s).`
                  : 'Load a video to select a passage.'}
            </div>
          </div>
        </div>
        <div className="revise-actions">
          <button aria-pressed={showReference} title="Compare with the original mood trajectory; audio stays on the current take"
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
      <Timeline readOnly trajectoryView={{ ...trajectoryView,
        pickMood: pickingMood ? (point, time) => changeTarget(point, 'trajectory picker', time) : undefined }}
        trajectoryPaint={{ gestureKey: `${video}:${view.sessionId}:${view.revision}`, view, limit, getTarget, prompt, draft,
          onDraft: setDraft, onSubmit: (paint, strokeId) => void session.submit(paint, { strokeId }) }} />
    </>
  );
}

function SessionTranscript({ session }: { session: ReviseSession<HTMLAudioElement> }) {
  const id = useSyncExternalStore(session.subscribe, () => session.getSnapshot().sessionId);
  return <AgentTranscript key={id} sessionId={id} />;
}

export function ReviseApp() {
  const [ready, setReady] = useState<{ session: ReviseSession<HTMLAudioElement>; referenceEnd: number }>();
  const [error, setError] = useState('');
  const [transcriptOpen, setTranscriptOpen] = useState(true);
  const hasVideo = useStore((s) => !!s.video);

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
        throw new Error(status?.error ?? 'Revise needs the Vite dev server. Run pnpm prepare:revise first.');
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
      setReady({ session, referenceEnd: moodTrajectory.duration_seconds });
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
        {ready && hasVideo && <button onClick={pickVideo}>Change video…</button>}
        {ready && <button className="agent-transcript-toggle" aria-pressed={transcriptOpen}
          onClick={() => setTranscriptOpen(open => !open)}>Agent transcript</button>}
      </header>
      <main className={`main${ready && transcriptOpen ? ' revise-with-transcript' : ''}`}>
        {ready ? <>
          <div className="revise-editor"><PaintEditor session={ready.session} referenceEnd={ready.referenceEnd} /></div>
          {transcriptOpen && <SessionTranscript session={ready.session} />}
        </> : <p className="help" role="status">{error || 'Loading the original take…'}</p>}
      </main>
      {ready && <footer className="help"><b>Space</b> play/pause · <b>Click</b> ruler to seek · <b>Ctrl+wheel</b> zoom · <b>Esc</b> cancel</footer>}
      <Notice />
    </div>
  );
}
