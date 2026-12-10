import { Psarc, blobSource, PsarcError } from '../cdlc/psarc';
import { inspectPsarc, readAlbumArt, readSongSng, CdlcError } from '../cdlc/loader';
import { db, type FileRecord, type HistoryRecord, type SongRecord } from '../storage/db';
import { settings } from '../settings/settings';
import type { RgbaImage } from '../cdlc/dds';

export type ImportStage = 'reading' | 'parsing' | 'saving' | 'done' | 'duplicate' | 'error';

export interface ImportProgress {
  index: number;
  total: number;
  fileName: string;
  stage: ImportStage;
  message?: string;
  songs?: string[];
}

async function hashFile(file: Blob): Promise<string> {
  const buf = await file.arrayBuffer();
  if (crypto?.subtle) {
    const d = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Non-secure context fallback (dev over LAN http): FNV-1a over the whole file.
  const u8 = new Uint8Array(buf);
  let h = 0x811c9dc5;
  for (let i = 0; i < u8.length; i++) h = Math.imul(h ^ u8[i], 0x01000193);
  return `fnv${(h >>> 0).toString(16)}-${u8.length}`;
}

async function imageToPng(img: RgbaImage): Promise<Blob | undefined> {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const c = canvas.getContext('2d');
  if (!c) return undefined;
  c.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? undefined), 'image/png'));
}

/** Imports user-selected .psarc files into on-device storage. Nothing is uploaded anywhere. */
export async function importFiles(files: File[], onProgress: (p: ImportProgress) => void): Promise<void> {
  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    const base = { index, total: files.length, fileName: file.name };
    try {
      if (!/\.psarc$/i.test(file.name)) throw new CdlcError('Not a .psarc file');
      if (file.size < 64) throw new CdlcError('File is empty or truncated');
      onProgress({ ...base, stage: 'reading' });
      const id = await hashFile(file);
      if (await db.get<FileRecord>('files', id)) {
        onProgress({ ...base, stage: 'duplicate' });
        continue;
      }
      onProgress({ ...base, stage: 'parsing' });
      const psarc = await Psarc.open(blobSource(file));
      const songs = await inspectPsarc(psarc, file.name, id);
      // Validate each chart now so broken files are reported at import time, not at play time.
      for (const s of songs) for (const a of s.arrangements) await readSongSng(psarc, s, a);
      onProgress({ ...base, stage: 'saving' });
      const now = Date.now();
      await db.put<FileRecord>('files', { id, name: file.name, size: file.size, addedAt: now, blob: file });
      for (const s of songs) {
        const art = await readAlbumArt(psarc, s);
        await db.put<SongRecord>('songs', {
          ...s,
          art: art ? await imageToPng(art) : undefined,
          favorite: false,
          importedAt: now,
          lastPlayed: 0,
          playCount: 0,
          bestScore: {},
          bestAccuracy: {},
        });
      }
      onProgress({ ...base, stage: 'done', songs: songs.map((s) => `${s.artist} - ${s.title}`) });
    } catch (e) {
      const msg = e instanceof PsarcError || e instanceof CdlcError ? e.message : `Unreadable or corrupt file: ${(e as Error)?.message ?? e}`;
      onProgress({ ...base, stage: 'error', message: msg });
    }
  }
}

export const listSongs = () => db.all<SongRecord>('songs');

export async function openSongArchive(song: SongRecord): Promise<Psarc> {
  const file = await db.get<FileRecord>('files', song.fileId);
  if (!file) throw new Error('The CDLC file for this song is missing from storage (it may have been evicted). Please import it again.');
  return Psarc.open(blobSource(file.blob));
}

export async function deleteSong(song: SongRecord): Promise<void> {
  await db.delete('songs', song.id);
  for (const h of await db.byIndex<HistoryRecord>('history', 'songId', song.id)) await db.delete('history', h.id!);
  const others = await db.byIndex<SongRecord>('songs', 'fileId', song.fileId);
  if (others.length === 0) await db.delete('files', song.fileId);
}

export async function updateSong(id: string, patch: Partial<SongRecord>): Promise<void> {
  const s = await db.get<SongRecord>('songs', id);
  if (s) await db.put('songs', { ...s, ...patch });
}

export async function addHistory(h: HistoryRecord): Promise<void> {
  await db.put('history', h);
  const s = await db.get<SongRecord>('songs', h.songId);
  if (!s) return;
  await db.put('songs', {
    ...s,
    lastPlayed: h.date,
    playCount: s.playCount + 1,
    bestScore: { ...s.bestScore, [h.arrangementId]: Math.max(s.bestScore[h.arrangementId] ?? 0, h.score) },
    bestAccuracy: { ...s.bestAccuracy, [h.arrangementId]: Math.max(s.bestAccuracy[h.arrangementId] ?? 0, h.accuracy) },
  });
}

export const songHistory = (songId: string) => db.byIndex<HistoryRecord>('history', 'songId', songId);

/** Settings + play history + favourites (no song data: CDLC files are the user's own). */
export async function exportBackup(): Promise<Blob> {
  const songs = await listSongs();
  const data = {
    app: 'guitar-cdlc-player',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: settings.get(),
    history: await db.all<HistoryRecord>('history'),
    songs: songs.map((s) => ({ id: s.id, title: s.title, artist: s.artist, favorite: s.favorite, bestScore: s.bestScore, bestAccuracy: s.bestAccuracy, lastPlayed: s.lastPlayed, playCount: s.playCount })),
  };
  return new Blob([JSON.stringify(data)], { type: 'application/json' });
}

export async function importBackup(text: string): Promise<{ history: number }> {
  const data = JSON.parse(text);
  if (data?.app !== 'guitar-cdlc-player') throw new Error('Not a Guitar CDLC Player backup');
  settings.replace(data.settings);
  let count = 0;
  for (const h of (data.history ?? []) as HistoryRecord[]) {
    const { id: _id, ...rest } = h;
    await db.put('history', rest);
    count++;
  }
  for (const s of data.songs ?? []) {
    await updateSong(s.id, { favorite: s.favorite, bestScore: s.bestScore, bestAccuracy: s.bestAccuracy, lastPlayed: s.lastPlayed, playCount: s.playCount });
  }
  return { history: count };
}
