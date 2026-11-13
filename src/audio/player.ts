/**
 * Transport and scheduler.
 *
 * The master clock is the video element when one is loaded, otherwise a
 * free-running clock. Audio never drives time; it follows. Every tick the
 * scheduler asks the pure engine what should sound in the next ~150 ms of
 * master time and commits just that to the audio clock. Nothing further
 * ahead is ever scheduled, so an edit is heard as soon as the playhead
 * reaches the next tick, and a seek only needs the cursor to be reset.
 */
import type * as ToneNS from 'tone';
import { INTENSITY, MARKERS, PLAYBACK } from '../config/mappings';
import { layerGain } from '../engine/levels';
import { duckAt, eventsInWindow } from '../engine/resolve';
import { valueAt } from '../model/curve';
import { LAYER_NAMES } from '../model/types';
import type { LayerName, ProjectDoc, Settings } from '../model/types';
import { Instruments } from './instruments';

export interface PlayerSource {
  doc: ProjectDoc;
  settings: Settings;
}

type Listener = (time: number, playing: boolean) => void;

export class Player {
  private Tone: typeof ToneNS | null = null;
  private inst: Instruments | null = null;
  private loading: Promise<void> | null = null;

  private video: HTMLVideoElement | null = null;
  private freePlaying = false;
  private freeBase = 0;
  private freeRef = 0;

  /** audio time = master time + offset */
  private offset = 0;
  private cursor = -1;
  private wasPlaying = false;
  private lastSet = new Map<string, number>();
  private listeners = new Set<Listener>();
  private lastNotified = { time: -1, playing: false };

  /** Counts for verification: events committed and resyncs performed. */
  readonly stats = { scheduled: 0, resyncs: 0, lastEventAudioTime: 0, lastEventMasterTime: 0 };

  constructor(private readonly source: () => PlayerSource) {
    setInterval(() => this.tick(), PLAYBACK.tickMs);
    const frame = () => {
      this.notify();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- clock

  attachVideo(el: HTMLVideoElement | null): void {
    if (this.video === el) return;
    const t = this.now();
    this.freePlaying = false;
    this.video = el;
    if (!el) this.freeBase = Math.min(t, this.source().doc.duration);
    this.cursor = -1;
  }

  private get usingVideo(): boolean {
    return !!this.video && this.video.readyState >= 1 && Number.isFinite(this.video.duration);
  }

  now(): number {
    if (this.usingVideo) return this.video!.currentTime;
    if (!this.freePlaying) return this.freeBase;
    return this.freeBase + (performance.now() - this.freeRef) / 1000;
  }

  isPlaying(): boolean {
    if (this.usingVideo) return !this.video!.paused && !this.video!.ended;
    return this.freePlaying;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    const time = Math.min(this.now(), this.source().doc.duration);
    const playing = this.isPlaying();
    if (time === this.lastNotified.time && playing === this.lastNotified.playing) return;
    this.lastNotified = { time, playing };
    for (const fn of this.listeners) fn(time, playing);
  }

  // ------------------------------------------------------------ transport

  /** Must be called from a user gesture the first time (browser autoplay rules). */
  async ensureAudio(): Promise<void> {
    if (this.inst) return;
    if (!this.loading) {
      this.loading = (async () => {
        const Tone = await import('tone');
        await Tone.start();
        this.Tone = Tone;
        this.inst = new Instruments(Tone);
      })();
    }
    await this.loading;
  }

  async play(): Promise<void> {
    await this.ensureAudio();
    if (this.Tone && this.Tone.getContext().state !== 'running') await this.Tone.start();
    const { doc } = this.source();
    if (this.now() >= doc.duration - 0.05) this.seek(0);
    if (this.usingVideo) {
      await this.video!.play();
    } else {
      this.freeBase = this.now();
      this.freeRef = performance.now();
      this.freePlaying = true;
    }
    this.cursor = -1;
  }

  pause(): void {
    if (this.usingVideo) {
      this.video!.pause();
    } else if (this.freePlaying) {
      this.freeBase = this.now();
      this.freePlaying = false;
    }
  }

  toggle(): void {
    if (this.isPlaying()) this.pause();
    else void this.play();
  }

  seek(t: number): void {
    const time = Math.max(0, Math.min(t, this.source().doc.duration));
    if (this.usingVideo) {
      this.video!.currentTime = time;
    } else {
      this.freeBase = time;
      this.freeRef = performance.now();
    }
    this.cursor = -1;
  }

  // ------------------------------------------------------------ scheduler

  private setParam(key: string, param: ToneNS.Param<'gain'>, value: number, at: number, seconds: number): void {
    const prev = this.lastSet.get(key);
    if (prev !== undefined && Math.abs(prev - value) < 0.002) return;
    this.lastSet.set(key, value);
    param.setTargetAtTime(value, at, Math.max(0.005, seconds / 3));
  }

  private tick(): void {
    const { doc, settings } = this.source();
    const playing = this.isPlaying();
    let now = this.now();

    // The free clock stops itself at the end; a video stops on its own.
    if (playing && !this.usingVideo && now >= doc.duration) {
      this.freeBase = doc.duration;
      this.freePlaying = false;
      now = doc.duration;
    }

    const Tone = this.Tone;
    const inst = this.inst;
    if (!Tone || !inst) return;
    const ctxNow = Tone.getContext().currentTime;

    // Volume and mutes respond even while paused.
    this.setParam('master', inst.master.gain, settings.volume, ctxNow, 0.05);
    for (const layer of LAYER_NAMES) {
      this.setParam(`mute:${layer}`, inst.layerMute[layer].gain, settings.mutes[layer] ? 0 : 1, ctxNow, 0.05);
    }

    const stillPlaying = this.isPlaying();
    if (!stillPlaying) {
      if (this.wasPlaying) inst.silence(ctxNow);
      this.wasPlaying = false;
      this.cursor = -1;
      return;
    }

    // Map master time to audio time. Small differences are clock jitter and
    // are smoothed; a large one means the master clock jumped (a seek).
    const rawOffset = ctxNow - now;
    let resumed = false;
    if (this.cursor < 0 || !this.wasPlaying || Math.abs(rawOffset - this.offset) > PLAYBACK.seekThreshold) {
      if (this.wasPlaying) inst.silence(ctxNow);
      this.offset = rawOffset;
      this.cursor = now - PLAYBACK.catchUp;
      this.stats.resyncs += 1;
      resumed = true;
    } else {
      this.offset += 0.05 * (rawOffset - this.offset);
    }
    this.wasPlaying = true;

    // If a tick ran late, events up to `catchUp` in the past are still played
    // (immediately) rather than dropped; this also catches a note sitting
    // exactly where playback starts.
    const from = Math.max(this.cursor, now - PLAYBACK.catchUp);
    const to = now + PLAYBACK.lookahead;
    if (to > from) {
      for (const ev of eventsInWindow(doc, settings.tempo, from, to, resumed)) {
        const at = Math.max(ctxNow, ev.time + this.offset);
        inst.trigger(ev, at);
        this.stats.scheduled += 1;
        this.stats.lastEventAudioTime = at;
        this.stats.lastEventMasterTime = ev.time;
      }
      this.cursor = to;
    }

    // Layer volumes follow the curve continuously; silence markers duck the music bus.
    const intensity = valueAt(doc.curve, now);
    for (const layer of LAYER_NAMES) {
      this.setParam(`gain:${layer}`, inst.layerGain[layer].gain, layerGain(layer, intensity), ctxNow, INTENSITY.gainSmoothing);
    }
    const duck = duckAt(doc, now);
    this.setParam('duck', inst.musicBus.gain, duck, ctxNow, duck < 1 ? MARKERS.silence.fadeOut : MARKERS.silence.fadeIn);
  }

  /** Current output level of each layer (0..1), for the lane meters and for verification. */
  levels(): Record<LayerName | 'markers' | 'music', number> | null {
    if (!this.inst) return null;
    const read = (m: ToneNS.Meter) => {
      const v = m.getValue();
      return Array.isArray(v) ? Math.max(...v) : v;
    };
    const out = { markers: read(this.inst.fxMeter), music: read(this.inst.musicMeter) } as Record<
      LayerName | 'markers' | 'music',
      number
    >;
    for (const layer of LAYER_NAMES) out[layer] = read(this.inst.meters[layer]);
    return out;
  }
}
