// STRINGER//SEA service worker — offline shell cache + notification handling

const CACHE_NAME = 'stringer-v7';
// Written by the page (index.html → savePushConfigForSW); not part of the shell cache
const PUSH_CONFIG_CACHE = 'stringer-push-config';
const CACHEABLE_HOSTS = new Set(['unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com']);
const APP_SHELL = [
  './',
  './index.html',
  './sources.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME && k !== PUSH_CONFIG_CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Live 911 data must always be fresh — never serve from cache
  if (url.hostname === 'data.seattle.gov') return;
  if (url.hostname === 'api.weather.gov') return;

  // Your own scanner box (scanner/ in this repo): feed and audio are live
  // and keyed, so never cache them.
  if (url.pathname.includes('/scanner/')) return;

  // Map tiles: network-only. Caching them grows without bound and stale
  // tiles are worse than no tiles.
  if (url.hostname.endsWith('cartocdn.com') || url.hostname === 'tile.openstreetmap.org') return;

  // Only the app's own files and the CDNs it loads code and fonts from are
  // cached. Everything else (your push server, your scanner, live feeds, map
  // tiles) always goes to the network, so a cached answer can never hide a
  // changed push key or a server that is down.
  if (url.origin !== self.location.origin && !CACHEABLE_HOSTS.has(url.hostname)) return;

  // App navigation and the shared source rules: network first, fall back
  // to the cached copy when offline (so rule fixes reach phones right away)
  if (req.mode === 'navigate' || url.pathname.endsWith('/sources.js')) {
    event.respondWith(
      fetch(req)
        .then(res => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then(hit => hit || (req.mode === 'navigate' ? caches.match('./index.html') : hit)))
    );
    return;
  }

  // App icons, Leaflet and fonts: cache first, then network
  event.respondWith(
    caches.match(req).then(hit => {
      if (hit) return hit;
      return fetch(req).then(res => {
        // Cache successful responses; opaque (no-cors CDN) responses are fine too
        if (res && (res.ok || res.type === 'opaque')) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, copy));
        }
        return res;
      });
    })
  );
});

// ── WEB PUSH ──
// The STRINGER push server (server/) sends { title, body, tag, url } for new
// incidents while the app is closed. The page subscribes in index.html
// (syncPush). Tags match the in-app alerts, so if the app is open too the
// phone shows one notification, not two.
self.addEventListener('push', event => {
  let data = { title: 'STRINGER Alert', body: 'New incident', tag: 'stringer-push' };
  try {
    if (event.data) data = Object.assign(data, event.data.json());
  } catch (e) {
    if (event.data) data.body = event.data.text();
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      data: { url: data.url || './' }
    })
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || './';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
      for (const client of clients) {
        if ('focus' in client) {
          // App already open: tell it which call to show (links look like ./#call=<id>)
          client.postMessage({ type: 'open-call', url: target });
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});

// The browser can rotate a push subscription (expiry, key change). Re-subscribe
// and tell the push server, using the config the page last saved.
self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(PUSH_CONFIG_CACHE);
    const res = await cache.match('./push-config.json');
    if (!res) return;
    const cfg = await res.json();
    if (!cfg.server || !cfg.publicKey) return;
    const pad = '='.repeat((4 - cfg.publicKey.length % 4) % 4);
    const raw = atob((cfg.publicKey + pad).replace(/-/g, '+').replace(/_/g, '/'));
    const key = Uint8Array.from(raw, c => c.charCodeAt(0));
    const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const post = (path, body) => fetch(cfg.server + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    if (event.oldSubscription) await post('/unsubscribe', { endpoint: event.oldSubscription.endpoint }).catch(() => {});
    await post('/subscribe', { subscription: sub.toJSON(), prefs: cfg.prefs, timeZone: cfg.timeZone });
  })().catch(() => {}));
});
