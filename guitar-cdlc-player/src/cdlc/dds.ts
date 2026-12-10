import { BinaryReader } from './binary';

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

const fourCC = (s: string) => s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24);

function rgb565(c: number): [number, number, number] {
  const r = (c >> 11) & 31, g = (c >> 5) & 63, b = c & 31;
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
}

function decodeColorBlock(src: Uint8Array, o: number, out: Uint8ClampedArray, w: number, h: number, bx: number, by: number, dxt1: boolean): void {
  const c0 = src[o] | (src[o + 1] << 8);
  const c1 = src[o + 2] | (src[o + 3] << 8);
  const p0 = rgb565(c0), p1 = rgb565(c1);
  const pal: number[][] = [[...p0, 255], [...p1, 255]];
  if (c0 > c1 || !dxt1) {
    pal.push([0, 1, 2].map((i) => (2 * p0[i] + p1[i]) / 3).concat(255));
    pal.push([0, 1, 2].map((i) => (p0[i] + 2 * p1[i]) / 3).concat(255));
  } else {
    pal.push([0, 1, 2].map((i) => (p0[i] + p1[i]) / 2).concat(255));
    pal.push([0, 0, 0, 0]);
  }
  const bits = (src[o + 4] | (src[o + 5] << 8) | (src[o + 6] << 16) | (src[o + 7] << 24)) >>> 0;
  for (let i = 0; i < 16; i++) {
    const x = bx + (i & 3), y = by + (i >> 2);
    if (x >= w || y >= h) continue;
    const p = pal[(bits >>> (2 * i)) & 3];
    const d = (y * w + x) * 4;
    out[d] = p[0]; out[d + 1] = p[1]; out[d + 2] = p[2]; out[d + 3] = p[3];
  }
}

function decodeAlphaDxt5(src: Uint8Array, o: number, out: Uint8ClampedArray, w: number, h: number, bx: number, by: number): void {
  const a0 = src[o], a1 = src[o + 1];
  const pal = [a0, a1];
  if (a0 > a1) for (let i = 1; i < 7; i++) pal.push(((7 - i) * a0 + i * a1) / 7);
  else {
    for (let i = 1; i < 5; i++) pal.push(((5 - i) * a0 + i * a1) / 5);
    pal.push(0, 255);
  }
  let bits = 0n;
  for (let i = 0; i < 6; i++) bits |= BigInt(src[o + 2 + i]) << BigInt(8 * i);
  for (let i = 0; i < 16; i++) {
    const x = bx + (i & 3), y = by + (i >> 2);
    if (x >= w || y >= h) continue;
    out[(y * w + x) * 4 + 3] = pal[Number((bits >> BigInt(3 * i)) & 7n)];
  }
}

/** Decodes the top mip level of a DDS texture (DXT1/DXT3/DXT5 or uncompressed 32-bit). */
export function decodeDds(bytes: Uint8Array): RgbaImage {
  const r = new BinaryReader(bytes, true);
  if (r.u32() !== fourCC('DDS ')) throw new Error('Not a DDS file');
  r.skip(4); // header size
  r.skip(4); // flags
  const height = r.u32();
  const width = r.u32();
  if (!width || !height || width > 4096 || height > 4096) throw new Error('Unsupported DDS size');
  r.pos = 76; // pixel format
  r.skip(4);
  const pfFlags = r.u32();
  const cc = r.u32();
  const rgbBits = r.u32();
  const masks = [r.u32(), r.u32(), r.u32(), r.u32()];
  const dataStart = 128;
  const out = new Uint8ClampedArray(width * height * 4);
  if (pfFlags & 0x4) {
    const kind = cc === fourCC('DXT1') ? 1 : cc === fourCC('DXT3') ? 3 : cc === fourCC('DXT5') ? 5 : 0;
    if (!kind) throw new Error('Unsupported DDS compression');
    const blockBytes = kind === 1 ? 8 : 16;
    let o = dataStart;
    for (let by = 0; by < height; by += 4) {
      for (let bx = 0; bx < width; bx += 4) {
        if (o + blockBytes > bytes.length) throw new Error('Truncated DDS');
        if (kind === 1) decodeColorBlock(bytes, o, out, width, height, bx, by, true);
        else {
          decodeColorBlock(bytes, o + 8, out, width, height, bx, by, false);
          if (kind === 5) decodeAlphaDxt5(bytes, o, out, width, height, bx, by);
          else {
            for (let i = 0; i < 16; i++) {
              const x = bx + (i & 3), y = by + (i >> 2);
              if (x >= width || y >= height) continue;
              const nib = (bytes[o + (i >> 1)] >> ((i & 1) * 4)) & 15;
              out[(y * width + x) * 4 + 3] = nib * 17;
            }
          }
        }
        o += blockBytes;
      }
    }
    return { width, height, data: out };
  }
  if (pfFlags & 0x40 && rgbBits === 32) {
    const shift = (m: number) => (m ? 31 - Math.clz32(m & -m) : 0);
    for (let i = 0; i < width * height; i++) {
      const p = new DataView(bytes.buffer, bytes.byteOffset + dataStart + i * 4, 4).getUint32(0, true);
      for (let c = 0; c < 3; c++) out[i * 4 + c] = (p & masks[c]) >>> shift(masks[c]);
      out[i * 4 + 3] = masks[3] ? (p & masks[3]) >>> shift(masks[3]) : 255;
    }
    return { width, height, data: out };
  }
  throw new Error('Unsupported DDS pixel format');
}
