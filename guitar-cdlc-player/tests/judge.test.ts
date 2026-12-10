import { describe, expect, it } from 'vitest';
import { Judge, type JudgeFrame, type NoteResult } from '../src/engine/judge';
import { Spectrum } from '../src/audio/dsp';
import { defaultSettings, type InputMode } from '../src/settings/settings';
import type { NoteGem, PlayChart, PlayEvent } from '../src/types/song';
import { fretMidi } from '../src/audio/notes';
import { SR, analyzeSignal, freqOf, noise, pluck } from './synth';

const gem = (string: number, fret: number, tech = 0): NoteGem => ({ string, fret, sustain: 0, tech, slideTo: -1, slideUnpitchTo: -1, bend: 0, bends: [], finger: -1 });

function makeChart(): PlayChart {
  const notes: [number, number, number][] = [
    [1.0, 2, 2], // E3
    [1.5, 3, 2], // A3
    [2.0, 4, 0], // B3
    [2.5, 5, 3], // G4
    [3.0, 1, 3], // C3
    [3.5, 2, 5], // G3
  ];
  const events: PlayEvent[] = notes.map(([time, s, f], index) => ({ index, time, sustain: 0, chordId: -1, isChord: false, highDensity: false, gems: [gem(s, f)], phraseIteration: 0 }));
  // E major chord at 4.5 s
  events.push({ index: events.length, time: 4.5, sustain: 0, chordId: 0, isChord: true, highDensity: false, gems: [gem(0, 0), gem(1, 2), gem(2, 2), gem(3, 1), gem(4, 0), gem(5, 0)], phraseIteration: 0 });
  return {
    info: { id: 'a', name: 'Lead', kind: 'lead', represent: true, bonus: false, tuning: [0, 0, 0, 0, 0, 0], capo: 0, centOffset: 0, sngPath: '', maxDifficulty: 0, noteCount: events.length },
    difficultyPercent: 100, songLength: 6, beats: [], sections: [{ name: 's', number: 1, start: 0, end: 6 }], phraseIterations: [],
    chordTemplates: [{ id: 0, name: 'E', frets: [0, 2, 2, 1, 0, 0], fingers: [-1, 2, 3, 1, -1, -1], arpeggio: false }],
    events, handShapes: [], anchors: [], isBass: false,
  };
}

const midiOf = (e: PlayEvent) => e.gems.map((g) => fretMidi(g.string, g.fret, [0, 0, 0, 0, 0, 0], 0, false));

/** Renders the chart as audio; `shift` transposes every note (wrong-note simulation). */
function render(chart: PlayChart, amp: number, shift = 0): Float32Array {
  const x = new Float32Array(SR * 6);
  for (const e of chart.events) for (const m of midiOf(e)) pluck(x, e.time + (e.isChord ? 0.004 * m % 0.02 : 0), freqOf(m + shift), amp / Math.sqrt(e.gems.length), 0.45);
  return x;
}

function run(mode: InputMode, mic: Float32Array, reference?: { song: Float32Array; gain: number; delay: number }): NoteResult[] {
  const s = defaultSettings();
  const profile = mode === 'none' ? s.profiles.usb : s.profiles[mode];
  const chart = makeChart();
  const judge = new Judge(chart, { mode, profile: { ...profile, gainDb: 0 }, a4: 440, rate: 1, chordJudge: true });
  const results: NoteResult[] = [];
  judge.onResult((r) => results.push(r));
  const spec = new Spectrum(8192);
  // Detector latency is compensated by the calibrated input offset in the app.
  const offset = 0.03;
  for (const fr of analyzeSignal(mic)) {
    const f: JudgeFrame = { songTime: fr.time - offset, rms: fr.rms, freq: fr.freq, clarity: fr.clarity, spectrum: fr.spectrum, binHz: fr.binHz };
    if (reference && fr.spectrum) {
      const end = Math.floor((fr.time - reference.delay) * SR);
      const win = new Float32Array(8192);
      for (let i = 0; i < 8192; i++) win[i] = reference.song[end - 8192 + i] ?? 0;
      f.bleed = spec.compute(win).map((v) => v * reference.gain);
    }
    judge.feed(f);
    judge.update(f.songTime);
  }
  judge.update(100);
  return results;
}

const count = (rs: NoteResult[], ...v: string[]) => rs.filter((r) => v.includes(r.verdict)).length;
const singles = (rs: NoteResult[]) => rs.filter((r) => !r.event.isChord);

describe('Judge - USB (clean DI signal)', () => {
  it('hits correctly played notes and the chord', () => {
    const mic = render(makeChart(), 0.5);
    noise(mic, 0.0005);
    const rs = run('usb', mic);
    expect(rs).toHaveLength(7);
    expect(count(singles(rs), 'hit')).toBe(6);
    const chord = rs.find((r) => r.event.isChord)!;
    expect(['hit', 'partial']).toContain(chord.verdict);
  });

  it('misses wrong notes (semitone off) and silence', () => {
    const wrong = render(makeChart(), 0.5, 1);
    const wr = singles(run('usb', wrong));
    expect(count(wr, 'hit', 'early', 'late')).toBe(0);
    // MISS reasons come from what was actually detected, not from mere input presence.
    for (const r of wr) {
      expect(r.missReason).toBe('wrong-pitch');
      expect(Math.abs((r.detectedCents ?? 0) - 100)).toBeLessThan(25);
    }
    const silent = new Float32Array(SR * 6);
    noise(silent, 0.0005);
    const sr = run('usb', silent);
    expect(count(sr, 'hit', 'early', 'late', 'partial')).toBe(0);
    expect(singles(sr).every((r) => r.missReason === 'quiet')).toBe(true);
  });

  it('misses notes played an octave lower (not excused as a detector octave error)', () => {
    const low = render(makeChart(), 0.5, -12);
    noise(low, 0.0005);
    const rs = singles(run('usb', low));
    expect(count(rs, 'hit', 'early', 'late')).toBe(0);
    expect(rs.filter((r) => r.missReason === 'octave').length).toBeGreaterThanOrEqual(5);
  });

  it('classifies late playing as LATE', () => {
    const chart = makeChart();
    const x = new Float32Array(SR * 6);
    for (const e of chart.events.filter((e) => !e.isChord)) pluck(x, e.time + 0.15, freqOf(midiOf(e)[0]), 0.5, 0.3);
    const rs = singles(run('usb', x));
    expect(count(rs, 'late')).toBe(6);
  });
});

describe('Judge - raw microphone with song bleed', () => {
  const song = () => render(makeChart(), 0.5);
  const delayed = (x: Float32Array, d: number, g: number) => {
    const y = new Float32Array(x.length);
    const k = Math.round(d * SR);
    for (let i = k; i < x.length; i++) y[i] = x[i - k] * g;
    return y;
  };

  it('without bleed suppression the song itself is (wrongly) judged as playing', () => {
    const mic = delayed(song(), 0.03, 0.3);
    noise(mic, 0.002);
    expect(count(run('acoustic', mic), 'hit', 'early', 'late')).toBeGreaterThan(3);
  });

  it('with reference-based suppression, song bleed alone produces no hits', () => {
    const s = song();
    const mic = delayed(s, 0.03, 0.3);
    noise(mic, 0.002);
    const rs = run('acoustic', mic, { song: s, gain: 0.3, delay: 0.03 });
    expect(count(rs, 'hit', 'early', 'late', 'partial')).toBe(0);
  });

  it('with suppression, a real performance over the bleed is still detected', () => {
    const s = song();
    const mic = delayed(s, 0.03, 0.3);
    const guitar = render(makeChart(), 0.5);
    for (let i = 0; i < mic.length; i++) mic[i] += guitar[i];
    noise(mic, 0.002);
    const rs = run('acoustic', mic, { song: s, gain: 0.3, delay: 0.03 });
    expect(count(singles(rs), 'hit', 'early', 'late')).toBeGreaterThanOrEqual(5);
  });
});

