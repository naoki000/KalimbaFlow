// DSP primitives shared by the AudioWorklet (audio thread) and the main thread. No DOM usage.

export class FFT {
  readonly n: number;
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private readonly rev: Uint32Array;

  constructor(n: number) {
    if (n & (n - 1)) throw new Error('FFT size must be a power of two');
    this.n = n;
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((-2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((-2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
  }

  /** In-place forward transform (inverse when `inverse` - unscaled). */
  transform(re: Float32Array, im: Float32Array, inverse = false): void {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const j = this.rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sgn = inverse ? -1 : 1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * step];
          const wi = sgn * this.sin[k * step];
          const a = start + k, b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  }
}

export function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

export interface PitchResult {
  freq: number;
  clarity: number;
}

/**
 * McLeod Pitch Method (NSDF) with FFT-based autocorrelation. Works on a mono frame.
 * Returns freq 0 when no periodic component is found.
 */
export class Mpm {
  private readonly fft: FFT;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  readonly nsdf: Float32Array;

  constructor(readonly size: number, private readonly k = 0.9) {
    this.fft = new FFT(size * 2);
    this.re = new Float32Array(size * 2);
    this.im = new Float32Array(size * 2);
    this.nsdf = new Float32Array(size);
  }

  detect(x: Float32Array, sampleRate: number, minFreq = 30, maxFreq = 1600): PitchResult {
    const n = this.size;
    const { re, im, nsdf } = this;
    re.fill(0);
    im.fill(0);
    re.set(x.subarray(0, n));
    this.fft.transform(re, im);
    for (let i = 0; i < re.length; i++) {
      re[i] = re[i] * re[i] + im[i] * im[i];
      im[i] = 0;
    }
    this.fft.transform(re, im, true);
    const scale = 1 / re.length;
    let m = 0;
    for (let i = 0; i < n; i++) m += 2 * x[i] * x[i];
    for (let tau = 0; tau < n; tau++) {
      nsdf[tau] = m > 1e-12 ? (2 * re[tau] * scale) / m : 0;
      m -= x[tau] * x[tau] + x[n - 1 - tau] * x[n - 1 - tau];
    }
    const minTau = Math.max(2, Math.floor(sampleRate / maxFreq));
    const maxTau = Math.min(n - 2, Math.ceil(sampleRate / minFreq));
    // Key maxima: highest point between each positive-going and negative-going zero crossing.
    const peaks: number[] = [];
    let tau = 1;
    while (tau < maxTau && nsdf[tau] > 0) tau++;
    while (tau < maxTau) {
      while (tau < maxTau && nsdf[tau] <= 0) tau++;
      let best = -1;
      while (tau < maxTau && nsdf[tau] > 0) {
        if (best < 0 || nsdf[tau] > nsdf[best]) best = tau;
        tau++;
      }
      if (best >= minTau) peaks.push(best);
    }
    if (peaks.length === 0) return { freq: 0, clarity: 0 };
    let max = 0;
    for (const p of peaks) max = Math.max(max, nsdf[p]);
    const chosen = peaks.find((p) => nsdf[p] >= this.k * max) ?? peaks[0];
    const a = nsdf[chosen - 1], b = nsdf[chosen], c = nsdf[chosen + 1];
    const denom = a - 2 * b + c;
    const shift = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
    const clarity = Math.min(1, b - 0.25 * (a - c) * shift);
    return { freq: sampleRate / (chosen + shift), clarity };
  }

  /** NSDF value at an arbitrary lag (linear interpolation). Valid after detect(). */
  at(lag: number): number {
    const i = Math.floor(lag);
    if (i < 0 || i + 1 >= this.size) return 0;
    const f = lag - i;
    return this.nsdf[i] * (1 - f) + this.nsdf[i + 1] * f;
  }
}

/** Magnitude spectrum (Hann window). Output length n/2. */
export class Spectrum {
  private readonly fft: FFT;
  private readonly win: Float32Array;
  private readonly re: Float32Array;
  private readonly im: Float32Array;

  constructor(readonly size: number) {
    this.fft = new FFT(size);
    this.win = hann(size);
    this.re = new Float32Array(size);
    this.im = new Float32Array(size);
  }

  compute(x: Float32Array, out: Float32Array = new Float32Array(this.size / 2)): Float32Array {
    const n = this.size;
    for (let i = 0; i < n; i++) {
      this.re[i] = (x[i] ?? 0) * this.win[i];
      this.im[i] = 0;
    }
    this.fft.transform(this.re, this.im);
    const norm = 2 / (n * 0.5);
    for (let i = 0; i < n / 2; i++) out[i] = Math.hypot(this.re[i], this.im[i]) * norm;
    return out;
  }
}

/**
 * Magnitude of the strongest spectral *peak* (local maximum) whose parabolic-interpolated
 * frequency lies within `freq` +/- `cents`. Using true peaks instead of raw band energy avoids
 * window main-lobe leakage from a neighbouring semitone being taken as evidence.
 */
export function bandPeak(spec: Float32Array, binHz: number, freq: number, cents = 40): number {
  const r = 2 ** (cents / 1200);
  const fLo = freq / r, fHi = freq * r;
  const lo = Math.max(1, Math.floor(fLo / binHz) - 1);
  const hi = Math.min(spec.length - 2, Math.ceil(fHi / binHz) + 1);
  let m = 0;
  for (let i = lo; i <= hi; i++) {
    const c = spec[i];
    if (c <= m || c < spec[i - 1] || c < spec[i + 1]) continue;
    const a = spec[i - 1], b = spec[i + 1];
    const d = a - 2 * c + b;
    const f = (i + (d !== 0 ? (0.5 * (a - b)) / d : 0)) * binHz;
    if (f >= fLo && f <= fHi) m = c;
  }
  return m;
}

const HARMONIC_WEIGHTS = [1, 0.8, 0.6, 0.45, 0.35, 0.25];

/** Weighted harmonic sum: evidence that a note with fundamental `f0` sounds in `spec`. */
export function harmonicSalience(spec: Float32Array, binHz: number, f0: number, harmonics = 5): number {
  let s = 0;
  for (let h = 1; h <= harmonics; h++) {
    const f = f0 * h;
    if (f >= binHz * (spec.length - 1)) break;
    s += HARMONIC_WEIGHTS[h - 1] * bandPeak(spec, binHz, f, h === 1 ? 45 : 35);
  }
  return s;
}

export function rms(x: Float32Array, start = 0, end = x.length): number {
  let s = 0;
  for (let i = start; i < end; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, end - start));
}

export const toDb = (v: number) => (v > 1e-9 ? 20 * Math.log10(v) : -180);
export const fromDb = (db: number) => 10 ** (db / 20);
