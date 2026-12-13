// Offline support. Each release has its own cache, filled in one go when it installs,
// so a page never mixes files of two versions.
const V = '1.4';
const CACHE = `schlaf-${V}`;
const ASSETS = [
  './', './index.html', `./styles.css?v=${V}`, `./js/app.js?v=${V}`, `./js/model.js?v=${V}`, `./js/sync.js?v=${V}`,
  './manifest.webmanifest',
  './icons/apple-touch-icon.png', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-32.png',
];

self.addEventListener('install', (event) => {
  // cache 'reload': skip the browser's own cache (GitHub Pages lets it keep files for 10 minutes)
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  const page = req.mode === 'navigate';
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      // The page may carry a query; versioned files (?v=) must match exactly
      const cached = await cache.match(req, { ignoreSearch: page });
      const network = fetch(url.href, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});
