/* Service worker OlogicOS : met en cache UNIQUEMENT l'app shell statique (HTML, assets hachés, icônes).
 * Règle stricte : jamais /api, /mcp, /socket.io ni les endpoints SSO, ni aucune requête non-GET → données toujours temps réel, jamais périmées.
 * `__VERSION__` et `__PRECACHE__` sont remplacés au build (plugin Vite `ologicosPwa`). */
const VERSION = '__VERSION__';
const PRECACHE = '__PRECACHE__';
const CACHE = `ologicos-shell-${VERSION}`;
const NEVER_CACHE = /^\/(api|mcp|socket\.io|oauth|_ologicos|\.well-known)(\/|$|\?)/;

/** Stratégie pour une requête : 'bypass' (le navigateur gère seul), 'navigate', 'immutable' ou 'revalidate'. */
function strategyFor(url, method, mode, origin) {
  if (method !== 'GET') return 'bypass';
  if (url.origin !== origin) return 'bypass';
  if (NEVER_CACHE.test(url.pathname + url.search)) return 'bypass';
  if (mode === 'navigate') return 'navigate';
  if (url.pathname.startsWith('/assets/')) return 'immutable';
  return 'revalidate';
}

self.addEventListener('install', (event) => {
  const urls = Array.isArray(PRECACHE) ? PRECACHE : [];
  event.waitUntil(caches.open(CACHE).then((c) => Promise.all(urls.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('ologicos-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// La nouvelle version n'est activée qu'à la demande de la page (ne jamais couper une mise à jour système en cours).
self.addEventListener('message', (event) => { if (event.data === 'SKIP_WAITING') self.skipWaiting(); });

// Notifications push : tout vient de la charge utile (le worker n'appelle jamais l'API).
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { /* charge illisible : notification générique */ }
  event.waitUntil(self.registration.showNotification(data.title || 'OlogicOS', { body: data.body || '', tag: data.tag, icon: '/icons/icon-192.png' }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const client = list[0];
    if (!client) return self.clients.openWindow('/?open=events');
    client.postMessage({ type: 'ologicos:open-events' });
    return client.focus();
  }));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const s = strategyFor(new URL(req.url), req.method, req.mode, self.location.origin);
  if (s === 'bypass') return; // pas de respondWith : requête réseau normale, rien n'est mis en cache
  if (s === 'navigate') {
    event.respondWith(fetch(req).catch(async () => (await caches.match('/index.html')) ?? Response.error()));
  } else if (s === 'immutable') {
    event.respondWith(caches.match(req).then((hit) => hit ?? fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); void caches.open(CACHE).then((c) => c.put(req, copy)); } return res; })));
  } else {
    event.respondWith(caches.open(CACHE).then(async (c) => {
      const hit = await c.match(req);
      const net = fetch(req).then((res) => { if (res.ok) void c.put(req, res.clone()); return res; });
      return hit ?? net;
    }));
  }
});

if (typeof module !== 'undefined') module.exports = { strategyFor };
