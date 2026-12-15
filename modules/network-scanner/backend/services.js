// Vue « services détectés » : services stockés par hôte + dédup avec les instances configurées + ignorés.
import * as S from './state.js';
import { deduplicateWithConfiguredInstances, ignoreKey } from './dedup.js';

export const STATUSES = ['unmanaged', 'managed', 'ignored'];

/**
 * → [{ ip, hostname, port, scheme, app, version, category, targetModuleId, confidence, suggestedName, prefill, status, managedBy }]
 * Seuls les hôtes en ligne sont listés. `modules` (Set) restreint aux modules autorisés de l'appelant ; `index` absent (permission non accordée) → tout « unmanaged ».
 */
export async function loadServices(ctx, instanceId, { status, module, modules } = {}) {
  const hosts = (await S.loadHosts(ctx, instanceId)).filter((h) => h.status === 'online');
  const flat = hosts.flatMap((h) => (h.services ?? []).map((x) => ({ ip: h.ip, hostname: h.hostname ?? null, ...x })));
  const index = ctx.instancesIndex ? await ctx.instancesIndex.list().catch(() => []) : [];
  const hostnames = new Map(hosts.filter((h) => h.hostname).map((h) => [h.ip, h.hostname]));
  const out = deduplicateWithConfiguredInstances(flat, index, await S.loadIgnored(ctx, instanceId), hostnames);
  return out.filter((s) => (!status || s.status === status) && (!module || s.targetModuleId === module) && (!modules || modules.has('*') || modules.has(s.targetModuleId)));
}

/** Vue publique (jamais de champ interne). */
export const viewService = (s) => ({
  ip: s.ip, hostname: s.hostname ?? null, port: s.port, scheme: s.scheme, app: s.app, version: s.version ?? null, category: s.category,
  targetModuleId: s.targetModuleId, confidence: s.confidence, suggestedName: s.suggestedName, prefill: s.prefill, status: s.status, managedBy: s.managedBy ?? null,
});

export { ignoreKey };
