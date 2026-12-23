// Noms d'appareils tirés des serveurs DHCP (Appareils réseau, OPNsense), lus par leurs outils MCP (aucun import de module).
// Best-effort : une source absente ou en erreur ne bloque jamais un scan.

const TIMEOUT_MS = 8000;
const SOURCES = [
  {
    moduleId: 'network-devices', tool: 'network_devices_get_topology_facts',
    rows: (v) => (v?.hosts ?? []).map((h) => ({ mac: h.mac, ip: h.ip, name: h.hostname, type: h.dhcpType ? (h.dhcpType === 'manual' ? 'reserved' : 'dynamic') : null, port: h.port ?? null })),
  },
  {
    moduleId: 'opnsense', tool: 'opnsense_list_dhcp_leases',
    rows: (v) => (v?.leases ?? []).map((l) => ({ mac: l.mac, ip: l.address, name: l.hostname, type: 'dynamic', port: null })),
  },
];

export const macKey = (m) => { const h = String(m ?? '').toLowerCase().replace(/[^0-9a-f]/g, ''); return h.length === 12 ? h : null; };

/**
 * Droits de lecture du scan : ceux du propriétaire de l'instance. Un scanner partagé ne lit que les équipements partagés,
 * pour ne pas révéler les baux d'un équipement privé à ses lecteurs.
 */
const principal = (instance) => {
  if ((instance.visibility ?? 'shared') === 'shared') return { userId: 'network-scanner:shared' };
  return instance.ownerId ? { userId: String(instance.ownerId) } : {};
};

/** Fusion de deux observations du même appareil : un champ connu n'est jamais effacé, la réservation l'emporte. */
function merge(a, b) {
  if (!a) return b;
  const ports = a.port && b.port && (a.port !== b.port || a.device !== b.device);
  return {
    ...a,
    name: a.name || b.name,
    type: a.type === 'reserved' || b.type === 'reserved' ? 'reserved' : a.type || b.type,
    // Deux ports différents pour le même appareil : ambigu, on n'en affiche aucun.
    ambiguousPort: a.ambiguousPort || ports,
    port: a.ambiguousPort || ports ? null : a.port || b.port,
    device: a.port ? a.device : b.port ? b.device : a.device,
  };
}

export function buildIndex(entries) {
  const byMac = new Map(); const byIp = new Map();
  for (const e of entries) {
    if (!e.name && !e.type && !e.port) continue;
    const k = macKey(e.mac);
    if (k) byMac.set(k, merge(byMac.get(k), e));
    if (e.ip) byIp.set(e.ip, merge(byIp.get(e.ip), e));
  }
  return { byMac, byIp };
}

/**
 * `{ name, type, port, device }` de l'hôte, null s'il est inconnu des serveurs DHCP, undefined si on ne peut pas le savoir
 * (source en panne) : la valeur précédente est alors conservée. `macOnly` : pas de repli sur l'IP (plan d'adressage d'un autre site).
 */
export function matchLease(index, { ip, mac }, { macOnly = false } = {}) {
  if (!index) return undefined;
  const k = macKey(mac);
  let hit = k ? index.byMac.get(k) : null;
  // Repli IP : seulement si la MAC est inconnue, ou si le bail trouvé ne désigne pas un autre appareil.
  if (!hit && !macOnly) { const c = index.byIp.get(ip); if (c && (!k || !macKey(c.mac))) hit = c; }
  if (!hit) return index.partial ? undefined : null;
  return { name: hit.name || null, type: hit.type || null, port: hit.port || null, device: hit.port ? hit.device : null };
}

/** Index des baux connus, ou null si aucune source n'est disponible. */
export async function loadLeases(instance, ctx, { signal } = {}) {
  if (!ctx.mcp) return null;
  const call = async (name, args, modules) => {
    const limit = AbortSignal.timeout(TIMEOUT_MS);
    const r = await ctx.mcp.callTool(name, args, { actor: 'leases', readOnly: true, modules, ...principal(instance), signal: signal ? AbortSignal.any([signal, limit]) : limit });
    if (!r.found || r.isError) throw new Error('unavailable');
    return r.value;
  };
  let targets;
  try {
    const list = await call('ologicos_list_instances', {}, SOURCES.map((s) => s.moduleId));
    targets = (Array.isArray(list) ? list : []).filter((i) => i.enabled !== false);
  } catch { return null; }

  const entries = []; let asked = 0; let failed = 0;
  await Promise.all(SOURCES.flatMap((s) => targets.filter((i) => i.moduleId === s.moduleId).map(async (i) => {
    asked++;
    try {
      const rows = s.rows(await call(s.tool, { instanceId: i.instanceId }, [s.moduleId]));
      for (const r of rows) entries.push({ ...r, name: r.name ? String(r.name).slice(0, 63) : null, device: i.name ?? null });
    } catch { failed++; }
  })));
  if (!asked || failed === asked) return null;
  return { ...buildIndex(entries), partial: failed > 0 };
}
