export type ArrangementKind = 'lead' | 'rhythm' | 'bass' | 'combo' | 'other';
export type Platform = 'pc' | 'mac';

export interface ArrangementInfo {
  id: string;
  name: string;
  kind: ArrangementKind;
  represent: boolean;
  bonus: boolean;
  /** Semitone offsets per string relative to E standard (bass: relative to E1 A1 D2 G2). */
  tuning: number[];
  capo: number;
  centOffset: number;
  sngPath: string;
  maxDifficulty: number;
  noteCount: number;
}

export interface SongInfo {
  /** `${fileHash}:${songKey}` */
  id: string;
  fileId: string;
  songKey: string;
  fileName: string;
  platform: Platform;
  title: string;
  artist: string;
  album: string;
  year: number;
  duration: number;
  averageTempo: number;
  arrangements: ArrangementInfo[];
  audioPath: string;
  previewAudioPath?: string;
  albumArtPath?: string;
}

/** Technique flags on a single gem (string/fret). */
export const Tech = {
  HammerOn: 1 << 0,
  PullOff: 1 << 1,
  Slide: 1 << 2,
  UnpitchedSlide: 1 << 3,
  Bend: 1 << 4,
  Vibrato: 1 << 5,
  Harmonic: 1 << 6,
  PinchHarmonic: 1 << 7,
  PalmMute: 1 << 8,
  FretHandMute: 1 << 9,
  Tremolo: 1 << 10,
  Accent: 1 << 11,
  Tap: 1 << 12,
  Slap: 1 << 13,
  Pluck: 1 << 14,
  Sustain: 1 << 15,
  /** Continuation of the previous note (linked); not re-struck. */
  LinkedChild: 1 << 16,
  Ignore: 1 << 17,
} as const;

export interface NoteGem {
  string: number;
  fret: number;
  sustain: number;
  tech: number;
  slideTo: number;
  slideUnpitchTo: number;
  /** Maximum bend in Rocksmith steps (1 = full/whole-tone bend, 0.5 = half-tone). */
  bend: number;
  bends: { time: number; step: number }[];
  /** Fret-hand finger 1-4 (0 = thumb), -1 = unknown. */
  finger: number;
}

export interface PlayEvent {
  index: number;
  time: number;
  sustain: number;
  /** -1 for single notes. */
  chordId: number;
  isChord: boolean;
  highDensity: boolean;
  gems: NoteGem[];
  phraseIteration: number;
}

export interface ChordTemplate {
  id: number;
  name: string;
  frets: number[];
  fingers: number[];
  arpeggio: boolean;
}

export interface HandShape {
  chordId: number;
  start: number;
  end: number;
  arpeggio: boolean;
}

export interface Anchor {
  start: number;
  end: number;
  fret: number;
  width: number;
}

export interface Beat {
  time: number;
  measure: number;
  downbeat: boolean;
}

export interface Section {
  name: string;
  number: number;
  start: number;
  end: number;
}

export interface PhraseIteration {
  phraseId: number;
  name: string;
  start: number;
  end: number;
  maxDifficulty: number;
}

/** A fully resolved, playable arrangement at a given difficulty. */
export interface PlayChart {
  info: ArrangementInfo;
  difficultyPercent: number;
  songLength: number;
  beats: Beat[];
  sections: Section[];
  phraseIterations: PhraseIteration[];
  chordTemplates: ChordTemplate[];
  events: PlayEvent[];
  handShapes: HandShape[];
  anchors: Anchor[];
  isBass: boolean;
}
