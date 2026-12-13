/**
 * Limiteur de concurrence : un sémaphore global + un verrou FIFO par clé d'hôte (par défaut 1 à la fois).
 * Ordre d'acquisition : slot d'hôte PUIS slot global (un slot global n'est jamais retenu en attendant un hôte).
 * `run(hostKey, fn)` : `fn` démarre quand les deux slots sont obtenus ; `onStart(waitedMs)` est appelé à ce moment-là
 * (le scheduler y démarre son minuteur de timeout : l'attente en file n'est jamais comptée).
 */
export function createLimiter({ maxGlobal = 6, maxPerHost = 1 } = {}) {
  const global = { max: Math.max(1, maxGlobal | 0), active: 0, waiters: [] };
  const hosts = new Map(); // clé → { active, waiters: [] }
  const perHost = Math.max(1, maxPerHost | 0);

  const acquire = (slot) => (slot.active < (slot.max ?? perHost)
    ? (slot.active++, Promise.resolve())
    : new Promise((res) => slot.waiters.push(res)));
  const release = (slot) => {
    const next = slot.waiters.shift();
    if (next) next(); // transfert direct de la place (pas de resquillage)
    else slot.active--;
  };

  async function run(hostKey, fn, { onStart } = {}) {
    const queuedAt = Date.now();
    let host = null;
    if (hostKey) {
      host = hosts.get(hostKey);
      if (!host) { host = { active: 0, waiters: [] }; hosts.set(hostKey, host); }
      await acquire(host);
    }
    try {
      await acquire(global);
      try {
        onStart?.(Date.now() - queuedAt);
        return await fn();
      } finally { release(global); }
    } finally {
      if (host) {
        release(host);
        if (host.active === 0 && !host.waiters.length) hosts.delete(hostKey);
      }
    }
  }

  return {
    run,
    /** Change le plafond global à chaud : s'applique aux prochaines acquisitions (les jobs en cours ne sont pas interrompus). */
    setMaxGlobal(n) {
      global.max = Math.max(1, n | 0);
      while (global.active < global.max && global.waiters.length) { global.active++; global.waiters.shift()(); }
    },
    stats: () => ({
      maxGlobal: global.max, maxPerHost: perHost, running: global.active,
      waitingGlobal: global.waiters.length,
      waitingHosts: [...hosts.values()].reduce((n, h) => n + h.waiters.length, 0),
      lockedHosts: hosts.size,
    }),
  };
}

const HOST_KEYS = ['host', 'ip', 'address', 'hostname', 'baseUrl', 'url'];

/** Clé d'hôte normalisée (hostname en minuscules) d'une instance, ou null. `targetKey` du manifeste prioritaire. */
export function targetKeyOf(config, manifestTargetKey) {
  const keys = manifestTargetKey ? [manifestTargetKey] : HOST_KEYS;
  for (const k of keys) {
    const v = config?.[k];
    if (typeof v !== 'string' || !v.trim()) continue;
    const s = v.trim();
    try {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return new URL(s).hostname.toLowerCase();
    } catch { continue; }
    return (s.split(':').length === 2 ? s.replace(/:\d+$/, '') : s).toLowerCase();
  }
  return null;
}
