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

// Notifications push : tout vient de la charge utile. Seul appel à l'API : un bouton d'action (approuver / refuser), avec le
// jeton à usage unique reçu dans la notification — sans session ni cookie.
const OPEN_URL = /^\/\?open=([a-z0-9-]+)&ref=([A-Za-z0-9_-]{1,64})$/;
const DECIDE_URL = /^\/api\/modules\/[a-z0-9-]+\/actions\/[A-Za-z0-9_-]{1,64}$/;

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { /* charge illisible : notification générique */ }
  const options = { body: data.body || '', tag: data.tag, icon: '/icons/icon-192.png' };
  if (data.url) Object.assign(options, { data: { url: data.url, decide: data.decide }, actions: data.actions ?? [], requireInteraction: true });
  event.waitUntil(self.registration.showNotification(data.title || 'OlogicOS', options));
});

async function decide({ title, tag, data }, action) {
  const { url, token, results = {} } = data.decide;
  let text = results.failed;
  try {
    const res = await fetch(url, { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, action }) });
    if (res.ok) text = results[action];
    else if (res.status === 404) text = results.gone;
  } catch { /* serveur injoignable */ }
  // Échec : toucher le compte rendu ouvre toujours la demande.
  await self.registration.showNotification(title, { body: text || '', tag, icon: '/icons/icon-192.png', data: { url: data.url } });
}

self.addEventListener('notificationclick', (event) => {
  const { notification, action } = event;
  notification.close();
  const data = notification.data ?? {};
  if (action && data.decide && DECIDE_URL.test(data.decide.url)) {
    event.waitUntil(decide(notification, action));
    return;
  }
  const target = OPEN_URL.exec(data.url ?? '');
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const client = list[0];
    if (!client) return self.clients.openWindow(target ? data.url : '/?open=events');
    client.postMessage(target ? { type: 'ologicos:open-ref', moduleId: target[1], ref: target[2] } : { type: 'ologicos:open-events' });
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
