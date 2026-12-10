// Generates the original app icons (PNG) procedurally - no third-party artwork.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
mkdirSync(outDir, { recursive: true });

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

const STRING_COLORS = [
  [233, 69, 96], [245, 200, 66], [64, 160, 255], [255, 140, 50], [80, 210, 120], [190, 110, 255],
];

function render(size, maskable) {
  const px = Buffer.alloc(size * size * 4);
  const pad = maskable ? 0 : size * 0.06;
  const radius = maskable ? 0 : size * 0.2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      // rounded-rect mask
      const cx = Math.min(Math.max(x, pad + radius), size - pad - radius);
      const cy = Math.min(Math.max(y, pad + radius), size - pad - radius);
      const inside = x >= pad && y >= pad && x < size - pad && y < size - pad && Math.hypot(x - cx, y - cy) <= radius + 0.5;
      if (!inside) continue;
      const t = y / size;
      let r = 18 + 20 * t, g = 20 + 10 * t, b = 38 + 30 * t;
      // perspective "highway": strings converge toward the top centre
      const u = (x - size / 2) / size;
      const depth = 0.25 + 0.75 * t;
      for (let s = 0; s < 6; s++) {
        const sx = ((s - 2.5) / 6) * depth * 0.95;
        const d = Math.abs(u - sx) * size;
        const w = size * 0.012 * depth + 0.6;
        if (d < w && t > 0.12 && t < 0.9) {
          const a = 1 - d / w;
          [r, g, b] = [r + (STRING_COLORS[s][0] - r) * a, g + (STRING_COLORS[s][1] - g) * a, b + (STRING_COLORS[s][2] - b) * a];
        }
      }
      // note gem near the bottom
      const gx = size * 0.62, gy = size * 0.7, gr = size * 0.11;
      const dg = Math.hypot(x - gx, y - gy);
      if (dg < gr) {
        const a = Math.min(1, (gr - dg) / 2);
        [r, g, b] = [r + (255 - r) * a, g + (220 - g) * a, b + (90 - b) * a];
      }
      px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
    }
  }
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

writeFileSync(join(outDir, 'icon-192.png'), render(192, false));
writeFileSync(join(outDir, 'icon-512.png'), render(512, false));
writeFileSync(join(outDir, 'icon-maskable-512.png'), render(512, true));
writeFileSync(join(outDir, 'apple-touch-icon.png'), render(180, true));
console.log('icons written');
