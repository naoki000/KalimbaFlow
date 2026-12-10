import { Mpm, Spectrum } from './dsp';

export interface AnalyzerConfig {
  gain: number;
  windowSize: number;
  hop: number;
  spectrum: boolean;
  spectrumSize: number;
  minFreq: number;
  maxFreq: number;
}

export interface AnalysisFrame {
  type: 'frame';
  /** Stream time (s) at the end of the analysed window. */
  time: number;
  rms: number;
  peak: number;
  freq: number;
  clarity: number;
  spectrum?: Float32Array;
  binHz?: number;
  wave?: Float32Array;
}

export const DEFAULT_ANALYZER: AnalyzerConfig = {
  gain: 1,
  windowSize: 2048,
  hop: 512,
  spectrum: false,
  spectrumSize: 8192,
  minFreq: 30,
  maxFreq: 1600,
};

const RING = 16384;

/** Streaming analysis used by the AudioWorklet (and by offline tests with identical code). */
export class Analyzer {
  private ring = new Float32Array(RING);
  private write = 0;
  private sinceHop = 0;
  private hopCount = 0;
  private samples = 0;
  private cfg: AnalyzerConfig = { ...DEFAULT_ANALYZER };
  private mpm = new Mpm(2048);
  private spec: Spectrum | null = null;
  private frame = new Float32Array(2048);
  private specFrame = new Float32Array(8192);

  constructor(readonly sampleRate: number, cfg: Partial<AnalyzerConfig> = {}) {
    this.configure(cfg);
  }

  configure(cfg: Partial<AnalyzerConfig>): void {
    this.cfg = { ...this.cfg, ...cfg };
    if (this.mpm.size !== this.cfg.windowSize) {
      this.mpm = new Mpm(this.cfg.windowSize);
      this.frame = new Float32Array(this.cfg.windowSize);
    }
    if (this.cfg.spectrum && (!this.spec || this.spec.size !== this.cfg.spectrumSize)) {
      this.spec = new Spectrum(this.cfg.spectrumSize);
      this.specFrame = new Float32Array(this.cfg.spectrumSize);
    }
  }

  private copyLast(out: Float32Array): void {
    const n = out.length;
    let start = (this.write - n + RING) % RING;
    for (let i = 0; i < n; i++) {
      out[i] = this.ring[start];
      start = (start + 1) % RING;
    }
  }

  /** Feeds samples; `endTime` is the stream time at the end of the block (defaults to sample count). */
  push(block: Float32Array, endTime?: number, emit: (f: AnalysisFrame, transfer: Transferable[]) => void = () => {}): void {
    const g = this.cfg.gain;
    for (let i = 0; i < block.length; i++) {
      this.ring[this.write] = block[i] * g;
      this.write = (this.write + 1) % RING;
    }
    this.samples += block.length;
    this.sinceHop += block.length;
    if (this.sinceHop >= this.cfg.hop) {
      this.sinceHop = 0;
      const r = this.analyze(endTime ?? this.samples / this.sampleRate);
      emit(r.frame, r.transfer);
    }
  }

  private analyze(time: number): { frame: AnalysisFrame; transfer: Transferable[] } {
    this.hopCount++;
    const f = this.frame;
    this.copyLast(f);
    let sum = 0, peak = 0;
    for (let i = f.length - this.cfg.hop; i < f.length; i++) {
      sum += f[i] * f[i];
      const a = Math.abs(f[i]);
      if (a > peak) peak = a;
    }
    const level = Math.sqrt(sum / this.cfg.hop);
    const p = level > 1e-4 ? this.mpm.detect(f, this.sampleRate, this.cfg.minFreq, this.cfg.maxFreq) : { freq: 0, clarity: 0 };
    const frame: AnalysisFrame = { type: 'frame', time, rms: level, peak, freq: p.freq, clarity: p.clarity };
    const transfer: Transferable[] = [];
    if (this.cfg.spectrum && this.spec && this.hopCount % 2 === 0) {
      this.copyLast(this.specFrame);
      frame.spectrum = this.spec.compute(this.specFrame);
      frame.binHz = this.sampleRate / this.spec.size;
      transfer.push(frame.spectrum.buffer as ArrayBuffer);
    }
    if (this.hopCount % 4 === 0 && f.length >= 1024) {
      const w = new Float32Array(512);
      for (let i = 0; i < 512; i++) w[i] = f[f.length - 1024 + i * 2];
      frame.wave = w;
      transfer.push(w.buffer as ArrayBuffer);
    }
    return { frame, transfer };
  }
}
