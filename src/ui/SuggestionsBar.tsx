import { runAutoDraft } from '../analysis/run';
import { useStore } from '../state/store';

/** Status of the auto-draft and the accept-all / dismiss-all controls. */
export function SuggestionsBar() {
  const video = useStore((s) => s.video);
  const analysis = useStore((s) => s.analysis);
  const suggestions = useStore((s) => s.suggestions);
  const store = useStore.getState;
  if (!video) return null;

  const cuts = suggestions.filter((s) => s.kind === 'marker').length;
  const points = suggestions.length - cuts;

  return (
    <div className="suggestions">
      <span className="badge">Draft</span>
      {analysis.status === 'running' && (
        <>
          <span>Looking at the video… {Math.round(analysis.progress * 100)}%</span>
          <progress value={analysis.progress} max={1} />
        </>
      )}
      {analysis.status === 'error' && <span className="error">{analysis.message}</span>}
      {analysis.status === 'done' && suggestions.length > 0 && (
        <>
          <span>
            Suggested from the video: <b>{cuts}</b> transition{cuts === 1 ? '' : 's'} at likely cuts and an intensity curve of{' '}
            <b>{points}</b> point{points === 1 ? '' : 's'} from motion. They are shown dashed on the timeline and change nothing
            until you accept them.
          </span>
          <button className="accept" onClick={() => store().acceptAll()}>Accept all</button>
          <button onClick={() => store().dismissAll()}>Dismiss all</button>
        </>
      )}
      {analysis.status === 'done' && suggestions.length === 0 && <span className="dim">No suggestions pending.</span>}
      {analysis.status !== 'running' && (
        <button onClick={() => void runAutoDraft()} title="Analyse the video again and show fresh suggestions">
          Suggest again
        </button>
      )}
    </div>
  );
}
