/*
 * Service worker: keeps the app and its engines on this computer, so the tool opens instantly
 * and still works without internet after the first visit. It never touches user files.
 *
 *   Page (index.html)      network first, saved copy when offline, so updates are seen at once
 *   /assets/ /pdfjs/ /ocr/ saved permanently (their names change whenever their content changes)
 *   /gs/ (compression)     saved copy used at once, refreshed in the background
 *
 * The registration URL carries the build id (sw.js?v=...), so every deployment installs a
 * fresh worker and old app caches are removed.
 */
const BUILD = new URL(self.location.href).searchParams.get('v') || 'dev';
const APP_CACHE = 'pdf-grouper-app-' + BUILD;
const ENGINE_CACHE = 'pdf-grouper-engines';

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches
      .open(APP_CACHE)
      .then((c) => c.add(new Request('./', { cache: 'reload' })))
      .catch(() => {}),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith('pdf-grouper-app-') && k !== APP_CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(request) {
  const cache = await caches.open(APP_CACHE);
  try {
    const res = await fetch(request);
    if (res.ok) cache.put('./', res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match('./');
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) cache.put(request, res.clone());
  return res;
}

async function staleWhileRevalidate(request, event) {
  const cache = await caches.open(ENGINE_CACHE);
  const hit = await cache.match(request);
  const refresh = fetch(request)
    .then((res) => {
      if (res.ok) cache.put(request, res.clone());
      return res;
    })
    .catch(() => null);
  if (hit) {
    event.waitUntil(refresh);
    return hit;
  }
  const res = await refresh;
  return res || Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope).pathname;
  const path = url.pathname.startsWith(scope) ? url.pathname.slice(scope.length - 1) : url.pathname;

  if (request.mode === 'navigate') event.respondWith(networkFirst(request));
  else if (path.startsWith('/assets/')) event.respondWith(cacheFirst(request, APP_CACHE));
  else if (path.startsWith('/pdfjs/')) event.respondWith(cacheFirst(request, ENGINE_CACHE));
  else if (path.startsWith('/ocr/')) event.respondWith(cacheFirst(request, ENGINE_CACHE));
  else if (path.startsWith('/gs/')) event.respondWith(staleWhileRevalidate(request, event));
});
