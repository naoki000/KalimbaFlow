import type { InputFrame } from './input';
import type { SongPlayer } from '../player/songPlayer';
import type { SongReference } from './bleed';
import type { JudgeFrame } from '../engine/judge';
import type { InputProfile } from '../settings/settings';
import { toDb } from './dsp';

/** Used until calibration step 4 measures the real coupling (built-in speaker -> mic). */
export const DEFAULT_BLEED_GAIN = 0.25;

/**
 * Converts analysis frames (AudioContext time) into judge frames on the common song timeline,
 * and predicts the song's leakage into the microphone for spectral subtraction.
 */
export class InputPipeline {
  noiseDb = -90;
  bleedDb = -120;
  private rmsWindow: number[] = [];

  constructor(private player: SongPlayer | null, private reference: SongReference | null, private profile: () => InputProfile | null) {}

  setSong(player: SongPlayer | null, reference: SongReference | null): void {
    this.player = player;
    this.reference = reference;
  }

  /** Rolling ambient estimate: 10th percentile of frame RMS over ~3 s. */
  private trackNoise(rms: number): void {
    this.rmsWindow.push(rms);
    if (this.rmsWindow.length > 280) this.rmsWindow.shift();
    if (this.rmsWindow.length % 20 === 0) {
      const s = [...this.rmsWindow].sort((a, b) => a - b);
      this.noiseDb = toDb(s[Math.floor(s.length * 0.1)]);
    }
  }

  bleedWarning(): boolean {
    const p = this.profile();
    if (!p || !this.player?.playing) return false;
    return this.bleedDb > p.gateDb + 6;
  }

  toJudgeFrame(f: InputFrame): JudgeFrame | null {
    this.trackNoise(f.rms);
    const p = this.profile();
    const player = this.player;
    if (!p || !player) return null;
    if (f.perf < player.lastDiscontinuity) return null; // belongs to the timeline before a seek
    const rate = player.playbackRate;
    const clock = player.time(f.perf);
    const frame: JudgeFrame = {
      songTime: clock - (p.inputOffsetMs / 1000) * rate,
      rms: f.rms,
      freq: f.freq,
      clarity: f.clarity,
      spectrum: f.spectrum,
      binHz: f.binHz,
    };
    if (this.reference && player.playing) {
      const fallback = p.bleedGain <= 0 && p.bleedSuppression;
      // Uncalibrated mic mode: assume a conservative speaker->mic coupling instead of none.
      const coupling = fallback ? DEFAULT_BLEED_GAIN : p.bleedGain;
      const heard = clock - ((fallback ? 40 : p.bleedDelayMs) / 1000) * rate;
      this.bleedDb = toDb(this.reference.rmsAt(heard, 0.05) * coupling * player.el.volume);
      if (p.bleedSuppression && coupling > 0 && f.spectrum && f.binHz) {
        const size = f.spectrum.length * 2;
        const ref = this.reference.spectrumAt(heard, size, f.binHz * size, rate);
        const g = coupling * player.el.volume;
        for (let i = 0; i < ref.length; i++) ref[i] *= g;
        frame.bleed = ref;
      }
    } else this.bleedDb = -120;
    return frame;
  }
}
