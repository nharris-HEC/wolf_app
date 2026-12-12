// Offline support: network-first so updates show up right away,
// falling back to the cached copy when there's no signal on the course.
const CACHE = 'wolf-v19';
const ASSETS = ['./', './index.html', './styles.css', './app.js', './manifest.webmanifest', './img/wolf.png', './img/icon-192.png', './img/favicon-64.png',
  './fonts/barlow-condensed-600.woff2', './fonts/barlow-condensed-700.woff2', './fonts/barlow-condensed-800.woff2', './fonts/inter-var.woff2'];

self.addEventListener('install', (e) => {
  // 'reload' skips the browser's own cache so a new version installs fresh files.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    // 'no-cache' asks the server whether the file changed (a quick check) instead of
    // trusting GitHub Pages' 10-minute browser cache, so updates show on the next open.
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
  );
});
