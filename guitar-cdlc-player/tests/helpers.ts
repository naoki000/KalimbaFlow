import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const FIXTURES = join(import.meta.dirname, 'fixtures');

export function fixture(name: string): Uint8Array | null {
  const p = join(FIXTURES, name);
  return existsSync(p) ? new Uint8Array(readFileSync(p)) : null;
}

export const hasFixtures = existsSync(join(FIXTURES, 'test_p.psarc'));
