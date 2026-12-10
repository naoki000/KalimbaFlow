import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { Psarc, bytesSource } from '../src/cdlc/psarc';
import { inspectPsarc } from '../src/cdlc/loader';
import { parseWav } from '../src/workers/decode';
import { fixture, hasFixtures } from './helpers';

const wasmDir = join(import.meta.dirname, '..', 'public', 'wasm');
const hasWasm = existsSync(join(wasmDir, 'vgmstream-cli.wasm'));

/** Runs the same vgmstream build the browser worker uses, inside Node. */
function decodeWithVgmstream(wem: Uint8Array): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const g = globalThis as Record<string, unknown>;
    g.require = createRequire(import.meta.url);
    g.__dirname = wasmDir;
    g.__filename = join(wasmDir, 'vgmstream-cli.js');
    g.Module = {
      noInitialRun: true,
      print: () => {},
      printErr: () => {},
      locateFile: (p: string) => join(wasmDir, p),
      onRuntimeInitialized() {
        try {
          const FS = g.FS as { writeFile(p: string, d: Uint8Array): void; readFile(p: string): Uint8Array };
          FS.writeFile('/in.wem', wem);
          try {
            (g.callMain as (a: string[]) => void)(['-o', '/out.wav', '/in.wem']);
          } catch {
            /* ExitStatus */
          }
          resolve(FS.readFile('/out.wav'));
        } catch (e) {
          reject(e);
        }
      },
    };
    vm.runInThisContext(readFileSync(join(wasmDir, 'vgmstream-cli.js'), 'utf8'));
  });
}

describe.skipIf(!hasFixtures || !hasWasm)('WEM decoding (vgmstream wasm)', () => {
  it('decodes the main song audio extracted from a real PSARC', async () => {
    const psarc = await Psarc.open(bytesSource(fixture('test_p.psarc')!));
    const [song] = await inspectPsarc(psarc, 'test_p.psarc', 'x');
    const wem = await psarc.read(song.audioPath);
    const wav = await decodeWithVgmstream(wem);
    const info = parseWav(wav.slice().buffer);
    expect(info.channels).toBe(2);
    expect(info.sampleRate).toBe(48000);
    // Full-length song (manifest SongLength 52.478 s), not the ~30 s preview
    expect(info.frames / info.sampleRate).toBeGreaterThan(45);
    expect(info.frames / info.sampleRate).toBeLessThan(60);
    // Not silence
    const pcm = new Int16Array(info.wav, info.dataOffset, Math.min(info.frames * 2, 2_000_000));
    let peak = 0;
    for (const s of pcm) peak = Math.max(peak, Math.abs(s));
    expect(peak).toBeGreaterThan(1000);
  }, 60_000);
});
