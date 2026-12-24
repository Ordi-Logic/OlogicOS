import { createHash } from 'node:crypto';
import { delegable } from './delegable.js';

const TREE = /^[0-9a-f]{40}$/;
const ID = /^[a-z][a-z0-9-]{1,31}$/;

/**
 * Aligne les modules des satellites sur ceux du maître (catalogue de modules) : seuls les modules délégables gérés par le catalogue sont
 * concernés, le reste vient de la release, identique à version égale. Le satellite télécharge depuis SES dépôts et vérifie le hash.
 * Un maître secondaire reçoit TOUS les modules du catalogue : il doit pouvoir remplacer le maître.
 * Un satellite à la fois ; un échec n'est pas retenté tant que la liste voulue ne change pas.
 */
export function createModulesSync({ hub, service, catalog, registry, bus = { emit() {} }, log = console, version, clock = () => Date.now(), timeoutMs = 30 * 60_000 }) {
  const states = new Map(); // satelliteId → { version, modules, name }
  const queue = [];
  let current = null; // { id, key, timer }

  /** Écart d'un satellite : { put, remove, key } ; null si rien à faire. */
  async function diff(state, all = false) {
    const lock = await catalog.readLock();
    const ok = (id) => all || delegable(registry.get(id)?.manifest).ok;
    const put = Object.entries(lock.modules).filter(([id, m]) => ok(id) && state.modules[id] !== m.tree).map(([id, m]) => ({ id, ...m }));
    const remove = lock.removed.filter((id) => id in state.modules);
    if (!put.length && !remove.length) return null;
    return { put, remove, key: createHash('sha256').update(JSON.stringify([version, put.map((m) => [m.id, m.tree]), remove])).digest('hex').slice(0, 32) };
  }

  function enqueue(id) { if (current?.id !== id && !queue.includes(id)) queue.push(id); void next(); }

  async function next() {
    if (current || !queue.length) return;
    const id = queue.shift(); const state = states.get(id);
    current = { id };
    try {
      // Version différente : la mise à jour du satellite passe d'abord, il se représentera après son redémarrage.
      const d = state && hub.isOnline(id) && state.version === version ? await diff(state, (await service.get(id).catch(() => null))?.masterRole?.enabled === true) : null;
      const last = d ? (await service.get(id).catch(() => null))?.modulesSync : null;
      if (!d || (last?.key === d.key && last.status !== 'completed')) return release();
      current.key = d.key; current.name = state.name;
      await save(id, { key: d.key, status: 'running', code: null });
      current.timer = setTimeout(() => finish(id, 'failed', 'SATELLITE_TIMEOUT'), timeoutMs); current.timer.unref?.();
      await hub.modulesSync(id, { put: d.put, remove: d.remove });
      log.info?.({ satelliteId: id, put: d.put.length, remove: d.remove.length }, 'Synchronisation des modules du satellite lancée');
    } catch (e) { await finish(id, 'failed', e.code ?? 'ERROR'); }
    return undefined;
  }
  function release() { clearTimeout(current?.timer); current = null; void next(); }
  const save = (id, s) => service.touch(id, { modulesSync: { ...s, at: new Date(clock()) } }).catch(() => {});

  async function finish(id, status, code = null) {
    const mine = current?.id === id ? current : null;
    // Résultat reçu après un redémarrage du maître : la clé enregistrée au lancement reste valable.
    const key = mine?.key ?? (await service.get(id).catch(() => null))?.modulesSync?.key ?? null;
    await save(id, { key, status, code });
    const payload = { satelliteId: id, name: states.get(id)?.name ?? null, status, code };
    if (status === 'completed') bus.emit({ type: 'core.satellite.modules_synced', severity: 'info', payload });
    else { bus.emit({ type: 'core.satellite.modules_failed', severity: 'warning', payload }); log.warn?.({ satelliteId: id, code }, 'Modules du satellite non synchronisés'); }
    if (mine) release();
  }

  return {
    /** Le satellite annonce ses modules (à chaque connexion et après chaque lot). */
    onState(id, name, msg) {
      const modules = {};
      for (const [k, v] of Object.entries(msg?.modules ?? {}).slice(0, 500)) if (ID.test(k) && TREE.test(v)) modules[k] = v;
      states.set(String(id), { version: typeof msg?.version === 'string' ? msg.version.slice(0, 40) : null, modules, name });
      if (msg?.busy !== true) enqueue(String(id));
    },
    /** Résultat d'un lot, renvoyé par le satellite. */
    onResult(id, msg) {
      if (!['completed', 'failed', 'rolled_back'].includes(msg?.status)) return undefined;
      return finish(String(id), msg.status, typeof msg.code === 'string' && /^[A-Z_]{2,40}$/.test(msg.code) ? msg.code : null);
    },
    /** Lot appliqué sur le maître : réévalue tous les satellites connectés. */
    syncAll() { for (const id of states.keys()) if (hub.isOnline(id)) enqueue(id); },
    forget(id) { states.delete(String(id)); },
    status: () => ({ current: current?.id ?? null, queued: [...queue] }),
    stop() { clearTimeout(current?.timer); queue.length = 0; },
  };
}
