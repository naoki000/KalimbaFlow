// Synthetic signals for DSP/judge tests (plucked-string approximations, not real recordings).
import { Analyzer, type AnalysisFrame, type AnalyzerConfig } from '../src/audio/analyzer';

export const SR = 48000;

/** Additive plucked-string tone: decaying harmonics with slight inharmonicity. */
export function pluck(out: Float32Array, start: number, freq: number, amp = 0.4, dur = 0.6, sr = SR): void {
  const s0 = Math.floor(start * sr);
  const n = Math.floor(dur * sr);
  const partials = [1, 0.7, 0.45, 0.35, 0.25, 0.18, 0.12];
  for (let i = 0; i < n && s0 + i < out.length; i++) {
    const t = i / sr;
    const env = Math.min(1, i / 48) * Math.exp(-t * 3.5);
    let v = 0;
    partials.forEach((a, k) => {
      const h = k + 1;
      v += a * Math.exp(-t * h * 0.8) * Math.sin(2 * Math.PI * freq * h * (1 + 0.0002 * h * h) * t);
    });
    out[s0 + i] += amp * env * v * 0.5;
  }
}

export function noise(out: Float32Array, amp: number, seed = 1): void {
  let x = seed;
  for (let i = 0; i < out.length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out[i] += amp * ((x / 0x7fffffff) * 2 - 1);
  }
}

export function analyzeSignal(signal: Float32Array, cfg: Partial<AnalyzerConfig> = {}): AnalysisFrame[] {
  const a = new Analyzer(SR, { spectrum: true, ...cfg });
  const frames: AnalysisFrame[] = [];
  for (let i = 0; i < signal.length; i += 128) a.push(signal.subarray(i, i + 128), undefined, (f) => frames.push(f));
  return frames;
}

export const freqOf = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
