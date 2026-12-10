import { unzlibSync } from 'fflate';
import { BinaryReader } from './binary';
import { aesCfbDecrypt } from './aes';
import { PSARC_TOC_KEY } from './keys';

/** Random-access byte source, so large .psarc Blobs never need to be fully loaded in memory. */
export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export function blobSource(blob: Blob): ByteSource {
  return {
    size: blob.size,
    async read(offset, length) {
      return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
    },
  };
}

export function bytesSource(bytes: Uint8Array): ByteSource {
  return {
    size: bytes.length,
    async read(offset, length) {
      if (offset + length > bytes.length) throw new RangeError('read past end of source');
      return bytes.subarray(offset, offset + length);
    },
  };
}

export interface PsarcEntry {
  readonly index: number;
  readonly name: string;
  readonly length: number;
  readonly offset: number;
  readonly zIndex: number;
}

export class PsarcError extends Error {}

const HEADER_SIZE = 32;

function looksLikeZlib(b: Uint8Array): boolean {
  return b.length > 2 && (b[0] & 0x0f) === 8 && ((b[0] << 8) | b[1]) % 31 === 0;
}

export class Psarc {
  private constructor(
    private readonly src: ByteSource,
    readonly entries: PsarcEntry[],
    private readonly blockSizes: Uint32Array,
    private readonly blockSize: number,
    readonly version: string,
  ) {}

  static async open(src: ByteSource): Promise<Psarc> {
    if (src.size < HEADER_SIZE) throw new PsarcError('File too small to be a PSARC archive');
    const h = new BinaryReader(await src.read(0, HEADER_SIZE), false);
    const magic = String.fromCharCode(...h.bytesN(4));
    if (magic !== 'PSAR') throw new PsarcError('Not a PSARC file (bad magic)');
    const major = h.u16();
    const minor = h.u16();
    const compression = String.fromCharCode(...h.bytesN(4));
    if (compression !== 'zlib') throw new PsarcError(`Unsupported PSARC compression "${compression}"`);
    const tocLength = h.u32();
    const entrySize = h.u32();
    const entryCount = h.u32();
    const blockSize = h.u32();
    const flags = h.u32();
    if (tocLength <= HEADER_SIZE || tocLength > src.size || entrySize < 30 || entryCount === 0 || entryCount > 100000) {
      throw new PsarcError('Corrupt PSARC header');
    }
    let toc = await src.read(HEADER_SIZE, tocLength - HEADER_SIZE);
    if (flags === 4) toc = aesCfbDecrypt(PSARC_TOC_KEY, new Uint8Array(16), toc);

    const r = new BinaryReader(toc, false);
    const raw: Omit<PsarcEntry, 'name'>[] = [];
    for (let i = 0; i < entryCount; i++) {
      const start = r.pos;
      r.skip(16); // MD5 of name
      const zIndex = r.u32();
      const length = r.u40();
      const offset = r.u40();
      r.pos = start + entrySize;
      if (offset > src.size) throw new PsarcError('Corrupt PSARC table of contents (entry offset out of range)');
      raw.push({ index: i, zIndex, length, offset });
    }
    const zType = Math.round(Math.log(blockSize) / Math.log(256));
    if (zType < 2 || zType > 4) throw new PsarcError(`Unsupported PSARC block size ${blockSize}`);
    const count = Math.floor(r.remaining / zType);
    const blockSizes = new Uint32Array(count);
    for (let i = 0; i < count; i++) blockSizes[i] = zType === 2 ? r.u16() : zType === 3 ? r.u24() : r.u32();

    const archive = new Psarc(src, [], blockSizes, blockSize, `${major}.${minor}`);
    const manifestBytes = await archive.readEntry({ ...raw[0], name: '' });
    const names = new TextDecoder().decode(manifestBytes).split(/\r?\n/);
    for (let i = 1; i < raw.length; i++) archive.entries.push({ ...raw[i], name: names[i - 1] ?? `entry_${i}` });
    return archive;
  }

  find(predicate: (name: string) => boolean): PsarcEntry[] {
    return this.entries.filter((e) => predicate(e.name));
  }

  get(name: string): PsarcEntry | undefined {
    return this.entries.find((e) => e.name === name);
  }

  async readEntry(entry: PsarcEntry): Promise<Uint8Array> {
    const out = new Uint8Array(entry.length);
    if (entry.length === 0) return out;
    const blockCount = Math.ceil(entry.length / this.blockSize);
    let span = 0;
    for (let i = 0; i < blockCount; i++) {
      const z = this.blockSizes[entry.zIndex + i];
      if (z === undefined) throw new PsarcError(`Corrupt block table for ${entry.name}`);
      span += z === 0 ? this.blockSize : z;
    }
    const data = await this.src.read(entry.offset, Math.min(span, this.src.size - entry.offset));
    let read = 0;
    let written = 0;
    for (let i = 0; i < blockCount && written < entry.length; i++) {
      const z = this.blockSizes[entry.zIndex + i];
      const size = z === 0 ? this.blockSize : z;
      const block = data.subarray(read, read + size);
      read += size;
      const expected = Math.min(this.blockSize, entry.length - written);
      let plain: Uint8Array = block;
      if (z !== 0 && looksLikeZlib(block) && size !== expected) {
        try {
          plain = unzlibSync(block);
        } catch {
          plain = block; // stored block that merely starts like a zlib header
        }
      } else if (z !== 0 && looksLikeZlib(block)) {
        // Same size as the plain data: could still be compressed (rare); try and validate length.
        try {
          const inflated = unzlibSync(block);
          if (inflated.length === expected) plain = inflated;
        } catch {
          /* stored */
        }
      }
      const n = Math.min(plain.length, entry.length - written);
      out.set(plain.subarray(0, n), written);
      written += n;
    }
    if (written !== entry.length) throw new PsarcError(`Entry ${entry.name} truncated (${written}/${entry.length})`);
    return out;
  }

  async read(name: string): Promise<Uint8Array> {
    const e = this.get(name);
    if (!e) throw new PsarcError(`Entry not found: ${name}`);
    return this.readEntry(e);
  }
}
