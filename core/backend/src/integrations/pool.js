/**
 * Cache d'objets pilotes (clients SMTP/S3/Mongo/Drive…) par instanceId.
 * - Clé de validité = `rev` (updatedAt de l'instance) : toute modification invalide et ferme l'ancien client.
 * - Création dédupliquée (une seule fabrique en vol par instance), expiration à l'inactivité, plafond LRU.
 */
export function createPool({ idleMs = 300_000, max = 50, log } = {}) {
  const map = new Map(); // id → { rev, value?, pending?, lastUsed, timer }

  const closeEntry = async (e) => {
    clearTimeout(e.timer);
    try { await (await (e.value ?? e.pending))?.close?.(); } catch (err) { log?.debug?.({ err: err.message }, 'Fermeture de pilote d\'intégration'); }
  };
  const arm = (id, e) => {
    clearTimeout(e.timer);
    e.timer = setTimeout(() => { if (map.get(id) === e) { map.delete(id); closeEntry(e); } }, idleMs);
    e.timer.unref?.();
  };

  return {
    async get(id, rev, factory) {
      let e = map.get(id);
      if (e && e.rev !== rev) { map.delete(id); closeEntry(e); e = undefined; }
      if (!e) {
        while (map.size >= max) { // éviction LRU
          const [oldId, old] = [...map.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
          map.delete(oldId); closeEntry(old);
        }
        e = { rev, lastUsed: Date.now(), timer: null };
        e.pending = Promise.resolve().then(factory).then((v) => { e.value = v; e.pending = null; return v; }, (err) => { if (map.get(id) === e) map.delete(id); throw err; });
        map.set(id, e);
      }
      e.lastUsed = Date.now(); arm(id, e);
      return e.value ?? e.pending;
    },
    async invalidate(id) { const e = map.get(id); if (e) { map.delete(id); await closeEntry(e); } },
    async closeAll() { const all = [...map.values()]; map.clear(); await Promise.all(all.map(closeEntry)); },
    size: () => map.size,
  };
}
