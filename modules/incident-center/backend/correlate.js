// Corrélation parent/enfant via la topologie : interroge l'outil MCP `network_topology_get_dependencies`
// (aucun import du module). Topologie absente/indisponible ⇒ pas de corrélation, jamais d'exception.

const TOOL = 'network_topology_get_dependencies';
const TTL_MS = 30_000;
/** Délai maximal d'une sonde d'enrichissement/corrélation : le bus ne doit jamais être ralenti. */
export const PROBE_TIMEOUT_MS = 2500;
const low = (v) => String(v ?? '').trim().toLowerCase();

/** Client de dépendances (avec cache court). `mcp` = ctx.mcp. */
export function createTopologyClient(ctx) {
  let inst = { id: null, at: 0 };
  const cache = new Map();
  const names = { map: new Map(), at: 0 };

  async function listInstances(signal = AbortSignal.timeout(PROBE_TIMEOUT_MS)) {
    const r = await ctx.mcp.callTool('ologicos_list_instances', {}, { actor: 'correlator', readOnly: true, signal });
    return r.found && !r.isError && Array.isArray(r.value) ? r.value : [];
  }
  async function topologyInstanceId() {
    if (Date.now() - inst.at < 60_000) return inst.id;
    inst = { id: null, at: Date.now() };
    try { inst.id = (await listInstances()).find((i) => i.moduleId === 'network-topology' && i.enabled !== false)?.instanceId ?? null; } catch { /* topologie indisponible */ }
    return inst.id;
  }
  return {
    /** Id de la première instance activée d'un module (ex. Co-Pilote) ; null si absente. */
    async findInstance(moduleId) {
      try { return (await listInstances()).find((i) => i.moduleId === moduleId && i.enabled !== false)?.instanceId ?? null; } catch { return null; }
    },
    /** Nom lisible d'une instance (cache 60 s) ; null si inconnu. */
    async instanceName(moduleId, instanceId) {
      try {
        if (Date.now() - names.at > 60_000) { names.at = Date.now(); names.map = new Map((await listInstances()).map((i) => [`${i.moduleId}:${i.instanceId}`, i.name])); }
      } catch { /* noms facultatifs */ }
      return names.map.get(`${moduleId}:${instanceId}`) ?? null;
    },
    /** Dépendances amont : [{ key, name, ips, status, sources:[{moduleId,instanceId}] }] (vide si indisponible). */
    async upstream({ moduleId, instanceId, hints = [] }) {
      if (!ctx.mcp) return [];
      const ck = `${moduleId}:${instanceId}:${hints.join('|')}`;
      const hit = cache.get(ck);
      if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
      let value = [];
      try {
        const tid = await topologyInstanceId();
        if (tid) {
          const args = { instanceId: tid, hints };
          if (moduleId && moduleId !== 'core') { args.moduleId = moduleId; if (instanceId && instanceId !== '-') args.sourceInstanceId = String(instanceId); }
          const r = await ctx.mcp.callTool(TOOL, args, { actor: 'correlator', readOnly: true, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
          if (r.found && !r.isError && Array.isArray(r.value?.upstream)) value = r.value.upstream;
        }
      } catch { /* corrélation désactivée pour cet événement */ }
      cache.set(ck, { at: Date.now(), value });
      if (cache.size > 500) cache.clear();
      return value;
    },
  };
}

/**
 * Cherche l'incident racine d'un incident enfant potentiel. `active` = incidents actifs (hors `inc`).
 * Un parent est un incident `critical` ouvert/acquitté dont la source ou les indices (nom/IP) correspondent à un
 * équipement amont, apparu au plus `windowSec` avant l'enfant (ou jusqu'à 30 s après : événements en désordre).
 * Renvoie l'incident racine (on remonte la chaîne) ou null.
 */
export function pickParent(inc, upstream, active, { windowSec = 60 } = {}) {
  if (!upstream.length) return null;
  const byId = new Map(active.map((a) => [a.id ?? a._id, a]));
  const sameNode = (p, u) => u.sources.some((s) => s.moduleId === p.sourceModule && String(s.instanceId) === String(p.sourceInstanceId))
    || (p.sourceHints ?? []).some((h) => [low(u.name), low(u.key), ...(u.ips ?? []).map(low)].includes(low(h)));
  for (const u of upstream) {
    const p = active.find((a) => (a.id ?? a._id) !== (inc.id ?? inc._id) && a.severity === 'critical' && (a.status === 'open' || a.status === 'acknowledged') && sameNode(a, u)
      && (+new Date(inc.firstSeenAt) - +new Date(a.firstSeenAt)) <= windowSec * 1000 && (+new Date(a.firstSeenAt) - +new Date(inc.firstSeenAt)) <= 30_000);
    if (!p) continue;
    let root = p;
    for (let i = 0; i < 8 && root.parentIncidentId && byId.has(root.parentIncidentId); i++) root = byId.get(root.parentIncidentId);
    return root;
  }
  return null;
}
