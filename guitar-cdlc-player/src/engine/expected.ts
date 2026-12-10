import { fretMidi, midiToFreq } from '../audio/notes';
import { Tech, type NoteGem, type PlayChart } from '../types/song';

/** Natural-harmonic node fret -> partial number. */
const HARMONIC_PARTIAL: Record<number, number> = { 3: 6, 4: 5, 5: 4, 7: 3, 9: 5, 12: 2, 15: 5, 16: 5, 19: 3, 24: 4 };

export interface ExpectedPitch {
  /** Base frequency at the attack. */
  freq: number;
  /** Additional acceptable frequency range (bends): [min, max] in Hz. */
  min: number;
  max: number;
  midi: number;
}

export type GemJudgeKind = 'pitched' | 'muted' | 'unsupported';

export function gemKind(g: NoteGem): GemJudgeKind {
  if (g.tech & Tech.PinchHarmonic) return 'unsupported';
  if (g.tech & Tech.FretHandMute) return 'muted';
  if (g.tech & Tech.Harmonic && HARMONIC_PARTIAL[g.fret] === undefined) return 'unsupported';
  return 'pitched';
}

export function expectedPitch(g: NoteGem, chart: PlayChart, a4: number): ExpectedPitch {
  const { tuning, capo, centOffset } = chart.info;
  let midi: number;
  if (g.tech & Tech.Harmonic && HARMONIC_PARTIAL[g.fret] !== undefined) {
    midi = fretMidi(g.string, 0, tuning, capo, chart.isBass) + 12 * Math.log2(HARMONIC_PARTIAL[g.fret]);
  } else {
    midi = fretMidi(g.string, g.fret, tuning, capo, chart.isBass);
  }
  const freq = midiToFreq(midi, a4, centOffset);
  const bendUp = g.tech & Tech.Bend ? Math.max(g.bend, ...g.bends.map((b) => b.step)) * 2 : 0;
  return { freq, midi, min: freq, max: midiToFreq(midi + bendUp, a4, centOffset) };
}
