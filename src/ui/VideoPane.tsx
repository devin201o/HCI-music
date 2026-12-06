import { useEffect, useRef } from 'react';
import { cancelAutoDraft, runAutoDraft } from '../analysis/run';
import { player } from '../audio/instance';
import { useStore } from '../state/store';
import { pickVideo } from './loadVideo';
import { auditRevise } from './reviseAuditClient';
import { Transport } from './Transport';

export function VideoPane({ fixed = false, onDuration }: { fixed?: boolean; onDuration?: (seconds: number) => void }) {
  const video = useStore((s) => s.video);
  const expected = useStore((s) => s.expectedVideoName);
  const muted = useStore((s) => s.videoMuted);
  const ref = useRef<HTMLVideoElement>(null);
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
            onClick={() => {
              auditRevise('transport.toggle', { source: 'video', desiredPlaying: !player.isPlaying() });
              player.toggle();
            }}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) {
                store().setVideoDuration(d, fixed);
                onDuration?.(d);
                auditRevise('video.metadata', { name: video.name, durationSeconds: d,
                  width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight });
                void runAutoDraft({ previewOnly: fixed }).then(() => {
                  const state = store();
                  if (state.video?.url === video.url) auditRevise('video.preview', {
                    analysis: state.analysis, cuts: state.cuts, thumbnailCount: state.thumbs.length,
                  });
                });
              }
            }}
            onError={(e) => {
              auditRevise('video.error', { code: e.currentTarget.error?.code, message: e.currentTarget.error?.message });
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
                : fixed ? 'Load an MP4 to see it with the score.' : 'Load a clip to score it, or work on the blank timeline below.'}
            </p>
            <button className="primary" onClick={pickVideo}>Load video…</button>
          </div>
        )}
        <Transport disabled={fixed && !video} />
      </div>
      <div className="video-controls">
        {video && (
          <>
            <span className="dim file-name" title={video.name}>{video.name}</span>
            <label className="check">
              <input type="checkbox" checked={muted} onChange={(e) => {
                const muted = e.target.checked;
                auditRevise('video.mute', { muted });
                store().setVideoMuted(muted);
              }} />
              Mute the video's own sound
            </label>
            <button
              onClick={() => {
                auditRevise('video.remove', { name: video.name });
                player.pause();
                store().setVideo(null);
              }}
            >
              Remove video
            </button>
          </>
        )}
      </div>
    </div>
  );
}
