// ctx.instance est résolu et autorisé par le cœur (secret déchiffré, jamais renvoyé).
// Les erreurs exposées sont des codes : aucun secret dans les messages.
import { createClient } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';
import * as A from './actions.js';
import * as V from './validate.js';

const api = (ctx) => createClient(ctx.instance.config, ctx, { signal: ctx.signal });
const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { signal: ctx.signal, force: true });
  return (await loadLatest(ctx, ctx.instance.id)) ?? null;
}

/** Audit d'une action MCP : jamais de valeur sensible, seulement noms/ids. */
async function audited(ctx, action, target, fn) {
  try {
    const r = await fn();
    await audit(ctx, ctx.instance, `mcp.${action}`, target, 'ok');
    return r;
  } catch (e) { await audit(ctx, ctx.instance, `mcp.${action}`, target, e.code ?? 'error'); throw e; }
}

export const getStorageHealth = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, status: s?.status ?? 'unknown', error: s?.error ?? null,
    system: s?.system ? { version: s.system.version, flavor: s.system.flavor, hostname: s.system.hostname, uptimeSec: s.system.uptimeSec } : null,
    pools: (s?.pools ?? []).map((p) => ({ name: p.name, status: p.status, healthy: p.healthy, sizeBytes: p.size, allocatedBytes: p.allocated, freeBytes: p.free, usedPct: p.pct, fragmentationPct: p.fragmentation, scrub: p.scan })),
    disks: (s?.disks ?? []).map((d) => ({ name: d.name, type: d.type, model: d.model, pool: d.pool, tempC: d.tempC, smart: d.smart })),
    maxDiskTempC: s?.maxTempC ?? null,
    criticalAlerts: (s?.alerts ?? []).filter((a) => a.level === 'critical' && !a.dismissed).map((a) => ({ id: a.id, message: a.message, datetime: a.datetime })),
  };
});

export const listDatasetsAndSnapshots = (args, ctx) => guard(async () => {
  const client = api(ctx);
  const st = stateOf(ctx.instance.id);
  const only = args.dataset ? V.dataset(args.dataset) : undefined;
  let datasets = await A.listDatasets(client, st);
  if (only) datasets = datasets.filter((d) => d.id === only || d.id.startsWith(`${only}/`));
  const snaps = await A.listSnapshots(client, { dataset: only, limit: 200 });
  const count = new Map();
  for (const s of snaps.snapshots) count.set(s.dataset, (count.get(s.dataset) ?? 0) + 1);
  return {
    instanceId: ctx.instance.id,
    datasets: datasets.slice(0, 200).map((d) => ({ id: d.id, type: d.type, usedBytes: d.used, availableBytes: d.available, quotaBytes: d.quota, compression: d.compression, compressRatio: d.compressRatio, recentSnapshots: count.get(d.id) ?? 0 })),
    datasetsTruncated: datasets.length > 200,
    recentSnapshots: snaps.snapshots.slice(0, 50).map((s) => ({ id: s.id, created: s.created, usedBytes: s.used })),
    snapshotsTruncated: snaps.truncated,
  };
});

export const createZfsSnapshot = (args, ctx) => guard(() => audited(ctx, 'snapshot.create', `${args.dataset}@${args.snapshotName}`,
  () => A.createSnapshot(api(ctx), stateOf(ctx.instance.id), { dataset: args.dataset, name: args.snapshotName, recursive: args.recursive === true })));

export const manageService = (args, ctx) => guard(async () => {
  const name = V.service(args.serviceName); const action = V.serviceAction(args.action);
  V.mcpServiceAllowed(name, action);
  const r = await audited(ctx, 'service.action', `${name}:${action}`, () => A.serviceAction(api(ctx), name, action));
  ctx.events.emit('truenas.service-changed', { service: name, action }, { instanceId: ctx.instance.id, severity: 'info' });
  return r;
});

export const manageScrub = (args, ctx) => guard(() => audited(ctx, 'pool.scrub', `${args.pool}:${args.action}`, async () => {
  const action = V.scrubAction(args.action);
  const client = api(ctx);
  const pool = (await client.getArray('pool')).find((p) => p.name === args.pool);
  if (!pool) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
  return { instanceId: ctx.instance.id, ...(await A.scrub(client, pool.id, action)) };
}));

export const listAlerts = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  const active = (s?.alerts ?? []).filter((a) => !a.dismissed);
  return { instanceId: ctx.instance.id, count: active.length, alerts: active.map((a) => ({ id: a.id, level: a.level, rawLevel: a.rawLevel, message: a.message, source: a.source, datetime: a.datetime })) };
});

/** Faits de topologie (factsVersion 1) : le serveur de stockage (IP de l'URL de base ; la MAC vient de l'ARP côté network-topology). Lecture seule. */
export const getTopologyFacts = (_a, ctx) => guard(async () => {
  const s = (await loadLatest(ctx, ctx.instance.id)) ?? null;
  let host = ''; try { host = new URL(String(ctx.instance.config?.baseUrl ?? '')).hostname; } catch { /* URL invalide */ }
  const ipv4 = (h) => (/^\d{1,3}(\.\d{1,3}){3}$/.test(String(h ?? '')) ? [String(h)] : []);
  return { factsVersion: 1, priority: 60, ts: Date.now(), devices: [{ key: 'self', role: 'storage', name: s?.system?.hostname || ctx.instance.name, macs: [], ips: ipv4(host), status: s?.status === 'down' ? 'down' : s?.status === 'degraded' ? 'degraded' : s ? 'up' : 'unknown', meta: { flavor: s?.flavor ?? null } }] };
});
