import { useEffect, useState } from 'react';
import { fixedPlayer, player } from '../audio/instance';
import { wizardAsset } from '../config/wizard';
import { parseTrajectory } from '../model/trajectory';
import { useStore } from '../state/store';
import { Notice } from './App';
import { pickVideo } from './loadVideo';
import { Timeline } from './timeline/Timeline';
import { VideoPane } from './VideoPane';

let assets: ReturnType<typeof loadAssets> | undefined;
async function loadAssets() {
  const response = await fetch(wizardAsset('trajectory.json'));
  if (!response.ok) throw new Error('The reference trajectory isn’t installed.');
  let trajectory;
  try { trajectory = parseTrajectory(await response.json()); }
  catch (err) { throw new Error('Could not read the reference trajectory. Check public/wizard/trajectory.json.', { cause: err }); }
  await fixedPlayer!.loadScore(wizardAsset('score.wav'));
  return trajectory;
}

export function WizardApp() {
  const [status, setStatus] = useState<{ ready: boolean; error?: string }>({ ready: false });
  const hasVideo = useStore((s) => !!s.video);

  useEffect(() => {
    let active = true;
    assets ??= loadAssets();
    void assets.then((moodTrajectory) => {
      if (!active) return;
      useStore.getState().edit((doc) => ({ ...doc, duration: moodTrajectory.duration_seconds, moodTrajectory }));
      setStatus({ ready: true });
    }).catch((err) => {
      if (active) setStatus({ ready: false, error: err instanceof Error ? err.message : 'Could not load the demo.' });
    });
    const key = (e: KeyboardEvent) => {
      // Respect native keyboard activation on buttons and controls.
      if (e.code !== 'Space' || (e.target as Element | null)?.closest('button,input,textarea,select,a')) return;
      e.preventDefault();
      player.toggle();
    };
    window.addEventListener('keydown', key);
    return () => { active = false; window.removeEventListener('keydown', key); };
  }, []);

  return (
    <div className="app">
      <header className="topbar">
        <span className="topbar-brand">Arc Score</span>
        {status.ready && hasVideo && <button onClick={pickVideo}>Change video…</button>}
      </header>
      <main className="main">
        {!status.ready ? <p className="help" role="status">{status.error ?? 'Loading score…'}</p> : (
          <>
            <section className="stage"><VideoPane fixed /></section>
            <Timeline readOnly />
          </>
        )}
      </main>
      {status.ready && <footer className="help">
        <b>Space</b> play/pause · <b>Click</b> timeline to seek · <b>Ctrl+wheel</b> zoom
      </footer>}
      <Notice />
    </div>
  );
}
