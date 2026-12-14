const CACHE_NAME = 'ironpulse-pwa-v27';

const APP_SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/data.js',
  '/pictorials.js',
  '/charts.js',
  '/crypto-vault.js',
  '/mobile-db.js',
  '/assistant.js',
  '/app.js',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/assets/icons/logo.svg',
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-512.png',
  '/assets/icons/apple-touch-icon.png',
  '/assets/machines/abs-station.svg',
  '/assets/machines/bench-press.jpg',
  '/assets/machines/cable-tower.jpg',
  '/assets/machines/calf-raise.jpg',
  '/assets/machines/dumbbells.jpg',
  '/assets/machines/leg-machine.jpg',
  '/assets/machines/leg-press.jpg',
  '/assets/machines/rower-kettlebell.jpg',
  '/assets/machines/squat-rack.jpg',
  '/assets/machines/treadmill-stair.jpg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache live sync APIs or range-streamed MP4 video
  if (url.pathname.startsWith('/api/') || url.pathname.endsWith('.mp4')) {
    return;
  }

  // Network-first for HTML/JS/CSS so updates appear immediately, fallback to cache offline
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match('/index.html')))
  );
});
