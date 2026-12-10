import { describe, expect, it } from 'vitest';
import { FFT, Mpm, Spectrum, harmonicSalience } from '../src/audio/dsp';
import { centsBetween, fretMidi, tuningName } from '../src/audio/notes';
import { SR, freqOf, pluck } from './synth';

describe('MPM pitch detection', () => {
  it('detects the guitar range (drop C .. 17th fret high E) within 8 cents', () => {
    const mpm = new Mpm(2048);
    for (let midi = 36; midi <= 81; midi += 1) {
      const x = new Float32Array(SR);
      pluck(x, 0, freqOf(midi));
      const r = mpm.detect(x.subarray(4800, 4800 + 2048), SR);
      expect(Math.abs(centsBetween(r.freq, freqOf(midi))), `midi ${midi}`).toBeLessThan(8);
      expect(r.clarity).toBeGreaterThan(0.9);
    }
  });

  it('detects bass E1 with a 4096 window', () => {
    const mpm = new Mpm(4096);
    const x = new Float32Array(SR);
    pluck(x, 0, freqOf(28));
    const r = mpm.detect(x.subarray(4800, 4800 + 4096), SR, 25);
    expect(Math.abs(centsBetween(r.freq, freqOf(28)))).toBeLessThan(8);
  });

  it('reports no pitch for silence', () => {
    expect(new Mpm(2048).detect(new Float32Array(2048), SR).freq).toBe(0);
  });
});

describe('spectrum', () => {
  it('FFT round-trips', () => {
    const fft = new FFT(64);
    const re = Float32Array.from({ length: 64 }, (_, i) => Math.sin(i));
    const im = new Float32Array(64);
    const orig = re.slice();
    fft.transform(re, im);
    fft.transform(re, im, true);
    for (let i = 0; i < 64; i++) expect(re[i] / 64).toBeCloseTo(orig[i], 4);
  });

  it('gives harmonic salience to played notes, not to unrelated ones', () => {
    const x = new Float32Array(8192);
    pluck(x, 0, freqOf(57)); // A3
    const spec = new Spectrum(8192).compute(x);
    const hz = SR / 8192;
    expect(harmonicSalience(spec, hz, freqOf(57))).toBeGreaterThan(10 * harmonicSalience(spec, hz, freqOf(58)));
  });
});

describe('note math', () => {
  it('maps frets to MIDI with Rocksmith capo semantics', () => {
    expect(fretMidi(0, 0, [0, 0, 0, 0, 0, 0], 0, false)).toBe(40);
    expect(fretMidi(5, 3, [0, 0, 0, 0, 0, 0], 0, false)).toBe(67);
    expect(fretMidi(0, 0, [-2, 0, 0, 0, 0, 0], 0, false)).toBe(38);
    // Capo 2: open-string notes sound at the capo; fretted notes are absolute.
    expect(fretMidi(1, 0, [0, 0, 0, 0, 0, 0], 2, false)).toBe(47);
    expect(fretMidi(1, 4, [0, 0, 0, 0, 0, 0], 2, false)).toBe(49);
    expect(fretMidi(0, 0, [0, 0, 0, 0, 0, 0], 0, true)).toBe(28);
  });

  it('names tunings', () => {
    expect(tuningName([0, 0, 0, 0, 0, 0])).toBe('E Standard');
    expect(tuningName([-2, 0, 0, 0, 0, 0])).toBe('Drop D');
    expect(tuningName([-1, -1, -1, -1, -1, -1])).toBe('Eb Standard');
    expect(tuningName([-2, -2, -2, -2, -2, -2])).toBe('D Standard');
    expect(tuningName([1, 0, 0, 0, 0, 0])).toBe('F A D G B E');
  });
});
