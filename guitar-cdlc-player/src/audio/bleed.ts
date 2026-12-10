import { Spectrum } from '../audio/dsp';
import type { DecodedAudio } from '../workers/decode';

/**
 * Predicts how the song (played through the iPad speaker) leaks into the microphone, using the
 * decoded song PCM as a reference signal. Magnitude-domain reference works under pitch-preserving
 * time-stretch, where sample-accurate adaptive filtering (NLMS) would not.
 */
export class SongReference {
  private readonly pcm: Int16Array;
  private readonly spectra = new Map<number, Spectrum>();
  private readonly buf = new Map<number, Float32Array>();

  constructor(private readonly audio: DecodedAudio) {
    this.pcm = new Int16Array(audio.wav, audio.dataOffset, audio.frames * audio.channels);
  }

  /** Mono sample at song time `t` (linear interpolation). */
  sample(t: number): number {
    const { sampleRate, channels, frames } = this.audio;
    const pos = t * sampleRate;
    const i = Math.floor(pos);
    if (i < 0 || i + 1 >= frames) return 0;
    const f = pos - i;
    let a = 0, b = 0;
    for (let c = 0; c < channels; c++) {
      a += this.pcm[i * channels + c];
      b += this.pcm[(i + 1) * channels + c];
    }
    return ((a * (1 - f) + b * f) / channels) / 32768;
  }

  /**
   * Magnitude spectrum of the song for a window ending at song time `end`, resampled to the
   * input `sampleRate` so bins line up with the microphone spectrum. `rate` = playback rate.
   */
  spectrumAt(end: number, size: number, sampleRate: number, rate = 1, out?: Float32Array): Float32Array {
    let spec = this.spectra.get(size);
    if (!spec) this.spectra.set(size, (spec = new Spectrum(size)));
    let x = this.buf.get(size);
    if (!x) this.buf.set(size, (x = new Float32Array(size)));
    const step = rate / sampleRate;
    const start = end - size * step;
    for (let i = 0; i < size; i++) x[i] = this.sample(start + i * step);
    return spec.compute(x, out);
  }

  rmsAt(end: number, duration: number): number {
    const n = Math.max(32, Math.min(512, Math.round(duration * this.audio.sampleRate)));
    let s = 0;
    for (let i = 0; i < n; i++) {
      const v = this.sample(end - (duration * i) / n);
      s += v * v;
    }
    return Math.sqrt(s / n);
  }
}
