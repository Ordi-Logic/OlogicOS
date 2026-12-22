// Collecte des « facts » : découverte dynamique des outils `*_get_topology_facts` via ctx.mcp (aucun nom de module codé en dur).
// Contrat (factsVersion 1) : { factsVersion, source:{moduleId,instanceId,label}, priority?, ts, devices[], ports[], neighbors[], arp[], guests[], clients[], tunnels[],
//   hosts[] ({ deviceKey, mac, ip?, hostname?, vendor?, port, vlan?, speedMbps?, poeW?, dhcpType? }), dhcpConflicts[] ({ deviceKey, ip }) } — les deux derniers sont facultatifs.
const SUFFIX = '_get_topology_facts';
const ARR = ['devices', 'ports', 'neighbors', 'arp', 'guests', 'clients', 'tunnels', 'hosts', 'dhcpConflicts']; // hosts : hôtes résolus port↔MAC↔IP↔hostname (facultatif)
const MAX = 5000;

/** Valide/normalise un document facts ; renvoie null s'il est inutilisable. Ne fait confiance à rien. */
export function sanitizeFacts(doc, moduleId, instanceId, label) {
  if (!doc || typeof doc !== 'object' || doc.factsVersion !== 1) return null;
  const out = { factsVersion: 1, source: { moduleId, instanceId, label: String(label ?? '').slice(0, 80) }, priority: Number.isFinite(doc.priority) ? Math.max(0, Math.min(100, doc.priority)) : 50, ts: doc.ts ?? Date.now() };
  for (const k of ARR) out[k] = Array.isArray(doc[k]) ? doc[k].filter((x) => x && typeof x === 'object').slice(0, MAX) : [];
  out.devices = out.devices.filter((d) => typeof d.key === 'string' && d.key && typeof d.role === 'string');
  return out;
}

export async function collectFacts(ctx, { signal, previous = new Map() } = {}) {
  const tools = (ctx.mcp.listTools({ actor: 'collector', readOnly: true }) ?? []).filter((t) => t.name.endsWith(SUFFIX) && t.moduleId);
  const list = await ctx.mcp.callTool('ologicos_list_instances', {}, { actor: 'collector', readOnly: true, signal });
  const instances = list.found && !list.isError && Array.isArray(list.value) ? list.value.filter((i) => i.enabled !== false) : [];
  const jobs = [];
  for (const t of tools) for (const i of instances.filter((x) => x.moduleId === t.moduleId)) jobs.push({ t, i });
  const results = await Promise.all(jobs.map(async ({ t, i }) => {
    const id = `${i.moduleId}:${i.instanceId}`;
    try {
      const r = await ctx.mcp.callTool(t.name, { instanceId: i.instanceId }, { actor: 'collector', readOnly: true, signal });
      const doc = r.found && !r.isError ? sanitizeFacts(r.value, i.moduleId, i.instanceId, i.name) : null;
      if (doc) return { id, facts: doc, ok: true };
      throw new Error('facts_unusable');
    } catch {
      const old = previous.get(id);
      return old ? { id, facts: { ...old, stale: true }, ok: false } : { id, facts: null, ok: false };
    }
  }));
  return { facts: results.filter((r) => r.facts).map((r) => r.facts), failed: results.filter((r) => !r.ok).map((r) => r.id), cache: new Map(results.filter((r) => r.facts).map((r) => [r.id, r.facts])) };
}
