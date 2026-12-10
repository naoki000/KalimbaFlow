export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** MIDI note of each open string in E standard (index 0 = lowest string). */
export const GUITAR_OPEN_MIDI = [40, 45, 50, 55, 59, 64];
export const BASS_OPEN_MIDI = [28, 33, 38, 43, 47, 52];

export function midiToFreq(midi: number, a4 = 440, centOffset = 0): number {
  return a4 * 2 ** ((midi - 69) / 12 + centOffset / 1200);
}

export function freqToMidi(freq: number, a4 = 440): number {
  return 69 + 12 * Math.log2(freq / a4);
}

export function centsBetween(freq: number, target: number): number {
  return 1200 * Math.log2(freq / target);
}

export function noteName(midi: number): string {
  const m = Math.round(midi);
  return `${NOTE_NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
}

/** Open-string MIDI notes for an arrangement tuning (Rocksmith semantics). */
export function openStringMidi(tuning: number[], isBass: boolean): number[] {
  const base = isBass ? BASS_OPEN_MIDI : GUITAR_OPEN_MIDI;
  return base.map((m, i) => m + (tuning[i] ?? 0));
}

/** Rocksmith fret -> MIDI (capo applies to open notes: frets are absolute). */
export function fretMidi(string: number, fret: number, tuning: number[], capo: number, isBass: boolean): number {
  const f = capo > 0 && fret === 0 ? capo : fret;
  return openStringMidi(tuning, isBass)[string] + f;
}

const KNOWN_TUNINGS: [string, number[]][] = [
  ['E Standard', [0, 0, 0, 0, 0, 0]],
  ['Drop D', [-2, 0, 0, 0, 0, 0]],
  ['Eb Standard', [-1, -1, -1, -1, -1, -1]],
  ['Drop Db', [-3, -1, -1, -1, -1, -1]],
  ['D Standard', [-2, -2, -2, -2, -2, -2]],
  ['Drop C', [-4, -2, -2, -2, -2, -2]],
  ['C# Standard', [-3, -3, -3, -3, -3, -3]],
  ['Drop B', [-5, -3, -3, -3, -3, -3]],
  ['C Standard', [-4, -4, -4, -4, -4, -4]],
  ['Drop A#', [-6, -4, -4, -4, -4, -4]],
  ['B Standard', [-5, -5, -5, -5, -5, -5]],
  ['Drop A', [-7, -5, -5, -5, -5, -5]],
  ['Open G', [-2, -2, 0, 0, 0, -2]],
  ['Open D', [-2, 0, 0, -1, -2, -2]],
  ['Open E', [0, 2, 2, 1, 0, 0]],
  ['DADGAD', [-2, 0, 0, 0, -2, -2]],
  ['F Standard', [1, 1, 1, 1, 1, 1]],
];

export function tuningName(tuning: number[], isBass = false): string {
  const t = tuning.slice(0, isBass ? 4 : 6);
  for (const [name, offs] of KNOWN_TUNINGS) if (offs.slice(0, t.length).every((v, i) => v === t[i])) return name;
  return openStringMidi(tuning, isBass)
    .slice(0, isBass ? 4 : 6)
    .map((m) => NOTE_NAMES[((m % 12) + 12) % 12])
    .join(' ');
}
