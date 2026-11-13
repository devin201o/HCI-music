import { useEffect, useRef } from 'react';
import { cancelAutoDraft, runAutoDraft } from '../analysis/run';
import { player } from '../audio/instance';
import { useStore } from '../state/store';

export function VideoPane() {
  const video = useStore((s) => s.video);
  const expected = useStore((s) => s.expectedVideoName);
  const muted = useStore((s) => s.videoMuted);
  const ref = useRef<HTMLVideoElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const store = useStore.getState;

  // Hand the element to the player: from here on it is the master clock.
  useEffect(() => {
    if (!video) {
      player.attachVideo(null);
      cancelAutoDraft();
      return;
    }
    player.attachVideo(ref.current);
    return () => player.attachVideo(null);
  }, [video]);

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    player.pause();
    store().setVideo({ url: URL.createObjectURL(file), name: file.name });
  };

  return (
    <div className="video-pane">
      <div className="video-frame">
        {video ? (
          <video
            ref={ref}
            src={video.url}
            muted={muted}
            playsInline
            preload="auto"
            onClick={() => player.toggle()}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) {
                store().setVideoDuration(d);
                void runAutoDraft();
              }
            }}
            onError={() => {
              store().notify('This video could not be played by the browser. Try an MP4 (H.264) or WebM file.');
              store().setVideo(null);
            }}
          />
        ) : (
          <div className="video-empty">
            <p className="big">No video</p>
            <p>
              {expected
                ? `This project was made with "${expected}". Select it again to continue with the picture.`
                : 'Load a clip to score it, or work on the blank timeline below.'}
            </p>
            <button className="primary" onClick={() => fileInput.current?.click()}>Load video…</button>
          </div>
        )}
      </div>
      <div className="video-controls">
        <button onClick={() => fileInput.current?.click()}>{video ? 'Change video…' : 'Load video…'}</button>
        {video && (
          <>
            <span className="dim file-name" title={video.name}>{video.name}</span>
            <label className="check">
              <input type="checkbox" checked={muted} onChange={(e) => store().setVideoMuted(e.target.checked)} />
              Mute the video's own sound
            </label>
            <button
              onClick={() => {
                player.pause();
                store().setVideo(null);
              }}
            >
              Remove video
            </button>
          </>
        )}
        <input ref={fileInput} type="file" accept="video/*" hidden onChange={onFile} />
      </div>
    </div>
  );
}
