/**
 * Coordinateur de cluster (maître). Surveille les nœuds (satellites) qui portent des instances en placement multi-nœuds.
 *  - `failover` : un seul nœud actif (`satelliteId`). Si le nœud actif reste hors ligne plus de `graceSeconds`, le nœud suivant en ligne
 *    (ordre de priorité) est promu et l'ancien libéré (`hooks.moved`). Un satellite coupé ne reçoit cet ordre qu'à sa reconnexion et continue de servir
 *    d'ici là : deux nœuds peuvent alors être actifs (pas de fencing). `failback` : retour
 *    au nœud prioritaire une fois celui-ci stable en ligne pendant `graceSeconds`.
 *  - `replicated` : tous les nœuds en ligne exécutent ; `satelliteId` suit le premier nœud en ligne (cible des relais de contrôle).
 * Le maître (nœud `null`) est toujours en ligne. Décision prise sur un balayage périodique (`tick`) : idempotent, sans minuteur par instance.
 * Événements : `core.cluster.failover`, `core.cluster.degraded`, `core.cluster.recovered` (aucun secret).
 */
import { placementOf } from './placement.js';

const key = (n) => (n === null || n === undefined ? null : String(n));
const label = (n) => (n === null ? 'master' : String(n));

export function createClusterCoordinator({ instancesRepo, isOnline, bus, hooks = {}, log = {}, clock = () => Date.now(), intervalMs = 5000, names = async () => ({}), warmupMs = 0 }) {
  const down = new Map(); // `${instanceId}` -> depuis quand le nœud actif est hors ligne
  const up = new Map(); // `${instanceId}` -> depuis quand le nœud prioritaire (failback) est en ligne
  const degraded = new Set(); // instances déjà signalées « dégradées »
  let timer = null; let running = false;
  const bornAt = clock(); // `warmupMs` : après une prise de relais, aucune décision tant que les satellites n'ont pas pu se reconnecter
  const online = (n) => n === null || isOnline(String(n));

  async function move(inst, from, to, reason) {
    const id = String(inst._id);
    const release = () => Promise.resolve(hooks.moved?.(inst.moduleId, id, { satelliteId: from })).catch(() => {});
    // Satellite : libéré avant la promotion (tant qu'il en est encore propriétaire, il peut écrire ses dernières statistiques). S'il est
    // hors ligne, il le sera à sa reconnexion (satellites/reconcile.js). Maître : libéré après l'écriture, son job ne rouvrira rien.
    if (from !== null) await release();
    await instancesRepo.update(id, { set: { satelliteId: to, updatedAt: new Date() }, unset: {} });
    if (from === null) await release();
    await hooks.changed?.(id);
    const nm = await names().catch(() => ({}));
    bus.emit({ type: 'core.cluster.failover', severity: 'warning', moduleId: inst.moduleId, instanceId: id, persist: true, payload: { from: label(from), to: label(to), fromName: nm[label(from)] ?? null, toName: nm[label(to)] ?? null, reason } });
    log.info?.({ instanceId: id, from: label(from), to: label(to), reason }, 'Basculement de cluster');
  }

  function flag(inst, isDegraded, detail) {
    const id = String(inst._id);
    if (isDegraded && !degraded.has(id)) {
      degraded.add(id);
      bus.emit({ type: 'core.cluster.degraded', severity: 'warning', moduleId: inst.moduleId, instanceId: id, persist: true, payload: detail });
    } else if (!isDegraded && degraded.has(id)) {
      degraded.delete(id);
      bus.emit({ type: 'core.cluster.recovered', severity: 'info', moduleId: inst.moduleId, instanceId: id, persist: true, payload: detail });
    }
  }

  async function evaluate(inst, now) {
    const p = placementOf(inst);
    if (p.mode === 'single' || inst.enabled === false) { down.delete(String(inst._id)); up.delete(String(inst._id)); degraded.delete(String(inst._id)); return; }
    const id = String(inst._id);
    const active = key(inst.satelliteId);
    const states = p.nodes.map((n) => ({ n, on: online(n) }));
    const onlineCount = states.filter((s) => s.on).length;
    const detail = { mode: p.mode, online: onlineCount, total: p.nodes.length };

    if (p.mode === 'replicated') {
      // Cible de contrôle = premier nœud en ligne ; la collecte, elle, tourne sur tous les nœuds en ligne.
      const first = states.find((s) => s.on);
      if (first && !online(active) && key(first.n) !== active) await instancesRepo.update(id, { set: { satelliteId: key(first.n), updatedAt: new Date() }, unset: {} });
      flag(inst, onlineCount < p.nodes.length, detail);
      return;
    }

    // failover
    if (!p.nodes.includes(active)) { // actif hors liste (liste modifiée) : repli sur le premier nœud en ligne
      const first = states.find((s) => s.on);
      if (first) await move(inst, active, key(first.n), 'ACTIVE_NOT_IN_PLACEMENT');
      return;
    }
    if (!online(active)) {
      if (!down.has(id)) down.set(id, now);
      if (now - down.get(id) >= p.graceSeconds * 1000) {
        const next = states.find((s) => s.on && key(s.n) !== active);
        if (next) { down.delete(id); up.delete(id); await move(inst, active, key(next.n), 'NODE_OFFLINE'); flag(inst, true, { ...detail, active: label(key(next.n)) }); }
        else flag(inst, true, { ...detail, active: null }); // aucun nœud de secours : on attend
      }
      return;
    }
    down.delete(id);
    // Failback : un nœud plus prioritaire que l'actif est de nouveau en ligne, stable depuis `graceSeconds`.
    const better = p.failback ? states.find((s) => s.on && p.nodes.indexOf(s.n) < p.nodes.indexOf(active)) : null;
    if (better) {
      if (!up.has(id)) up.set(id, now);
      if (now - up.get(id) >= p.graceSeconds * 1000) { up.delete(id); await move(inst, active, key(better.n), 'FAILBACK'); }
    } else up.delete(id);
    flag(inst, onlineCount < p.nodes.length, detail);
  }

  async function tick() {
    if (running || clock() - bornAt < warmupMs) return;
    running = true;
    try {
      const now = clock();
      for (const inst of await instancesRepo.list({})) {
        if (placementOf(inst).mode === 'single') continue;
        try { await evaluate(inst, now); } catch (e) { log.warn?.({ instanceId: String(inst._id), err: e.message }, 'Évaluation de cluster en erreur'); }
      }
    } finally { running = false; }
  }

  return {
    tick,
    start() { if (!timer) { timer = setInterval(() => tick().catch(() => {}), intervalMs); timer.unref?.(); } },
    stop() { if (timer) clearInterval(timer); timer = null; },
    /** État du cluster pour l'API / MCP : instances en placement multi-nœuds et état en ligne de chaque nœud. */
    async status() {
      const out = [];
      for (const inst of await instancesRepo.list({})) {
        const p = placementOf(inst);
        if (p.mode === 'single') continue;
        out.push({
          instanceId: String(inst._id), moduleId: inst.moduleId, name: inst.name, enabled: inst.enabled !== false, mode: p.mode, failback: p.failback, graceSeconds: p.graceSeconds,
          active: p.mode === 'failover' ? label(key(inst.satelliteId)) : null,
          nodes: p.nodes.map((n) => ({ node: label(n), online: online(n), role: p.mode === 'failover' ? (key(inst.satelliteId) === n ? 'active' : 'standby') : 'active', state: inst.placementState?.[label(n)] ?? null })),
        });
      }
      return out;
    },
  };
}
