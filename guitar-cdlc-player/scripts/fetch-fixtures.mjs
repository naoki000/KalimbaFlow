// Downloads real-format Rocksmith 2014 test files from the MIT-licensed Rocksmith2014.NET
// project (a public-domain Bach piece built with DLC Builder). They are used for local
// parser/decoder verification only and are not committed or redistributed by this repo.
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMMIT = 'main';
const BASE = `https://raw.githubusercontent.com/iminashi/Rocksmith2014.NET/${COMMIT}/tests`;
const FILES = {
  'test_p.psarc': 'Rocksmith2014.IntegrationTests/psarc/test_p.psarc',
  'test_m.psarc': 'Rocksmith2014.IntegrationTests/psarc/test_m.psarc',
  'small_p.psarc': 'Rocksmith2014.PSARC.Tests/test_p.psarc',
  'partially_compressed_p.psarc': 'Rocksmith2014.PSARC.Tests/partially_compressed_test_p.psarc',
  'packed_pc.sng': 'Rocksmith2014.SNG.Tests/packed_pc.sng',
  'packed_mac.sng': 'Rocksmith2014.SNG.Tests/packed_mac.sng',
  'unpacked.sng': 'Rocksmith2014.SNG.Tests/unpacked.sng',
  'instrumental.sng': 'Rocksmith2014.Conversion.Tests/instrumental.sng',
};

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures');
mkdirSync(outDir, { recursive: true });
for (const [name, path] of Object.entries(FILES)) {
  const target = join(outDir, name);
  if (existsSync(target)) continue;
  const res = await fetch(`${BASE}/${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  writeFileSync(target, new Uint8Array(await res.arrayBuffer()));
  console.log(`fetched ${name}`);
}
console.log('fixtures ready');
