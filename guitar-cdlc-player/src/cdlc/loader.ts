import type { Psarc } from './psarc';
import { readSng, NoteMask, type Sng, type SngLevel, type SngNote } from './sng';
import { decodeDds, type RgbaImage } from './dds';
import { arrangementFromManifest, isVocals, parseManifest, urnName, type ManifestAttributes } from './manifest';
import type { ArrangementInfo, NoteGem, PlayChart, PlayEvent, SongInfo, Platform } from '../types/song';
import { Tech } from '../types/song';

export class CdlcError extends Error {}

export function detectPlatform(psarc: Psarc): Platform {
  if (psarc.entries.some((e) => e.name.startsWith('songs/bin/macos/') || e.name.startsWith('audio/mac/'))) return 'mac';
  return 'pc';
}

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** Extracts every playable song (grouped by SongKey) contained in a PSARC. */
export async function inspectPsarc(psarc: Psarc, fileName: string, fileId: string): Promise<SongInfo[]> {
  const platform = detectPlatform(psarc);
  const manifests = psarc.find((n) => n.startsWith('manifests/') && n.endsWith('.json'));
  if (manifests.length === 0) throw new CdlcError('No arrangement manifests found (not a Rocksmith 2014 song archive?)');
  const sngs = psarc.find((n) => n.endsWith('.sng'));
  const groups = new Map<string, { attrs: ManifestAttributes[]; arrangements: ArrangementInfo[] }>();

  for (const m of manifests) {
    const attrs = parseManifest(await psarc.readEntry(m));
    if (!attrs || isVocals(attrs)) continue;
    const sngName = `${urnName(attrs.SongAsset)}.sng`.toLowerCase();
    const sng = sngs.find((e) => baseName(e.name).toLowerCase() === sngName);
    if (!sng) continue;
    const key = attrs.SongKey ?? attrs.DLCKey ?? 'song';
    const g = groups.get(key) ?? { attrs: [], arrangements: [] };
    g.attrs.push(attrs);
    g.arrangements.push(arrangementFromManifest(attrs, sng.name));
    groups.set(key, g);
  }
  if (groups.size === 0) throw new CdlcError('No guitar/bass arrangements found in this archive');

  const wems = psarc.find((n) => n.endsWith('.wem'));
  const songs: SongInfo[] = [];
  for (const [songKey, g] of groups) {
    const a = g.attrs[0];
    const audio = await chooseAudio(psarc, wems.map((w) => w.name), a.SongBank, a.PreviewBankPath);
    if (!audio.main) throw new CdlcError(`No audio (.wem) found for ${a.SongName ?? songKey}`);
    const artBase = urnName(a.AlbumArt);
    const art = ['256', '128', '64'].map((s) => `gfxassets/album_art/${artBase}_${s}.dds`).find((p) => psarc.get(p));
    const order = { lead: 0, combo: 1, rhythm: 2, bass: 3, other: 4 };
    g.arrangements.sort((x, y) => order[x.kind] - order[y.kind] || Number(y.represent) - Number(x.represent));
    songs.push({
      id: `${fileId}:${songKey}`,
      fileId,
      songKey,
      fileName,
      platform,
      title: a.SongName ?? fileName,
      artist: a.ArtistName ?? '',
      album: a.AlbumName ?? '',
      year: a.SongYear ?? 0,
      duration: a.SongLength ?? 0,
      averageTempo: a.SongAverageTempo ?? 0,
      arrangements: g.arrangements,
      audioPath: audio.main,
      previewAudioPath: audio.preview,
      albumArtPath: art,
    });
  }
  return songs;
}

function findIds(bank: Uint8Array, ids: number[]): Set<number> {
  const found = new Set<number>();
  const dv = new DataView(bank.buffer, bank.byteOffset, bank.byteLength);
  const wanted = new Set(ids);
  for (let i = 0; i + 4 <= bank.length; i++) {
    const v = dv.getUint32(i, true);
    if (wanted.has(v)) found.add(v);
  }
  return found;
}

/** Picks the full-song WEM: the one referenced by the main sound bank, never the preview. */
export async function chooseAudio(
  psarc: Psarc,
  wemNames: string[],
  songBank?: string,
  previewBank?: string,
): Promise<{ main?: string; preview?: string }> {
  const idOf = (n: string) => Number(baseName(n).replace(/\.wem$/i, ''));
  const ids = wemNames.map(idOf).filter((x) => Number.isFinite(x));
  const bankEntry = (name?: string) => (name ? psarc.entries.find((e) => baseName(e.name) === name) : undefined);
  const size = (n: string) => psarc.get(n)?.length ?? 0;
  const bySize = [...wemNames].sort((a, b) => size(b) - size(a));
  let main: string | undefined;
  let preview: string | undefined;
  const mb = bankEntry(songBank) ?? psarc.entries.find((e) => e.name.endsWith('.bnk') && !e.name.includes('_preview'));
  if (mb) {
    const hits = findIds(await psarc.readEntry(mb), ids);
    main = bySize.find((n) => hits.has(idOf(n)));
  }
  const pb = bankEntry(previewBank) ?? psarc.entries.find((e) => e.name.endsWith('_preview.bnk'));
  if (pb) {
    const hits = findIds(await psarc.readEntry(pb), ids);
    preview = bySize.find((n) => hits.has(idOf(n)) && n !== main);
  }
  main ??= bySize.find((n) => n !== preview);
  return { main, preview };
}

export async function readAlbumArt(psarc: Psarc, song: SongInfo): Promise<RgbaImage | null> {
  if (!song.albumArtPath) return null;
  try {
    return decodeDds(await psarc.read(song.albumArtPath));
  } catch {
    return null;
  }
}

export async function readSongSng(psarc: Psarc, song: SongInfo, arr: ArrangementInfo): Promise<Sng> {
  return readSng(await psarc.read(arr.sngPath), song.platform).sng;
}

function techFromMask(m: number): number {
  let t = 0;
  if (m & NoteMask.HammerOn) t |= Tech.HammerOn;
  if (m & NoteMask.PullOff) t |= Tech.PullOff;
  if (m & NoteMask.Slide) t |= Tech.Slide;
  if (m & NoteMask.UnpitchedSlide) t |= Tech.UnpitchedSlide;
  if (m & NoteMask.Bend) t |= Tech.Bend;
  if (m & NoteMask.Vibrato) t |= Tech.Vibrato;
  if (m & NoteMask.Harmonic) t |= Tech.Harmonic;
  if (m & NoteMask.PinchHarmonic) t |= Tech.PinchHarmonic;
  if (m & NoteMask.PalmMute) t |= Tech.PalmMute;
  if (m & (NoteMask.Mute | NoteMask.FretHandMute)) t |= Tech.FretHandMute;
  if (m & NoteMask.Tremolo) t |= Tech.Tremolo;
  if (m & NoteMask.Accent) t |= Tech.Accent;
  if (m & NoteMask.Tap) t |= Tech.Tap;
  if (m & NoteMask.Slap) t |= Tech.Slap;
  if (m & NoteMask.Pluck) t |= Tech.Pluck;
  if (m & NoteMask.Sustain) t |= Tech.Sustain;
  if (m & NoteMask.Child) t |= Tech.LinkedChild;
  if (m & NoteMask.Ignore) t |= Tech.Ignore;
  return t;
}

function gemsFor(sng: Sng, n: SngNote): NoteGem[] {
  const isChord = (n.mask & NoteMask.Chord) !== 0 && n.chordId >= 0 && n.chordId < sng.chords.length;
  if (!isChord) {
    return [{
      string: n.string,
      fret: n.fret,
      sustain: n.sustain,
      tech: techFromMask(n.mask),
      slideTo: n.slideTo,
      slideUnpitchTo: n.slideUnpitchTo,
      bend: n.maxBend,
      bends: n.bends,
      finger: n.leftHand,
    }];
  }
  const tpl = sng.chords[n.chordId];
  const cn = n.chordNotesId >= 0 ? sng.chordNotes[n.chordNotesId] : undefined;
  const chordTech = techFromMask(n.mask & (NoteMask.FretHandMute | NoteMask.PalmMute | NoteMask.Accent | NoteMask.Ignore));
  const gems: NoteGem[] = [];
  for (let s = 0; s < 6; s++) {
    if (tpl.frets[s] < 0) continue;
    const bends = cn?.bends[s] ?? [];
    gems.push({
      string: s,
      fret: tpl.frets[s],
      sustain: n.sustain,
      tech: chordTech | (cn ? techFromMask(cn.mask[s]) : 0),
      slideTo: cn?.slideTo[s] ?? -1,
      slideUnpitchTo: cn?.slideUnpitchTo[s] ?? -1,
      bend: bends.reduce((m, b) => Math.max(m, b.step), 0),
      bends,
      finger: tpl.fingers[s],
    });
  }
  return gems;
}

/**
 * The song audio was pitch-shifted by `semitones`: the player tunes the guitar `semitones`
 * higher than the CDLC tuning (e.g. Eb Standard song +1 -> play in E Standard), frets unchanged.
 * Expected pitches must follow the same shift.
 */
export function transposeChart(chart: PlayChart, semitones: number): PlayChart {
  if (!semitones) return chart;
  return { ...chart, info: { ...chart.info, tuning: chart.info.tuning.map((v) => v + semitones) } };
}

/** Semitone shift that turns a uniformly offset tuning (Eb, D, C# Standard...) into E Standard. */
export function toEStandardShift(tuning: number[], isBass: boolean): number | null {
  const t = tuning.slice(0, isBass ? 4 : 6);
  if (t.length === 0 || t.some((v) => v !== t[0]) || t[0] === 0) return null;
  return -t[0];
}

/**
 * Resolves the notes actually displayed for a difficulty percentage, using Rocksmith's own
 * dynamic-difficulty levels: each phrase iteration uses level round(maxDifficulty * pct).
 * Notes are never thinned or generated by this app.
 */
export function buildChart(sng: Sng, info: ArrangementInfo, difficultyPercent = 100): PlayChart {
  const levels = new Map<number, SngLevel>(sng.levels.map((l) => [l.difficulty, l]));
  const levelFor = (maxDiff: number): SngLevel | undefined => {
    let d = difficultyPercent >= 100 ? maxDiff : Math.round((maxDiff * Math.max(0, difficultyPercent)) / 100);
    while (d >= 0 && !levels.has(d)) d--;
    return levels.get(d) ?? sng.levels[0];
  };
  const pis = sng.phraseIterations.map((pi, i) => {
    const ph = sng.phrases[pi.phraseId];
    const next = sng.phraseIterations[i + 1];
    return {
      phraseId: pi.phraseId,
      name: ph?.name ?? '',
      start: pi.startTime,
      end: next ? next.startTime : Math.max(pi.endTime, sng.metadata.songLength),
      maxDifficulty: ph?.maxDifficulty ?? 0,
    };
  });
  const ranges = pis.length ? pis : [{ phraseId: 0, name: '', start: 0, end: Infinity, maxDifficulty: sng.metadata.maxDifficulty }];

  const events: PlayEvent[] = [];
  const handShapes: PlayChart['handShapes'] = [];
  const anchors: PlayChart['anchors'] = [];
  ranges.forEach((pi, i) => {
    const level = levelFor(pi.maxDifficulty);
    if (!level) return;
    const lo = i === 0 ? -Infinity : pi.start;
    const hi = i === ranges.length - 1 ? Infinity : pi.end;
    const inRange = (t: number) => t >= lo && t < hi;
    for (const n of level.notes) {
      if (!inRange(n.time)) continue;
      const gems = gemsFor(sng, n);
      if (gems.length === 0) continue;
      const isChord = (n.mask & NoteMask.Chord) !== 0;
      events.push({
        index: 0,
        time: n.time,
        sustain: n.sustain,
        chordId: isChord ? n.chordId : -1,
        isChord,
        highDensity: (n.mask & NoteMask.HighDensity) !== 0,
        gems,
        phraseIteration: i,
      });
    }
    for (const h of level.handShapes) if (inRange(h.startTime)) handShapes.push({ chordId: h.chordId, start: h.startTime, end: h.endTime, arpeggio: false });
    for (const h of level.arpeggios) if (inRange(h.startTime)) handShapes.push({ chordId: h.chordId, start: h.startTime, end: h.endTime, arpeggio: true });
    for (const a of level.anchors) if (inRange(a.startTime)) anchors.push({ start: a.startTime, end: a.endTime, fret: a.fret, width: a.width });
  });
  events.sort((a, b) => a.time - b.time);
  events.forEach((e, i) => (e.index = i));
  handShapes.sort((a, b) => a.start - b.start);
  anchors.sort((a, b) => a.start - b.start);

  const tuning = sng.metadata.tuning.length >= 6 ? sng.metadata.tuning.slice(0, 6) : info.tuning;
  const capo = sng.metadata.capo > 0 ? sng.metadata.capo : info.capo;
  return {
    info: { ...info, tuning, capo },
    difficultyPercent,
    songLength: sng.metadata.songLength,
    beats: sng.beats.map((b) => ({ time: b.time, measure: b.measure, downbeat: (b.mask & 1) !== 0 || b.beat === 0 })),
    sections: sng.sections.map((s) => ({ name: s.name, number: s.number, start: s.startTime, end: s.endTime })),
    phraseIterations: pis,
    chordTemplates: sng.chords.map((c, id) => ({ id, name: c.name, frets: c.frets, fingers: c.fingers, arpeggio: (c.mask & 1) !== 0 })),
    events,
    handShapes,
    anchors,
    isBass: info.kind === 'bass',
  };
}
