/* Service worker template - cache version and precache list are injected at build time (vite.config.ts). */
const VERSION = '1518646a54ebd8e0';
const CACHE = `gcp-${VERSION}`;
const PRECACHE = ["./","./assets/index-BUqA-084.js","./assets/index-Dcr6DESk.css","./assets/pitch-worklet-Bv9kJ4oC.js","./assets/pitchShift.worker-CKOpOzKU.js","./icons/apple-touch-icon.png","./icons/icon-192.png","./icons/icon-512.png","./icons/icon-maskable-512.png","./manifest.webmanifest","./wasm/vgmstream-cli.js","./wasm/vgmstream-cli.wasm","./wasm/vgmstream-worker.js"];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      // Only our own caches (other apps on the same github.io origin are left alone).
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('gcp-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  if (req.mode === 'navigate') {
    // Network-first for the page itself so a new version is picked up on the next launch
    // (cache-first kept showing an outdated build); cache only when offline / slow.
    event.respondWith(
      Promise.race([
        fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('./', copy));
          }
          return res;
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
      ]).catch(() => caches.match('./').then((hit) => hit || Response.error())),
    );
    return;
  }
  // Hashed assets / wasm: cache-first (their URLs change with every build).
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => (req.mode === 'navigate' ? caches.match('./') : Response.error()));
    }),
  );
});
