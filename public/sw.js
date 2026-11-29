'use strict';
/* Kleine service worker: alleen de app-schil cachen, nooit familiegegevens. */
const CACHE = 'werdens-stamboom-v1';
const SCHIL = ['/inloggen.html', '/favicon.svg', '/manifest.webmanifest', '/assets/werdens-media-logo.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SCHIL)).then(() => self.skipWaiting()).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((sleutels) => Promise.all(sleutels.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()).catch(() => {}));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Nooit API- of mediagegevens uit de cache serveren: dat is privé en verandert vaak.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/')) return;
  if (!SCHIL.includes(url.pathname) && url.pathname !== '/') return;
  e.respondWith(
    fetch(e.request).then((antwoord) => {
      const kopie = antwoord.clone();
      caches.open(CACHE).then((c) => c.put(e.request, kopie)).catch(() => {});
      return antwoord;
    }).catch(() => caches.match(e.request))
  );
});