import { clamp } from '../model/types';

/** Follow the video clock with a rendered score. Never advances or resets the picture on a take change. */
export class FixedPlayer {
  private video: HTMLVideoElement | null = null;
  private audio = new Audio();
  private waiting = false;
  private listeners = new Set<(time: number, playing: boolean) => void>();
  private lastTime = -1;
  private lastPlaying = false;

  constructor() {
    this.audio.preload = 'auto';
    this.audio.loop = false;
  }

  loadScore(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const audio = this.audio;
      const clean = () => {
        audio.removeEventListener('loadedmetadata', ready);
        audio.removeEventListener('error', failed);
      };
      const ready = () => { clean(); resolve(); };
      const failed = () => { clean(); reject(new Error('Fixed score audio could not be loaded. Run the Wizard asset setup first.')); };
      audio.addEventListener('loadedmetadata', ready);
      audio.addEventListener('error', failed);
      audio.src = url;
    });
  }

  prepareScore(url: string, signal: AbortSignal): Promise<HTMLAudioElement> {
    signal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
    return new Promise((resolve, reject) => {
      const audio = new Audio();
      audio.preload = 'auto';
      if (signal.aborted) { reject(signal.reason); return; }
      const events = ['canplay', 'progress', 'seeked'];
      const clean = () => {
        events.forEach((event) => audio.removeEventListener(event, ready));
        audio.removeEventListener('loadedmetadata', align);
        audio.removeEventListener('error', failed);
        signal.removeEventListener('abort', failed);
      };
      const failed = () => {
        clean();
        this.discardScore(audio);
        reject(new Error('The new take could not be loaded and made seekable.'));
      };
      const align = () => {
        const time = this.now();
        if (time < audio.duration) audio.currentTime = time;
      };
      const ready = () => {
        if (audio.readyState < 3 || audio.seeking || !audio.seekable.length) return;
        clean();
        resolve(audio);
      };
      events.forEach((event) => audio.addEventListener(event, ready));
      audio.addEventListener('loadedmetadata', align);
      audio.addEventListener('error', failed);
      signal.addEventListener('abort', failed, { once: true });
      audio.src = url;
    });
  }

  selectScore(audio: HTMLAudioElement) {
    if (audio === this.audio) return;
    this.audio.pause();
    audio.volume = this.audio.volume;
    this.audio = audio;
    this.sync(true);
  }

  discardScore(audio: HTMLAudioElement) {
    if (this.audio === audio) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }

  setVolume(volume: number) {
    this.audio.volume = clamp(volume, 0, 1);
  }

  private onWaiting = () => { this.waiting = true; this.audio.pause(); };
  private onPlaying = () => { this.waiting = false; this.sync(true); };
  private onStop = () => this.audio.pause();
  private onSeeked = () => this.sync(true);
  private onTick = () => this.sync();

  attachVideo(video: HTMLVideoElement | null) {
    if (video === this.video) return;
    this.pause();
    for (const [name, handler] of this.videoEvents) this.video?.removeEventListener(name, handler);
    this.video = video;
    this.waiting = false;
    for (const [name, handler] of this.videoEvents) video?.addEventListener(name, handler);
    this.sync(true);
  }

  private get videoEvents(): [string, () => void][] {
    return [
      ['waiting', this.onWaiting], ['playing', this.onPlaying], ['pause', this.onStop], ['ended', this.onStop],
      ['seeking', this.onStop], ['seeked', this.onSeeked], ['timeupdate', this.onTick], ['ratechange', this.onSeeked],
    ];
  }

  now() { return this.video?.currentTime ?? 0; }
  isPlaying() { return !!this.video && !this.video.paused && !this.video.ended; }

  subscribe(listener: (time: number, playing: boolean) => void) {
    this.listeners.add(listener);
    // Keep the playhead smooth even when the video dispatches timeupdate infrequently.
    if (this.listeners.size === 1) requestAnimationFrame(this.frame);
    return () => { this.listeners.delete(listener); };
  }

  private frame = () => {
    const time = this.now(), playing = this.isPlaying();
    if (time !== this.lastTime || playing !== this.lastPlaying) {
      this.lastTime = time;
      this.lastPlaying = playing;
      for (const listener of this.listeners) listener(time, playing);
    }
    if (this.listeners.size) requestAnimationFrame(this.frame);
  };

  async play() {
    const video = this.video;
    if (!video || !Number.isFinite(video.duration) || !Number.isFinite(this.audio.duration)) return;
    if (video.ended) this.seek(0);
    // Call both play() methods from the same user gesture to satisfy autoplay policies.
    const picture = video.play();
    this.sync(true);
    try { await picture; }
    catch {
      // A rejected older play can arrive after a new play or a video replacement.
      if (this.video === video && video.paused) this.audio.pause();
    }
  }

  pause() {
    this.video?.pause();
    this.audio.pause();
  }

  toggle() {
    if (this.isPlaying()) this.pause();
    else void this.play();
  }

  seek(t: number) {
    if (!this.video || !Number.isFinite(this.video.duration)) return;
    this.video.currentTime = clamp(t, 0, this.video.duration);
    this.sync(true);
  }

  private sync(force = false) {
    const v = this.video, a = this.audio;
    if (!v || !Number.isFinite(a.duration)) { a.pause(); return; }
    const time = v.currentTime;
    if (time >= a.duration) { a.pause(); return; }

    if (force || Math.abs(a.currentTime - time) > 0.12) {
      // Don't seek a second time on the playing/seeked event if already aligned.
      if (Math.abs(a.currentTime - time) > 0.025 || a.ended) a.currentTime = time;
    }
    if (v.paused || v.ended || v.seeking || this.waiting) { a.pause(); return; }

    // Correct small clock drift smoothly; snap only after a seek or a larger drift.
    const drift = time - a.currentTime;
    a.playbackRate = v.playbackRate * (Math.abs(drift) < 0.025 ? 1 : clamp(1 + drift * 0.5, 0.96, 1.04));
    if (a.paused) void a.play().catch(() => { /* A subsequent playing event can retry after a seek. */ });
  }
}
