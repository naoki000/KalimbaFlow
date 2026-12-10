import { harmonicSalience, toDb } from './dsp';
import type { SongReference } from './bleed';

export interface CollectedFrame {
  songTime: number;
  rms: number;
  freq: number;
  clarity: number;
  spectrum?: Float32Array;
  binHz?: number;
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(s.length * p)))];
}

/** Ambient noise floor (dBFS) and a gate a few dB above it. */
export function noiseFromFrames(rms: number[], marginDb = 8): { floorDb: number; gateDb: number } {
  const floorDb = toDb(percentile(rms, 0.5));
  return { floorDb, gateDb: Math.max(-75, Math.min(-25, floorDb + marginDb)) };
}

/** Suggest a software gain so typical played peaks land near -18 dBFS. */
export function suggestGainDb(currentGainDb: number, playedRmsDb: number[]): number {
  if (playedRmsDb.length === 0) return currentGainDb;
  const typical = percentile(playedRmsDb, 0.5);
  return Math.max(-12, Math.min(36, Math.round(currentGainDb + (-22 - typical))));
}

/**
 * Estimates acoustic delay and coupling gain from the song reference to the microphone using
 * frames recorded while the song played and the user did NOT play.
 */
export function estimateBleed(frames: CollectedFrame[], reference: SongReference, rate = 1): { delayMs: number; gain: number; correlation: number } {
  const usable = frames.filter((f) => f.spectrum && f.binHz);
  if (usable.length < 10) return { delayMs: 40, gain: 0, correlation: 0 };
  const binHz = usable[0].binHz!;
  const size = usable[0].spectrum!.length * 2;
  const lo = Math.floor(80 / binHz), hi = Math.floor(3000 / binHz);
  // Delay: cross-correlate the input level envelope with the reference level envelope
  // (cheap time-domain RMS) over 0..300 ms.
  const env = frames.map((f) => Math.log(f.rms + 1e-5));
  let best = { delayMs: 40, corr: -Infinity };
  for (let d = 0; d <= 300; d += 5) {
    const refEnv = frames.map((f) => Math.log(reference.rmsAt(f.songTime - d / 1000, 0.0107 * rate) + 1e-5));
    const n = env.length;
    const mx = env.reduce((a, b) => a + b, 0) / n;
    const my = refEnv.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) {
      sxy += (env[i] - mx) * (refEnv[i] - my);
      sxx += (env[i] - mx) ** 2;
      syy += (refEnv[i] - my) ** 2;
    }
    const corr = sxy / Math.sqrt(Math.max(1e-12, sxx * syy));
    if (corr > best.corr) best = { delayMs: d, corr };
  }
  // Coupling gain: median spectral magnitude ratio at the chosen delay.
  const ratios: number[] = [];
  for (let i = 0; i < usable.length; i += 2) {
    const f = usable[i];
    const ref = reference.spectrumAt(f.songTime - best.delayMs / 1000, size, binHz * size, rate);
    let em = 0, er = 0;
    for (let k = lo; k < hi; k++) {
      em += f.spectrum![k];
      er += ref[k];
    }
    if (er > 1e-4) ratios.push(em / er);
  }
  return { delayMs: best.delayMs, gain: percentile(ratios, 0.5), correlation: best.corr };
}

/** For the latency test: first pitched low-string onset near each click (song time). */
export function latencyFromFrames(frames: CollectedFrame[], clicks: number[], gateDb: number): { offsetMs: number; matched: number } {
  const diffs: number[] = [];
  const gate = 10 ** (gateDb / 20);
  for (const c of clicks) {
    let prevRms = 0;
    for (const f of frames) {
      if (f.songTime < c - 0.35) {
        prevRms = f.rms;
        continue;
      }
      if (f.songTime > c + 0.45) break;
      // Low-string pitch only, so the click itself (bleeding into a mic) is ignored.
      const pitched = f.freq > 55 && f.freq < 200 && f.clarity > 0.7;
      if (f.rms > gate && f.rms > prevRms * 1.5 && pitched) {
        diffs.push((f.songTime - c) * 1000);
        break;
      }
      prevRms = Math.min(prevRms * 0.9 + f.rms * 0.1, f.rms);
    }
  }
  return { offsetMs: Math.round(percentile(diffs, 0.5)), matched: diffs.length };
}

/** Counts frames where the bleed passage's own notes would be "detected" (false positives). */
export function bleedFalsePositiveRate(
  frames: CollectedFrame[],
  notes: { time: number; midi: number }[],
  bleedFor: (f: CollectedFrame) => Float32Array | undefined,
  ratio: number,
): number {
  let checks = 0, positives = 0;
  for (const f of frames) {
    if (!f.spectrum || !f.binHz) continue;
    const active = notes.filter((n) => f.songTime >= n.time && f.songTime < n.time + 1.2);
    const bleed = bleedFor(f);
    for (const n of active) {
      const fr = 440 * 2 ** ((n.midi - 69) / 12);
      const sal = harmonicSalience(f.spectrum, f.binHz, fr);
      const b = bleed ? harmonicSalience(bleed, f.binHz, fr) : 0;
      checks++;
      if (Math.max(0, sal - b) / (0.5 * b + 1e-4) > ratio) positives++;
    }
  }
  return checks ? positives / checks : 0;
}
