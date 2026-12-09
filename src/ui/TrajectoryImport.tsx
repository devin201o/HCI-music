import { useRef, useState } from 'react';
import cartoonScore from '../../scripts/revise/fixtures/phraseslices_score.txt?url';
import { setDuration } from '../model/edits';
import { parsePhraseSliceTrajectory, parseTrajectory, type MoodTrajectory } from '../model/trajectory';
import { useStore } from '../state/store';

export function TrajectoryImport() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const imported = useStore((s) => !!s.history.present.moodTrajectory);

  const load = (trajectory: MoodTrajectory) => {
    const store = useStore.getState();
    const ok = store.edit((doc) => ({
      ...(!store.video && doc.duration < trajectory.duration_seconds ? setDuration(doc, trajectory.duration_seconds) : doc),
      moodTrajectory: trajectory,
    }));
    if (!ok) throw new Error('Could not extend the locked timeline. Set its length before importing.');
    if (store.video && trajectory.duration_seconds > store.history.present.duration) {
      store.notify('Reference imported. Its tail is outside the video timeline.');
    }
    dialog.current?.close();
  };

  return (
    <>
      <button className="topbar-btn" onClick={() => { setError(''); dialog.current?.showModal(); }}>
        Mood reference
      </button>
      <dialog ref={dialog} className="mood-space trajectory-dialog" aria-label="Import a mood trajectory">
        <h2>Mood reference</h2>
        <p className="ms-note">Paste a mood trajectory JSON to show its colors behind the intensity curve and its tension as a dashed line. This won’t change the generated score.</p>
        <form onSubmit={(e) => {
          e.preventDefault();
          try { load(parseTrajectory(JSON.parse(text))); }
          catch (err) { setError(err instanceof Error ? err.message : 'Could not import the trajectory.'); }
        }}>
          <textarea aria-label="Mood trajectory JSON" value={text} spellCheck={false} onChange={(e) => { setText(e.target.value); setError(''); }} />
          {error && <p role="alert">{error}</p>}
          <div className="ms-row">
            <button type="submit" className="primary" disabled={!text.trim()}>Import</button>
            <button type="button" onClick={async () => {
              try {
                const response = await fetch(cartoonScore);
                if (!response.ok) throw new Error('Could not load the example.');
                load(parsePhraseSliceTrajectory(await response.text()));
              }
              catch (err) { setError(err instanceof Error ? err.message : 'Could not load the example.'); }
            }}>Try cartoon example</button>
            {imported && <button type="button" onClick={() => {
              useStore.getState().edit((doc) => ({ ...doc, moodTrajectory: undefined }));
              dialog.current?.close();
            }}>Remove</button>}
            <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
          </div>
        </form>
      </dialog>
    </>
  );
}
