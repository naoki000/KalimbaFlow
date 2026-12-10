import { describe, expect, it } from 'vitest';
import { Psarc, bytesSource } from '../src/cdlc/psarc';
import { parseSng, readSng, unpackSng } from '../src/cdlc/sng';
import { buildChart, inspectPsarc, readAlbumArt, readSongSng } from '../src/cdlc/loader';
import { fixture, hasFixtures } from './helpers';

describe.skipIf(!hasFixtures)('SNG (real files)', () => {
  it('decrypts PC and Mac packed SNGs to identical content', () => {
    const pc = unpackSng(fixture('packed_pc.sng')!, 'pc');
    const mac = unpackSng(fixture('packed_mac.sng')!, 'mac');
    expect(Buffer.from(pc).equals(Buffer.from(mac))).toBe(true);
    const sng = parseSng(pc);
    expect(sng.metadata.tuning).toHaveLength(6);
  });

  it('falls back to the other platform key for mislabelled files', () => {
    expect(readSng(fixture('packed_mac.sng')!, 'pc').platform).toBe('mac');
  });

  it('parses a full instrumental SNG with levels, chords and sections', () => {
    for (const name of ['unpacked.sng']) {
      const sng = parseSng(fixture(name)!);
      expect(sng.levels.length).toBeGreaterThan(0);
      expect(sng.beats.length).toBeGreaterThan(0);
      expect(sng.metadata.songLength).toBeGreaterThan(0);
      for (const l of sng.levels) for (const n of l.notes) {
        expect(n.time).toBeGreaterThanOrEqual(0);
        expect(n.string).toBeLessThan(6);
      }
    }
  });
});

describe.skipIf(!hasFixtures)('CDLC loader (real PSARC)', () => {
  for (const file of ['test_p.psarc', 'test_m.psarc']) {
    it(`extracts metadata, arrangements, audio and art from ${file}`, async () => {
      const psarc = await Psarc.open(bytesSource(fixture(file)!));
      const songs = await inspectPsarc(psarc, file, 'f');
      expect(songs).toHaveLength(1);
      const song = songs[0];
      expect(song.title).toBe('The Test');
      expect(song.artist).toBe('Integration');
      expect(song.album).toBe('Album Name');
      expect(song.duration).toBeCloseTo(52.478, 2);
      expect(song.arrangements.map((a) => a.kind)).toEqual(['lead', 'bass']);
      // Main audio is the larger WEM referenced by the main bank, not the preview.
      expect(psarc.get(song.audioPath)!.length).toBe(813436);
      expect(song.previewAudioPath).toBeDefined();
      const art = await readAlbumArt(psarc, song);
      expect(art?.width).toBe(256);
      expect(art?.height).toBe(256);

      const lead = song.arrangements[0];
      const sng = await readSongSng(psarc, song, lead);
      const full = buildChart(sng, lead, 100);
      expect(full.events.length).toBe(lead.noteCount); // Score_MaxNotes from the manifest
      expect(full.info.tuning).toEqual([0, 0, 0, 0, 0, 0]);
      const easy = buildChart(sng, lead, 0);
      expect(easy.events.length).toBeLessThan(full.events.length);
      for (const e of full.events) {
        if (!e.isChord) continue;
        const tpl = full.chordTemplates[e.chordId];
        // Every fretted string of the template is present as a gem.
        expect(e.gems.length).toBe(tpl.frets.filter((f) => f >= 0).length);
      }
    });
  }
});
