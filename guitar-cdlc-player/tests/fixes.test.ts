import { describe, expect, it } from 'vitest';
import { TabLayout } from '../src/renderer/tabLayout';
import { pitchShift } from '../src/audio/pitchShift';
import { Mpm } from '../src/audio/dsp';
import { centsBetween } from '../src/audio/notes';
import { expectedPitch } from '../src/engine/expected';
import { toEStandardShift, transposeChart } from '../src/cdlc/loader';
import type { NoteGem, PlayChart } from '../src/types/song';

const gem = (string: number, fret: number): NoteGem => ({ string, fret, sustain: 0, tech: 0, slideTo: -1, slideUnpitchTo: -1, bend: 0, bends: [], finger: -1 });

function chartOf(notes: [number, number, number][], tuning = [0, 0, 0, 0, 0, 0], capo = 0): PlayChart {
  return {
    info: { id: 'a', name: 'Lead', kind: 'lead', represent: true, bonus: false, tuning, capo, centOffset: 0, sngPath: '', maxDifficulty: 0, noteCount: 0 },
    difficultyPercent: 100, songLength: 10,
    beats: [0, 0.5, 1, 1.5, 2].map((time, i) => ({ time, measure: i / 4, downbeat: i % 4 === 0 })),
    sections: [], phraseIterations: [], chordTemplates: [],
    events: notes.map(([time, s, f], index) => ({ index, time, sustain: 0, chordId: -1, isChord: false, highDensity: false, gems: [gem(s, f)], phraseIteration: 0 })),
    handShapes: [], anchors: [], isBass: false,
  };
}

describe('TAB layout', () => {
  it('never lets dense two-digit fret numbers overlap (the "1111" bug), keeping time order', () => {
    // 32nd notes at 0.06 s on fret 12/14: 10 px apart at 170 px/s, but "12" is ~26 px wide.
    const notes: [number, number, number][] = Array.from({ length: 16 }, (_, i) => [1 + i * 0.06, 2, i % 2 ? 14 : 12]);
    const charW = 13, pad = 10;
    const L = new TabLayout(chartOf(notes), 170, charW, pad);
    for (let i = 1; i < notes.length; i++) {
      const dx = L.x(notes[i][0]) - L.x(notes[i - 1][0]);
      expect(dx).toBeGreaterThanOrEqual(2 * charW + pad - 1e-6);
    }
    // Monotonic and invertible: playhead/tap-to-seek use the same mapping.
    for (let t = 0; t < 3; t += 0.013) {
      expect(L.x(t + 0.01)).toBeGreaterThan(L.x(t));
      expect(L.t(L.x(t))).toBeCloseTo(t, 6);
    }
  });

  it('keeps real-time spacing where notes are sparse', () => {
    const L = new TabLayout(chartOf([[1, 0, 3], [2, 0, 5]]), 170, 13, 10);
    expect(L.x(2) - L.x(1)).toBeCloseTo(170, 6);
  });
});

describe('expected pitch from string / fret / tuning / capo / transpose', () => {
  it('follows the CDLC tuning (Eb Standard), capo and E-Standard transpose', () => {
    const eb = chartOf([], [-1, -1, -1, -1, -1, -1]);
    expect(expectedPitch(gem(0, 0), eb, 440).freq).toBeCloseTo(77.78, 1); // D#2
    expect(expectedPitch(gem(5, 3), eb, 440).freq).toBeCloseTo(369.99, 1); // F#4 (Eb tuning, 3rd fret)
    const capo = chartOf([], [0, 0, 0, 0, 0, 0], 2);
    expect(expectedPitch(gem(1, 0), capo, 440).freq).toBeCloseTo(123.47, 1); // open A with capo 2 = B2
    expect(toEStandardShift(eb.info.tuning, false)).toBe(1);
    expect(toEStandardShift([-2, 0, 0, 0, 0, 0], false)).toBeNull(); // Drop D can't become E Standard by transposing
    const shifted = transposeChart(eb, 1);
    expect(expectedPitch(gem(0, 0), shifted, 440).freq).toBeCloseTo(82.41, 1); // played in E Standard
  });
});

describe('pitch shift (WSOLA + resample)', () => {
  it('shifts pitch by a semitone and keeps the duration', () => {
    const sr = 48000;
    const x = new Float32Array(sr * 2);
    for (let i = 0; i < x.length; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / sr) + 0.25 * Math.sin((2 * Math.PI * 440 * i) / sr);
    const [y] = pitchShift([x], 1);
    expect(y.length).toBe(x.length);
    const r = new Mpm(2048).detect(y.subarray(sr / 2, sr / 2 + 2048), sr);
    expect(Math.abs(centsBetween(r.freq, 220 * 2 ** (1 / 12)))).toBeLessThan(10);
    const [z] = pitchShift([x], -2);
    const r2 = new Mpm(2048).detect(z.subarray(sr / 2, sr / 2 + 2048), sr);
    expect(Math.abs(centsBetween(r2.freq, 220 * 2 ** (-2 / 12)))).toBeLessThan(10);
  });
});
