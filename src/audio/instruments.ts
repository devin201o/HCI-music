/**
 * All Tone.js nodes. Signal path:
 *
 *   synths -> filter -> timbre gain -> layer gain (follows intensity)
 *          -> layer mute -> music bus (ducked by silence markers) -> master
 *   marker sounds (boom, stab, riser, fill) ------------------------> master
 *
 * Each pitched layer has one synth per timbre preset so that timbres can differ and
 * note tails overlap naturally across a mood change.
 */
import type * as ToneNS from 'tone';
import { MARKERS, TIMBRES } from '../config/mappings';
import type { TimbreName } from '../config/mappings';
import { moodConfig } from '../config/moodSpace';
import type { Timbre } from '../config/mappings';
import type { TimedEvent } from '../engine/resolve';
import { LAYER_NAMES } from '../model/types';
import type { LayerName } from '../model/types';

type Tone = typeof ToneNS;
type Pitched = 'pads' | 'bass' | 'melody' | 'details';
const PITCHED: Pitched[] = ['pads', 'bass', 'melody', 'details'];
const TIMBRE_NAMES = Object.keys(TIMBRES) as TimbreName[];

const freq = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

/** Trigger calls can throw if two events land on the same instant; never let that stop the scheduler. */
export const audioDiagnostics = { dropped: 0, lastError: '' };

function safely(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    audioDiagnostics.dropped += 1;
    audioDiagnostics.lastError = String(err);
    if (import.meta.env.DEV) console.debug('[audio] dropped event:', err);
  }
}

export class Instruments {
  readonly master: ToneNS.Gain;
  readonly musicBus: ToneNS.Gain;
  readonly layerGain = {} as Record<LayerName, ToneNS.Gain>;
  readonly layerMute = {} as Record<LayerName, ToneNS.Gain>;
  readonly meters = {} as Record<LayerName, ToneNS.Meter>;
  readonly fxMeter: ToneNS.Meter;
  /** All layers together, after silence-ducking. */
  readonly musicMeter: ToneNS.Meter;

  private readonly synths = {} as Record<Pitched, Record<TimbreName, ToneNS.PolySynth>>;
  private readonly kick: ToneNS.MembraneSynth;
  private readonly snare: ToneNS.NoiseSynth;
  private readonly hat: ToneNS.NoiseSynth;
  private readonly boom: ToneNS.MembraneSynth;
  private readonly stab: ToneNS.PolySynth;
  private readonly fill: ToneNS.NoiseSynth;
  private readonly riserGain: ToneNS.Gain;
  private readonly riserFilter: ToneNS.Filter;

  constructor(private readonly Tone: Tone) {
    const limiter = new Tone.Limiter(-1).toDestination();
    this.master = new Tone.Gain(0.8).connect(limiter);
    this.musicBus = new Tone.Gain(1).connect(this.master);
    this.musicMeter = new Tone.Meter({ normalRange: true, smoothing: 0.6 });
    this.musicBus.connect(this.musicMeter);
    const fxBus = new Tone.Gain(1).connect(this.master);
    this.fxMeter = new Tone.Meter({ normalRange: true, smoothing: 0.6 });
    fxBus.connect(this.fxMeter);

    for (const layer of LAYER_NAMES) {
      this.layerMute[layer] = new Tone.Gain(1).connect(this.musicBus);
      this.layerGain[layer] = new Tone.Gain(0).connect(this.layerMute[layer]);
      this.meters[layer] = new Tone.Meter({ normalRange: true, smoothing: 0.6 });
      this.layerMute[layer].connect(this.meters[layer]);
    }

    for (const layer of PITCHED) {
      this.synths[layer] = {} as Record<TimbreName, ToneNS.PolySynth>;
      for (const name of TIMBRE_NAMES) {
        this.synths[layer][name] = this.buildSynth(TIMBRES[name][layer], this.layerGain[layer]);
      }
    }

    const drums = this.layerGain.rhythm;
    this.kick = new Tone.MembraneSynth({
      pitchDecay: 0.04,
      octaves: 5,
      envelope: { attack: 0.001, decay: 0.3, sustain: 0, release: 0.2 },
    }).connect(drums);
    const snareFilter = new Tone.Filter(1800, 'bandpass').connect(drums);
    this.snare = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.16, sustain: 0, release: 0.05 },
    }).connect(snareFilter);
    const hatFilter = new Tone.Filter(7000, 'highpass').connect(drums);
    this.hat = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.04, sustain: 0, release: 0.02 },
    }).connect(hatFilter);

    // marker sounds
    this.boom = new Tone.MembraneSynth({
      pitchDecay: 0.12,
      octaves: 3,
      envelope: { attack: 0.002, decay: 1.4, sustain: 0, release: 1.2 },
    }).connect(fxBus);
    const stabFilter = new Tone.Filter(3500, 'lowpass').connect(fxBus);
    this.stab = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'fatsawtooth' },
      envelope: { attack: 0.005, decay: 0.35, sustain: 0.15, release: 0.5 },
    } as never).connect(stabFilter);
    const fillFilter = new Tone.Filter(2200, 'bandpass').connect(fxBus);
    this.fill = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.09, sustain: 0, release: 0.03 },
    }).connect(fillFilter);
    this.riserGain = new Tone.Gain(0).connect(fxBus);
    this.riserFilter = new Tone.Filter({ type: 'bandpass', frequency: 300, Q: 1.5 }).connect(this.riserGain);
    new Tone.Noise('white').connect(this.riserFilter).start();
  }

  private buildSynth(t: Timbre, out: ToneNS.Gain): ToneNS.PolySynth {
    const Tone = this.Tone;
    const gain = new Tone.Gain(t.gain).connect(out);
    const filter = new Tone.Filter(t.cutoff, 'lowpass').connect(gain);
    const synth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: t.osc },
      envelope: { attack: t.attack, decay: t.decay, sustain: t.sustain, release: t.release },
    } as never);
    synth.maxPolyphony = 24;
    if (t.vibrato) synth.chain(new Tone.Vibrato(t.vibrato.rate, t.vibrato.depth), filter);
    else synth.connect(filter);
    return synth;
  }

  /** Play one event at the given audio-context time. */
  trigger(ev: TimedEvent, at: number): void {
    switch (ev.kind) {
      case 'note':
        if (ev.layer === 'rhythm') {
          if (ev.drum === 'kick') safely(() => this.kick.triggerAttackRelease('C1', 0.25, at, ev.vel));
          else if (ev.drum === 'snare') safely(() => this.snare.triggerAttackRelease(0.15, at, ev.vel));
          else safely(() => this.hat.triggerAttackRelease(0.04, at, ev.vel));
        } else {
          const synth = this.synths[ev.layer][moodConfig(ev.mood).timbre];
          safely(() => synth.triggerAttackRelease(freq(ev.midi), ev.dur, at, ev.vel));
        }
        break;
      case 'accent': {
        const cfg = MARKERS.accent;
        safely(() => this.boom.triggerAttackRelease(cfg.boomNote, 1.2, at, cfg.boomGain));
        safely(() => this.stab.triggerAttackRelease(ev.chord.map(freq), 0.4, at, cfg.stabGain));
        break;
      }
      case 'riser': {
        const g = this.riserGain.gain;
        const f = this.riserFilter.frequency;
        const end = at + ev.dur;
        safely(() => {
          g.cancelScheduledValues(at);
          f.cancelScheduledValues(at);
          g.setValueAtTime(0.0001, at);
          g.exponentialRampToValueAtTime(MARKERS.transition.riserGain, end);
          g.setValueAtTime(MARKERS.transition.riserGain, end);
          g.linearRampToValueAtTime(0, end + 0.04);
          f.setValueAtTime(300, at);
          f.exponentialRampToValueAtTime(7000, end);
        });
        break;
      }
      case 'fill':
        safely(() => this.fill.triggerAttackRelease(0.08, at, ev.vel));
        break;
    }
  }

  /** Stop everything that is sounding or scheduled (used on pause and seek). */
  silence(at: number): void {
    for (const layer of PITCHED) for (const name of TIMBRE_NAMES) safely(() => this.synths[layer][name].releaseAll(at));
    safely(() => this.stab.releaseAll(at));
    safely(() => {
      this.riserGain.gain.cancelScheduledValues(at);
      this.riserGain.gain.setValueAtTime(0, at);
    });
  }
}
