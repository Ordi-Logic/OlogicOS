import { createHash } from 'node:crypto';
import { createCache } from './cache.js';
import { createEntityFilter, isEntityId } from './filter.js';
import { createUpdateTracker } from './updates.js';

// Commandes WebSocket en lecture/écriture autorisées hors call_service (liste blanche).
const COMMANDS = new Set(['backup/info', 'backup/generate', 'validate_config']);

const err = (code, message = code) => Object.assign(new Error(message), { code });

/** http(s)://hôte[:port][/préfixe] → ws(s)://hôte[:port][/préfixe]/api/websocket (chemin fixe, aucun identifiant). */
export function wsUrlOf(baseUrl) {
  let u;
  try { u = new URL(String(baseUrl)); } catch { throw err('INVALID_CONFIG', 'baseUrl invalide'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw err('INVALID_CONFIG', 'baseUrl invalide');
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/api/websocket`;
  u.search = ''; u.hash = '';
  return u.href;
}

/** Empreinte de ce qui impose de rouvrir la session (jamais exposée, jamais journalisée). */
export function fingerprintOf(cfg) {
  return createHash('sha256').update(JSON.stringify([cfg.baseUrl, cfg.accessToken, !!cfg.ignoreSslErrors, cfg.allowedDomains ?? '', cfg.entityFilterPattern ?? '', cfg.maxEntities ?? 0])).digest('hex');
}

const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

/**
 * Session WebSocket persistante vers UNE instance Home Assistant (zéro polling).
 * Cycle : connect → auth_required → auth → auth_ok → subscribe state_changed → get_states + registres → live.
 * Perte : backoff exponentiel avec gigue ; auth_invalid : arrêt définitif (pas de boucle).
 *
 * deps : { connector (ctx.connectors.websocket), emit(type, payload, opts), logger, config, timings? }
 * Le jeton n'est jamais journalisé, émis ni exposé : seuls des codes génériques circulent.
 */
export function createSession({ instanceId, config, connector, emit = () => {}, logger, timings = {} }) {
  const T = {
    backoffBaseMs: 1000, backoffMaxMs: 60_000, stableMs: 30_000, authTimeoutMs: 10_000, requestTimeoutMs: 15_000,
    pingMs: 30_000, pongTimeoutMs: 10_000, connectTimeoutMs: 10_000, numericMinIntervalMs: 30_000, ...timings,
  };
  const filter = createEntityFilter(config);
  const cache = createCache({ filter, maxEntities: config.maxEntities ?? 2000 });
  const fingerprint = fingerprintOf(config);
  const tracker = createUpdateTracker({ emit, instanceId });
  const lastEmit = new Map(); // entityId → { value, at }

  let state = 'idle'; // idle | connecting | authenticating | syncing | live | reconnecting | auth_failed | closed
  let lastError = null;
  let haVersion = null;
  let since = Date.now();
  let ws = null;
  let nextId = 1;
  let subId = null;
  let buffer = null; // deltas reçus pendant la synchronisation
  let pending = new Map();
  let attempt = 0;
  let lostEmitted = false;
  let stopped = false;
  let retryTimer = null;
  let stableTimer = null;
  let pingTimer = null;
  let pongTimer = null;
  let wake = null;

  const setState = (s) => { if (state !== s) { state = s; since = Date.now(); } };
  const timer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; };

  function rejectAllPending(code) {
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(err(code)); }
    pending = new Map();
  }

  function request(payload, timeoutMs = T.requestTimeoutMs) {
    if (!ws || ws.state !== 'open') return Promise.reject(err('NOT_CONNECTED'));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const t = timer(() => { pending.delete(id); reject(err('TIMEOUT')); }, timeoutMs);
      pending.set(id, { resolve, reject, timer: t });
      try { ws.send({ id, ...payload }); } catch (e) { clearTimeout(t); pending.delete(id); reject(err(e.code ?? 'NOT_CONNECTED')); }
    });
  }

  function markLost(code) {
    lastError = code;
    if (lostEmitted) return;
    lostEmitted = true;
    emit('home-assistant.connection_lost', { code, entity: { type: 'service', name: 'Home Assistant' }, rawOutput: `code: ${code}` }, { instanceId, severity: 'warning' });
  }

  /** Décide si le delta d'une entité suivie doit être diffusé (anti-flood des capteurs numériques). */
  function shouldEmit(r) {
    if (r.removed) return true;
    const { entity: e, previous: p } = r;
    const now = Date.now();
    const last = lastEmit.get(e.entityId);
    const v = num(e.state);
    if (v !== null && e.domain === 'sensor') {
      if (last && last.value === v) return false;
      const rel = last && last.value !== null ? Math.abs(v - last.value) / Math.max(Math.abs(last.value), 1e-9) : Infinity;
      if (!last || rel >= 0.01 || now - last.at >= T.numericMinIntervalMs) { lastEmit.set(e.entityId, { value: v, at: now }); return true; }
      return false;
    }
    if (!p) return true;
    return p.state !== e.state || JSON.stringify(p.attributes) !== JSON.stringify(e.attributes);
  }

  function onStateChanged(data) {
    const r = cache.apply(data ?? {});
    if (!r) return;
    tracker.observe(r);
    const id = r.entity?.entityId ?? r.previous?.entityId;
    if (!cache.isPinned(id)) return;
    if (!shouldEmit(r)) return;
    const e = r.entity;
    emit('home-assistant.entity_changed', {
      entityId: id, domain: e?.domain ?? r.previous.domain, removed: !!r.removed,
      state: e?.state ?? null, previous: r.previous?.state ?? null,
      name: e?.attributes.friendly_name ?? r.previous?.attributes.friendly_name ?? id,
      unit: e?.attributes.unit_of_measurement ?? null, deviceClass: e?.attributes.device_class ?? null,
      area: e?.area ?? null, lastChanged: e?.lastChanged ?? null, attributes: e?.attributes ?? {},
    }, { instanceId });
  }

  function handleMessage(msg, auth) {
    switch (msg?.type) {
      case 'auth_required': auth.onRequired(); break;
      case 'auth_ok': haVersion = typeof msg.ha_version === 'string' ? msg.ha_version.slice(0, 40) : null; auth.onOk(); break;
      case 'auth_invalid': auth.onInvalid(); break;
      case 'result': {
        const p = pending.get(msg.id);
        if (!p) break;
        pending.delete(msg.id); clearTimeout(p.timer);
        if (msg.success) p.resolve(msg.result); else p.reject(err(msg.error?.code === 'unauthorized' ? 'FORBIDDEN' : 'SERVICE_FAILED'));
        break;
      }
      case 'pong': clearTimeout(pongTimer); pongTimer = null; break;
      case 'event':
        if (msg.id === subId && msg.event?.event_type === 'state_changed') {
          if (buffer) buffer.push(msg.event.data); else onStateChanged(msg.event.data);
        }
        break;
      default: break;
    }
  }

  async function optional(type) { try { return (await request({ type })) ?? []; } catch (e) { if (e.code === 'NOT_CONNECTED') throw e; return []; } }

  async function connectOnce() {
    setState('connecting');
    ws = await connector.connect({ url: wsUrlOf(config.baseUrl), insecure: !!config.ignoreSslErrors, connectTimeoutMs: T.connectTimeoutMs, pingIntervalMs: T.pingMs });
    const closed = new Promise((res) => ws.onClose(res));
    let settle;
    const authDone = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    const auth = {
      onRequired: () => { setState('authenticating'); try { ws.send({ type: 'auth', access_token: config.accessToken }); } catch { settle.reject(err('CONNECT')); } },
      onOk: () => settle.resolve(),
      onInvalid: () => settle.reject(err('AUTH')),
    };
    ws.onMessage((m) => handleMessage(m, auth));
    const current = ws;
    try {
      const t = timer(() => settle.reject(err('TIMEOUT')), T.authTimeoutMs);
      try { await Promise.race([authDone, closed.then(() => { throw err('CONNECT'); })]); } finally { clearTimeout(t); }

      setState('syncing');
      buffer = [];
      lastEmit.clear();
      subId = nextId; // l'abonnement est émis AVANT get_states : aucun delta perdu
      await request({ type: 'subscribe_events', event_type: 'state_changed' });
      const states = await request({ type: 'get_states' });
      const [areas, ents, devices] = await Promise.all([optional('config/area_registry/list'), optional('config/entity_registry/list'), optional('config/device_registry/list')]);
      cache.setRegistries({ areas, entities: ents, devices });
      cache.load(Array.isArray(states) ? states : []);
      tracker.scan(cache);
      const queued = buffer; buffer = null;
      for (const d of queued) onStateChanged(d);

      setState('live');
      lastError = null;
      if (lostEmitted) {
        lostEmitted = false;
        // persist: true — apparié à connection_lost (warning, stocké) : le journal montre la fin de la panne.
        emit('home-assistant.connection_restored', { entities: cache.size }, { instanceId, persist: true });
      }
      stableTimer = timer(() => { attempt = 0; }, T.stableMs);
      pingTimer = setInterval(() => {
        if (pongTimer) return;
        try { ws.send({ id: nextId++, type: 'ping' }); } catch { return; }
        pongTimer = timer(() => { pongTimer = null; try { current.close(); } catch { /* déjà fermé */ } }, T.pongTimeoutMs);
      }, T.pingMs);
      pingTimer.unref?.();
      await closed;
    } finally {
      clearTimeout(stableTimer); clearInterval(pingTimer); clearTimeout(pongTimer); pongTimer = null;
      buffer = null; subId = null;
      rejectAllPending('NOT_CONNECTED');
      try { current.close(); } catch { /* déjà fermé */ }
      if (ws === current) ws = null;
    }
  }

  async function loop() {
    while (!stopped) {
      try {
        await connectOnce();
        if (!stopped) markLost('CLOSED');
      } catch (e) {
        if (stopped) break;
        const code = typeof e?.code === 'string' ? e.code : 'CONNECT';
        logger?.warn?.({ code, instanceId }, 'home-assistant: session interrompue');
        markLost(code);
        if (code === 'AUTH' || code === 'INVALID_CONFIG') { setState('auth_failed'); return; }
      }
      if (stopped) break;
      setState('reconnecting');
      const exp = Math.min(T.backoffMaxMs, T.backoffBaseMs * 2 ** Math.min(attempt, 16));
      attempt++;
      const delay = Math.round(exp * (0.5 + Math.random() / 2));
      await new Promise((res) => { wake = res; retryTimer = timer(res, delay); });
      wake = null;
    }
  }

  return {
    instanceId, cache, fingerprint,
    start() { if (state === 'idle') loop().catch((e) => logger?.error?.({ code: e?.code }, 'home-assistant: boucle de session')); },
    close() {
      stopped = true; setState('closed');
      clearTimeout(retryTimer); wake?.();
      rejectAllPending('CLOSED');
      try { ws?.close(); } catch { /* idem */ }
    },
    setPinned(ids) { cache.setPinned(ids); },
    get live() { return state === 'live'; },
    status: () => ({ state, since, haVersion, entities: cache.size, truncated: cache.truncated, error: lastError }),

    /** call_service via le WebSocket ; entityId et service_data sont déjà validés par actions.js. */
    async callService({ domain, service, entityId, data = {} }, { timeoutMs } = {}) {
      if (state !== 'live') throw err('NOT_CONNECTED');
      if (entityId !== undefined && !isEntityId(entityId)) throw err('INVALID_ENTITY');
      const payload = { type: 'call_service', domain, service, service_data: data };
      if (entityId) payload.target = { entity_id: entityId };
      await request(payload, timeoutMs);
      return { ok: true };
    },

    /** Commande WebSocket de la liste blanche (sauvegardes, validation de configuration). */
    async command(type, data = {}) {
      if (state !== 'live') throw err('NOT_CONNECTED');
      if (!COMMANDS.has(type)) throw err('invalid_input');
      return request({ type, ...data });
    },
  };
}
