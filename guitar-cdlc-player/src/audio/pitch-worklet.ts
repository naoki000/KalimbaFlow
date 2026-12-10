import { Analyzer, type AnalyzerConfig } from './analyzer';

declare const sampleRate: number;
declare const currentTime: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}

/** Audio-thread analysis: never blocked by rendering on the main thread. */
class PitchProcessor extends AudioWorkletProcessor {
  private analyzer = new Analyzer(sampleRate);

  constructor() {
    super();
    this.port.onmessage = (ev: MessageEvent<Partial<AnalyzerConfig>>) => this.analyzer.configure(ev.data);
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;
    // Use the louder channel: USB interfaces may carry the guitar on one channel only,
    // and summing could cancel out-of-phase content.
    let ch = input[0];
    if (input.length > 1 && input[1]) {
      let e0 = 0, e1 = 0;
      for (let i = 0; i < ch.length; i++) {
        e0 += input[0][i] * input[0][i];
        e1 += input[1][i] * input[1][i];
      }
      if (e1 > e0) ch = input[1];
    }
    this.analyzer.push(ch, currentTime + ch.length / sampleRate, (frame, transfer) => this.port.postMessage(frame, transfer));
    return true;
  }
}

registerProcessor('gcp-pitch', PitchProcessor);
