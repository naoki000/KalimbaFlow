import { unzlibSync } from 'fflate';
import { BinaryReader } from './binary';
import { aesCtr } from './aes';
import { SNG_KEY_MAC, SNG_KEY_PC } from './keys';

export type Platform = 'pc' | 'mac';

/** Note mask bits (see docs/RESEARCH.md; from Rocksmith2014.NET Masks.fs, MIT). */
export const NoteMask = {
  Chord: 0x2,
  Open: 0x4,
  FretHandMute: 0x8,
  Tremolo: 0x10,
  Harmonic: 0x20,
  PalmMute: 0x40,
  Slap: 0x80,
  Pluck: 0x100,
  HammerOn: 0x200,
  PullOff: 0x400,
  Slide: 0x800,
  Bend: 0x1000,
  Sustain: 0x2000,
  Tap: 0x4000,
  PinchHarmonic: 0x8000,
  Vibrato: 0x10000,
  Mute: 0x20000,
  Ignore: 0x40000,
  LeftHand: 0x80000,
  RightHand: 0x100000,
  HighDensity: 0x200000,
  UnpitchedSlide: 0x400000,
  Single: 0x800000,
  ChordNotes: 0x1000000,
  DoubleStop: 0x2000000,
  Accent: 0x4000000,
  Parent: 0x8000000,
  Child: 0x10000000,
  Arpeggio: 0x20000000,
  ChordPanel: 0x80000000,
} as const;

export interface SngBeat { time: number; measure: number; beat: number; phraseIteration: number; mask: number }
export interface SngPhrase { solo: number; disparity: number; ignore: number; maxDifficulty: number; iterationCount: number; name: string }
export interface SngChord { mask: number; frets: number[]; fingers: number[]; notes: number[]; name: string }
export interface SngBend { time: number; step: number }
export interface SngChordNotes { mask: number[]; bends: SngBend[][]; slideTo: number[]; slideUnpitchTo: number[]; vibrato: number[] }
export interface SngPhraseIteration { phraseId: number; startTime: number; endTime: number; difficulty: number[] }
export interface SngSection { name: string; number: number; startTime: number; endTime: number; startPhraseIterationId: number; endPhraseIterationId: number }
export interface SngAnchor { startTime: number; endTime: number; fret: number; width: number; phraseIterationId: number }
export interface SngFingerPrint { chordId: number; startTime: number; endTime: number }
export interface SngNote {
  mask: number;
  flags: number;
  time: number;
  string: number;
  fret: number;
  anchorFret: number;
  anchorWidth: number;
  chordId: number;
  chordNotesId: number;
  phraseId: number;
  phraseIterationId: number;
  fingerPrintId: [number, number];
  slideTo: number;
  slideUnpitchTo: number;
  leftHand: number;
  tap: number;
  pickDirection: number;
  slap: number;
  pluck: number;
  vibrato: number;
  sustain: number;
  maxBend: number;
  bends: SngBend[];
}
export interface SngLevel {
  difficulty: number;
  anchors: SngAnchor[];
  handShapes: SngFingerPrint[];
  arpeggios: SngFingerPrint[];
  notes: SngNote[];
}
export interface SngMetadata {
  maxScore: number;
  firstBeatLength: number;
  startTime: number;
  capo: number;
  lastConversionDateTime: string;
  part: number;
  songLength: number;
  tuning: number[];
  firstNoteTime: number;
  maxDifficulty: number;
}
export interface Sng {
  beats: SngBeat[];
  phrases: SngPhrase[];
  chords: SngChord[];
  chordNotes: SngChordNotes[];
  vocalCount: number;
  phraseIterations: SngPhraseIteration[];
  events: { time: number; name: string }[];
  tones: { time: number; id: number }[];
  sections: SngSection[];
  levels: SngLevel[];
  metadata: SngMetadata;
}

export class SngError extends Error {}

/** Decrypts (AES-CTR) and inflates an SNG from a PSARC. Returns the plain SNG bytes. */
export function unpackSng(data: Uint8Array, platform: Platform): Uint8Array {
  if (data.length < 28) throw new SngError('SNG too small');
  const r = new BinaryReader(data, true);
  if (r.u32() !== 0x4a) throw new SngError('Not an SNG file (bad magic)');
  const flags = r.u32();
  const iv = r.bytesN(16);
  const payload = data.subarray(24);
  const plain = flags & 2 ? aesCtr(platform === 'mac' ? SNG_KEY_MAC : SNG_KEY_PC, iv, payload) : payload;
  if (!(flags & 1)) return plain;
  const plainLength = new DataView(plain.buffer, plain.byteOffset, 4).getUint32(0, true);
  let inflated: Uint8Array;
  try {
    // Ignore trailing 56-byte signature: unzlib stops at the end of the deflate stream.
    inflated = unzlibSync(plain.subarray(4));
  } catch (e) {
    throw new SngError(`SNG decompression failed (wrong platform key?): ${(e as Error).message}`);
  }
  if (inflated.length !== plainLength) throw new SngError(`SNG length mismatch ${inflated.length} != ${plainLength}`);
  return inflated;
}

const readBend = (r: BinaryReader): SngBend => {
  const time = r.f32();
  const step = r.f32();
  r.skip(4);
  return { time, step };
};

const readFingerPrint = (r: BinaryReader): SngFingerPrint => {
  const fp = { chordId: r.i32(), startTime: r.f32(), endTime: r.f32() };
  r.skip(8);
  return fp;
};

function readNote(r: BinaryReader): SngNote {
  const mask = r.u32();
  const flags = r.u32();
  r.skip(4); // hash
  const time = r.f32();
  const string = r.i8();
  const fret = r.i8();
  const anchorFret = r.i8();
  const anchorWidth = r.i8();
  const chordId = r.i32();
  const chordNotesId = r.i32();
  const phraseId = r.i32();
  const phraseIterationId = r.i32();
  const fingerPrintId: [number, number] = [r.i16(), r.i16()];
  r.skip(6); // next/prev iteration note, parent prev note
  const slideTo = r.i8();
  const slideUnpitchTo = r.i8();
  const leftHand = r.i8();
  const tap = r.i8();
  const pickDirection = r.i8();
  const slap = r.i8();
  const pluck = r.i8();
  const vibrato = r.i16();
  const sustain = r.f32();
  const maxBend = r.f32();
  const bends = r.array(readBend);
  return {
    mask, flags, time, string, fret, anchorFret, anchorWidth, chordId, chordNotesId, phraseId, phraseIterationId,
    fingerPrintId, slideTo, slideUnpitchTo, leftHand, tap, pickDirection, slap, pluck, vibrato, sustain, maxBend, bends,
  };
}

function readLevel(r: BinaryReader): SngLevel {
  const difficulty = r.i32();
  const anchors = r.array((x) => {
    const a = { startTime: x.f32(), endTime: x.f32() };
    x.skip(8);
    const fret = x.i8();
    x.skip(3);
    return { ...a, fret, width: x.i32(), phraseIterationId: x.i32() };
  });
  r.array((x) => x.skip(12)); // anchor extensions
  const handShapes = r.array(readFingerPrint);
  const arpeggios = r.array(readFingerPrint);
  const notes = r.array(readNote);
  r.array((x) => x.f32());
  r.array((x) => x.i32());
  r.array((x) => x.i32());
  return { difficulty, anchors, handShapes, arpeggios, notes };
}

/** Parses a plain (decrypted, inflated) SNG. SNG is little-endian on both PC and Mac. */
export function parseSng(plain: Uint8Array): Sng {
  const r = new BinaryReader(plain, true);
  const beats = r.array((x) => ({ time: x.f32(), measure: x.i16(), beat: x.i16(), phraseIteration: x.i32(), mask: x.i32() }));
  const phrases = r.array((x) => {
    const solo = x.i8();
    const disparity = x.i8();
    const ignore = x.i8();
    x.skip(1);
    return { solo, disparity, ignore, maxDifficulty: x.i32(), iterationCount: x.i32(), name: x.str(32) };
  });
  const chords = r.array((x) => {
    const mask = x.u32();
    const frets = Array.from({ length: 6 }, () => x.i8());
    const fingers = Array.from({ length: 6 }, () => x.i8());
    const notes = Array.from({ length: 6 }, () => x.i32());
    return { mask, frets, fingers, notes, name: x.str(32) };
  });
  const chordNotes = r.array((x) => {
    const mask = Array.from({ length: 6 }, () => x.u32());
    const bends = Array.from({ length: 6 }, () => {
      const values = Array.from({ length: 32 }, () => readBend(x));
      const used = x.i32();
      return values.slice(0, Math.max(0, Math.min(32, used)));
    });
    const slideTo = Array.from({ length: 6 }, () => x.i8());
    const slideUnpitchTo = Array.from({ length: 6 }, () => x.i8());
    const vibrato = Array.from({ length: 6 }, () => x.i16());
    return { mask, bends, slideTo, slideUnpitchTo, vibrato };
  });
  const vocalCount = r.array((x) => x.skip(60)).length;
  if (vocalCount > 0) {
    r.array((x) => x.skip(32)); // symbols headers
    r.array((x) => x.skip(144)); // symbols textures
    r.array((x) => x.skip(44)); // symbol definitions
  }
  const phraseIterations = r.array((x) => ({
    phraseId: x.i32(),
    startTime: x.f32(),
    endTime: x.f32(),
    difficulty: [x.i32(), x.i32(), x.i32()],
  }));
  r.array((x) => x.skip(16)); // phrase extra info
  r.array((x) => {
    x.skip(4);
    x.array((y) => y.i32());
  }); // new linked difficulties
  r.array((x) => x.skip(260)); // actions
  const events = r.array((x) => ({ time: x.f32(), name: x.str(256) }));
  const tones = r.array((x) => ({ time: x.f32(), id: x.i32() }));
  r.array((x) => x.skip(8)); // DNAs
  const sections = r.array((x) => {
    const s = {
      name: x.str(32),
      number: x.i32(),
      startTime: x.f32(),
      endTime: x.f32(),
      startPhraseIterationId: x.i32(),
      endPhraseIterationId: x.i32(),
    };
    x.skip(36);
    return s;
  });
  const levels = r.array(readLevel);
  r.skip(32); // max score, notes counts, points per note (4 doubles)
  const firstBeatLength = r.f32();
  const startTime = r.f32();
  const capo = r.i8();
  const lastConversionDateTime = r.str(32);
  const part = r.i16();
  const songLength = r.f32();
  const tuning = r.array((x) => x.i16());
  r.skip(4);
  const firstNoteTime = r.f32();
  const maxDifficulty = r.i32();
  return {
    beats, phrases, chords, chordNotes, vocalCount, phraseIterations, events, tones, sections, levels,
    metadata: { maxScore: 0, firstBeatLength, startTime, capo, lastConversionDateTime, part, songLength, tuning, firstNoteTime, maxDifficulty },
  };
}

/** Tries the expected platform key first, then the other one (some CDLC are mislabelled). */
export function readSng(data: Uint8Array, platform: Platform): { sng: Sng; platform: Platform } {
  const order: Platform[] = platform === 'mac' ? ['mac', 'pc'] : ['pc', 'mac'];
  let lastError: unknown;
  for (const p of order) {
    try {
      return { sng: parseSng(unpackSng(data, p)), platform: p };
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError instanceof Error ? lastError : new SngError('Unreadable SNG');
}
