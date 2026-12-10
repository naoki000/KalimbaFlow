import { describe, expect, it } from 'vitest';
import { Aes256, aesCfbDecrypt, aesCtr } from '../src/cdlc/aes';
import { Psarc, bytesSource } from '../src/cdlc/psarc';
import { fixture, hasFixtures } from './helpers';

const hex = (s: string) => new Uint8Array(s.match(/../g)!.map((b) => parseInt(b, 16)));
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

describe('AES-256', () => {
  it('matches the FIPS-197 AES-256 test vector', () => {
    const aes = new Aes256(hex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'));
    const out = new Uint8Array(16);
    aes.encryptBlock(hex('00112233445566778899aabbccddeeff'), 0, out, 0);
    expect(toHex(out)).toBe('8ea2b7ca516745bfeafc49904b496089');
  });

  it('decrypts NIST SP800-38A CFB128-AES256 and CTR-AES256 vectors', () => {
    const key = hex('603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4');
    const pt = hex('6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51');
    const cfb = aesCfbDecrypt(key, hex('000102030405060708090a0b0c0d0e0f'), hex('dc7e84bfda79164b7ecd8486985d386039ffed143b28b1c832113c6331e5407b'));
    expect(toHex(cfb)).toBe(toHex(pt));
    const ctr = aesCtr(key, hex('f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff'), pt);
    expect(toHex(ctr)).toBe('601ec313775789a5b7a7f504bbf3d228f443e3ca4d62b59aca84e990cacaf5c5');
  });
});

describe.skipIf(!hasFixtures)('PSARC (real DLC Builder output)', () => {
  it('lists entries of a PC archive with an encrypted TOC', async () => {
    const psarc = await Psarc.open(bytesSource(fixture('test_p.psarc')!));
    const names = psarc.entries.map((e) => e.name);
    expect(names.some((n) => n.endsWith('.sng'))).toBe(true);
    expect(names.some((n) => n.endsWith('.wem'))).toBe(true);
    expect(names.some((n) => n.endsWith('.json'))).toBe(true);
    for (const e of psarc.entries) {
      const data = await psarc.readEntry(e);
      expect(data.length).toBe(e.length);
    }
  });

  it('reads partially compressed archives', async () => {
    const psarc = await Psarc.open(bytesSource(fixture('partially_compressed_p.psarc')!));
    for (const e of psarc.entries) expect((await psarc.readEntry(e)).length).toBe(e.length);
  });

  it('rejects non-PSARC data', async () => {
    await expect(Psarc.open(bytesSource(new Uint8Array(64)))).rejects.toThrow(/PSARC/);
  });
});
