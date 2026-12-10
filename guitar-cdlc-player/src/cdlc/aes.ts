/**
 * Minimal AES-256 (encrypt direction only) used for:
 *  - PSARC table-of-contents: AES-256-CFB128 decryption
 *  - SNG payload: AES-256-CTR
 * WebCrypto has no CFB mode, and a synchronous implementation keeps the parser usable in
 * workers and tests without async plumbing. Data sizes involved are small (TOC/SNG).
 */
const SBOX = new Uint8Array(256);
const T0 = new Uint32Array(256);
const T1 = new Uint32Array(256);
const T2 = new Uint32Array(256);
const T3 = new Uint32Array(256);

(function init() {
  const exp = new Uint8Array(256);
  const log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 256; i++) {
    exp[i] = x;
    log[x] = i;
    x ^= (x << 1) ^ (x & 0x80 ? 0x1b : 0);
    x &= 0xff;
  }
  for (let i = 0; i < 256; i++) {
    let inv = i === 0 ? 0 : exp[255 - log[i]];
    let s = inv;
    for (let k = 0; k < 4; k++) {
      inv = ((inv << 1) | (inv >> 7)) & 0xff;
      s ^= inv;
    }
    SBOX[i] = s ^ 0x63;
  }
  const xtime = (b: number) => ((b << 1) ^ (b & 0x80 ? 0x1b : 0)) & 0xff;
  for (let i = 0; i < 256; i++) {
    const s = SBOX[i];
    const s2 = xtime(s);
    const s3 = s2 ^ s;
    const t = ((s2 << 24) | (s << 16) | (s << 8) | s3) >>> 0;
    T0[i] = t;
    T1[i] = ((t >>> 8) | (t << 24)) >>> 0;
    T2[i] = ((t >>> 16) | (t << 16)) >>> 0;
    T3[i] = ((t >>> 24) | (t << 8)) >>> 0;
  }
})();

export class Aes256 {
  private readonly rk: Uint32Array;

  constructor(key: Uint8Array) {
    if (key.length !== 32) throw new Error('AES-256 key must be 32 bytes');
    const rk = new Uint32Array(60);
    for (let i = 0; i < 8; i++) rk[i] = (key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3];
    let rcon = 1;
    for (let i = 8; i < 60; i++) {
      let t = rk[i - 1];
      if (i % 8 === 0) {
        t = (SBOX[(t >>> 16) & 0xff] << 24) | (SBOX[(t >>> 8) & 0xff] << 16) | (SBOX[t & 0xff] << 8) | SBOX[t >>> 24];
        t ^= rcon << 24;
        rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x1b : 0)) & 0xff;
      } else if (i % 8 === 4) {
        t = (SBOX[t >>> 24] << 24) | (SBOX[(t >>> 16) & 0xff] << 16) | (SBOX[(t >>> 8) & 0xff] << 8) | SBOX[t & 0xff];
      }
      rk[i] = (rk[i - 8] ^ t) >>> 0;
    }
    this.rk = rk;
  }

  /** Encrypts one 16-byte block from `src` at `si` into `dst` at `di`. */
  encryptBlock(src: Uint8Array, si: number, dst: Uint8Array, di: number): void {
    const rk = this.rk;
    let s0 = ((src[si] << 24) | (src[si + 1] << 16) | (src[si + 2] << 8) | src[si + 3]) ^ rk[0];
    let s1 = ((src[si + 4] << 24) | (src[si + 5] << 16) | (src[si + 6] << 8) | src[si + 7]) ^ rk[1];
    let s2 = ((src[si + 8] << 24) | (src[si + 9] << 16) | (src[si + 10] << 8) | src[si + 11]) ^ rk[2];
    let s3 = ((src[si + 12] << 24) | (src[si + 13] << 16) | (src[si + 14] << 8) | src[si + 15]) ^ rk[3];
    let k = 4;
    for (let r = 1; r < 14; r++) {
      const t0 = T0[s0 >>> 24] ^ T1[(s1 >>> 16) & 0xff] ^ T2[(s2 >>> 8) & 0xff] ^ T3[s3 & 0xff] ^ rk[k];
      const t1 = T0[s1 >>> 24] ^ T1[(s2 >>> 16) & 0xff] ^ T2[(s3 >>> 8) & 0xff] ^ T3[s0 & 0xff] ^ rk[k + 1];
      const t2 = T0[s2 >>> 24] ^ T1[(s3 >>> 16) & 0xff] ^ T2[(s0 >>> 8) & 0xff] ^ T3[s1 & 0xff] ^ rk[k + 2];
      const t3 = T0[s3 >>> 24] ^ T1[(s0 >>> 16) & 0xff] ^ T2[(s1 >>> 8) & 0xff] ^ T3[s2 & 0xff] ^ rk[k + 3];
      s0 = t0; s1 = t1; s2 = t2; s3 = t3;
      k += 4;
    }
    const out = [s0, s1, s2, s3];
    for (let c = 0; c < 4; c++) {
      const a = out[c], b = out[(c + 1) & 3], cc = out[(c + 2) & 3], d = out[(c + 3) & 3];
      const w = ((SBOX[a >>> 24] << 24) | (SBOX[(b >>> 16) & 0xff] << 16) | (SBOX[(cc >>> 8) & 0xff] << 8) | SBOX[d & 0xff]) ^ rk[k + c];
      dst[di + 4 * c] = w >>> 24;
      dst[di + 4 * c + 1] = (w >>> 16) & 0xff;
      dst[di + 4 * c + 2] = (w >>> 8) & 0xff;
      dst[di + 4 * c + 3] = w & 0xff;
    }
  }
}

/** AES-256-CFB (128-bit segments) decryption; partial final block allowed. */
export function aesCfbDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const aes = new Aes256(key);
  const out = new Uint8Array(data.length);
  const feedback = new Uint8Array(16);
  feedback.set(iv);
  const ks = new Uint8Array(16);
  for (let off = 0; off < data.length; off += 16) {
    aes.encryptBlock(feedback, 0, ks, 0);
    const n = Math.min(16, data.length - off);
    for (let i = 0; i < n; i++) out[off + i] = data[off + i] ^ ks[i];
    if (n === 16) feedback.set(data.subarray(off, off + 16));
  }
  return out;
}

/** AES-256-CTR with a 128-bit big-endian counter (encrypt == decrypt). */
export function aesCtr(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const aes = new Aes256(key);
  const out = new Uint8Array(data.length);
  const counter = new Uint8Array(16);
  counter.set(iv);
  const ks = new Uint8Array(16);
  for (let off = 0; off < data.length; off += 16) {
    aes.encryptBlock(counter, 0, ks, 0);
    const n = Math.min(16, data.length - off);
    for (let i = 0; i < n; i++) out[off + i] = data[off + i] ^ ks[i];
    for (let j = 15; j >= 0; j--) {
      counter[j] = (counter[j] + 1) & 0xff;
      if (counter[j] !== 0) break;
    }
  }
  return out;
}
