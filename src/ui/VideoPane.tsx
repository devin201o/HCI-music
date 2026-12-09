import { useEffect, useRef, useState } from 'react';
import { cancelAutoDraft, runAutoDraft } from '../analysis/run';
import { player } from '../audio/instance';
import { useStore } from '../state/store';
import { loadVideo, pickVideo } from './loadVideo';
import { auditRevise } from './reviseAuditClient';
import { Transport } from './Transport';
import { startFrameDrag } from './videoFrame';

/** File name, mute and remove for the loaded video. */
export function VideoFileControls() {
  const video = useStore((s) => s.video);
  const muted = useStore((s) => s.videoMuted);
  const store = useStore.getState;
  if (!video) return null;
  return (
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
  );
}

export function VideoPane({ fixed = false, frameDrag = false, transportBelow = false, onDuration }: {
  fixed?: boolean;
  /** Let the user drag the frame on screen out of the player, e.g. into the Revise prompt. */
  frameDrag?: boolean;
  /** Put play and volume in a row under the picture instead of on top of it. */
  transportBelow?: boolean;
  onDuration?: (seconds: number) => void;
}) {
  const video = useStore((s) => s.video);
  const expected = useStore((s) => s.expectedVideoName);
  const muted = useStore((s) => s.videoMuted);
  const ref = useRef<HTMLVideoElement>(null);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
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
      <div className={`video-frame${!video && dragging ? ' video-frame-dragging' : ''}`}
        onDragEnter={video ? undefined : (e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          if (++dragDepth.current === 1) setDragging(true);
        }}
        onDragOver={video ? undefined : (e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={video ? undefined : () => {
          if (dragDepth.current > 0 && --dragDepth.current === 0) setDragging(false);
        }}
        onDrop={video ? undefined : (e) => {
          e.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          const file = e.dataTransfer.files[0];
          if (file) loadVideo(file, 'drop');
        }}>
        {video ? (
          <video
            ref={ref}
            src={video.url}
            muted={muted}
            playsInline
            preload="auto"
            draggable={frameDrag}
            title={frameDrag ? 'Click to play or pause. Drag the picture into Prompt to describe this frame.' : undefined}
            onDragStart={frameDrag ? (e) => {
              const frame = startFrameDrag(e.currentTarget, e.dataTransfer);
              if (!frame) return e.preventDefault();
              auditRevise('video.frame_drag', { seconds: frame.seconds });
            } : undefined}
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
                ? `Drop "${expected}" here or select it again to continue with the picture.`
                : fixed ? 'Drop a video here to see it with the score.' : 'Drop a video here, or work on the blank timeline below.'}
            </p>
            <button className="primary" onClick={pickVideo}>Load video…</button>
          </div>
        )}
        {!transportBelow && <Transport disabled={fixed && !video} />}
      </div>
      <div className="video-controls">
        {transportBelow && <Transport disabled={fixed && !video} />}
        {!transportBelow && <VideoFileControls />}
      </div>
    </div>
  );
}
