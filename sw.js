// Laws is played live, so nothing is kept offline except a page that says so.
const CACHE = 'laws-offline-1';
const OFFLINE = '/site/offline.html';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll([OFFLINE, '/site/icons/icon-192.png'])));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;          // game files and live updates go straight to the server
  e.respondWith(fetch(e.request).catch(() => caches.match(OFFLINE)));
});
