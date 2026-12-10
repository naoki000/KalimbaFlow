/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';

/**
 * Emits `sw.js` with a precache list of every built asset plus everything in /public,
 * so the app (including the vgmstream wasm) works fully offline after the first visit.
 */
function serviceWorkerPlugin(): Plugin {
  const publicDir = join(import.meta.dirname, 'public');
  const listPublic = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? listPublic(full) : [relative(publicDir, full).replace(/\\/g, '/')];
    });
  return {
    name: 'gcp-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = ['./', ...Object.keys(bundle).map((f) => `./${f}`), ...listPublic(publicDir).map((f) => `./${f}`)];
      const unique = [...new Set(files)].filter((f) => !f.endsWith('.map'));
      const hash = createHash('sha256').update(unique.join('\n'));
      for (const f of Object.values(bundle)) hash.update(f.type === 'chunk' ? f.code : f.source);
      for (const f of listPublic(publicDir)) hash.update(readFileSync(join(publicDir, f)));
      const template = readFileSync(join(import.meta.dirname, 'src', 'workers', 'sw-template.js'), 'utf8');
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: template
          .replace('__CACHE_VERSION__', hash.digest('hex').slice(0, 16))
          .replace('__PRECACHE__', JSON.stringify(unique)),
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [serviceWorkerPlugin()],
  worker: { format: 'es' },
  // Published as static files by the KalimbaFlow repository's existing GitHub Pages (branch) setup.
  build: { target: 'es2022', chunkSizeWarningLimit: 1200, outDir: '../guitar', emptyOutDir: true },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
