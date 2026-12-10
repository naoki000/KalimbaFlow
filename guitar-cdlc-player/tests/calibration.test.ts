import { describe, expect, it } from 'vitest';
import { estimateBleed, latencyFromFrames, noiseFromFrames, type CollectedFrame } from '../src/audio/calibration';
import { SongReference } from '../src/audio/bleed';
import { bleedTestPassage, clickTrack } from '../src/audio/testSignals';
import { SR, analyzeSignal, freqOf, noise, pluck } from './synth';

const toFrames = (x: Float32Array): CollectedFrame[] => analyzeSignal(x).map((f) => ({ songTime: f.time, rms: f.rms, freq: f.freq, clarity: f.clarity, spectrum: f.spectrum, binHz: f.binHz }));

describe('calibration', () => {
  it('estimates speaker->mic delay and coupling gain from the song reference', () => {
    const { audio } = bleedTestPassage(SR);
    const ref = new SongReference(audio);
    const pcm = new Int16Array(audio.wav, audio.dataOffset, audio.frames * 2);
    const delay = Math.round(0.07 * SR);
    const mic = new Float32Array(audio.frames);
    for (let i = delay; i < mic.length; i++) mic[i] = 0.2 * (pcm[(i - delay) * 2] / 32768);
    noise(mic, 0.001);
    const est = estimateBleed(toFrames(mic), ref);
    expect(Math.abs(est.delayMs - 70)).toBeLessThanOrEqual(10);
    expect(est.gain).toBeGreaterThan(0.12);
    expect(est.gain).toBeLessThan(0.3);
  });

  it('measures playing latency from low-string onsets against the click track (ignoring the clicks)', () => {
    const { audio, clicks } = clickTrack(8, 0.8, SR);
    const pcm = new Int16Array(audio.wav, audio.dataOffset, audio.frames * 2);
    const mic = new Float32Array(audio.frames);
    for (let i = 0; i < mic.length; i++) mic[i] = 0.3 * (pcm[i * 2] / 32768); // clicks leak into the mic
    for (const c of clicks) pluck(mic, c + 0.12, freqOf(40), 0.5, 0.5); // player is 120 ms late
    noise(mic, 0.001);
    const r = latencyFromFrames(toFrames(mic), clicks, -50);
    expect(r.matched).toBeGreaterThanOrEqual(6);
    expect(Math.abs(r.offsetMs - 120)).toBeLessThan(45);
  });

  it('derives a gate above the ambient noise floor', () => {
    const n = noiseFromFrames([0.001, 0.0011, 0.0009, 0.001]);
    expect(n.floorDb).toBeCloseTo(-60, 0);
    expect(n.gateDb).toBeCloseTo(-52, 0);
  });
});
