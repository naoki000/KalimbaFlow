// Downloads the official prebuilt vgmstream WebAssembly CLI (ISC license) from a pinned
// GitHub release and verifies its SHA-256 before placing it in public/wasm/.
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';

const RELEASE = 'r2168';
const URL_ZIP = `https://github.com/vgmstream/vgmstream/releases/download/${RELEASE}/vgmstream-wasm.zip`;
const EXPECTED = {
  'vgmstream-cli.js': 'df8602805deb323d0d36e884a3c3994cd0f1626cfb6cdec3fbf0f131bcecd961',
  'vgmstream-cli.wasm': 'c74403fb741adf4a14f0cdf6f321100f9245d4455d78ebd80302ff904ae3d67b',
};

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'wasm');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

const ok = Object.entries(EXPECTED).every(([name, hash]) => {
  const p = join(outDir, name);
  return existsSync(p) && sha(readFileSync(p)) === hash;
});
if (ok) {
  console.log(`vgmstream ${RELEASE} already present.`);
  process.exit(0);
}

console.log(`Downloading ${URL_ZIP}`);
const res = await fetch(URL_ZIP);
if (!res.ok) throw new Error(`Download failed: ${res.status}`);
const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
mkdirSync(outDir, { recursive: true });
for (const [name, hash] of Object.entries(EXPECTED)) {
  const data = files[name];
  if (!data) throw new Error(`${name} missing from archive`);
  const actual = sha(data);
  if (actual !== hash) throw new Error(`SHA-256 mismatch for ${name}: ${actual}`);
  writeFileSync(join(outDir, name), data);
  console.log(`  ${name} OK (${data.length} bytes)`);
}
