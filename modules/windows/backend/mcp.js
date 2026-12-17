// ctx.instance est résolu et autorisé par le cœur (secrets déchiffrés, jamais renvoyés). Erreurs exposées = codes.
import * as A from './actions.js';
import * as U from './updates.js';
import { collect } from './collector.js';
import { loadLatest, audit } from './state.js';
import { normConfig } from './validate.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };

async function fresh(ctx) {
  const inst = ctx.instance;
  let snap = await loadLatest(ctx, inst.id);
  if (!snap || Date.now() - Date.parse(snap.ts) > normConfig(inst.config).pollMs * 2) {
    await collect(inst, ctx, { force: true, signal: ctx.signal });
    snap = await loadLatest(ctx, inst.id);
  }
  if (!snap) throw Object.assign(new Error('x'), { code: 'UNAVAILABLE' });
  return snap;
}

export const getHostStatus = (_a, ctx) => guard(async () => {
  const s = await fresh(ctx);
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, status: s.status, ts: s.ts, error: s.error ?? null,
    hostname: s.hostname, domain: s.domain, os: s.os, transport: s.transport, uptimeSec: s.uptimeSec,
    cpu: s.cpu, memory: s.memory, disks: s.disks ?? [], rebootPending: s.rebootPending === true, rebootReasons: s.rebootReasons ?? [],
    stoppedAutoServices: s.stoppedAuto ?? [], monitoredServices: (s.monitored ?? []).map((m) => ({ name: m.name, state: m.state })),
    topProcesses: s.processes ?? [], partial: s.partial ?? [],
  };
});

export const getEventLog = (_a, ctx) => guard(async () => {
  const s = await fresh(ctx);
  return { instanceId: ctx.instance.id, ts: s.ts, error: s.error ?? null, events: s.events ?? [] };
});

export const manageService = (args, ctx) => guard(async () => {
  const inst = ctx.instance;
  const target = `${args.serviceName}:${args.action}`;
  try {
    const r = await A.serviceAction(ctx, normConfig(inst.config), args.serviceName, args.action);
    await audit(ctx, inst, 'service', target, 'ok', 'mcp');
    return { instanceId: inst.id, ...r };
  } catch (e) { await audit(ctx, inst, 'service', target, e.code ?? 'error', 'mcp'); throw e; }
});

/** Faits de topologie (contrat factsVersion 1) pour le module network-topology. */
export const getTopologyFacts = (_a, ctx) => guard(async () => {
  const snap = await loadLatest(ctx, ctx.instance.id);
  const ipv4 = (h) => (/^\d{1,3}(\.\d{1,3}){3}$/.test(String(h ?? '')) ? [String(h)] : []);
  const nics = snap?.net ?? [];
  return {
    factsVersion: 1, priority: 60, ts: Date.now(),
    devices: [{
      key: 'self', role: 'server', name: snap?.hostname || ctx.instance.name,
      macs: nics.map((n) => n.mac).filter(Boolean),
      ips: [...new Set([...ipv4(ctx.instance.config?.host), ...nics.flatMap((n) => n.ipv4)])],
      status: snap?.status === 'down' ? 'down' : snap?.status === 'degraded' ? 'degraded' : snap ? 'up' : 'unknown',
    }],
  };
});

// ── Mises à jour Windows et redémarrage ────────────────────────────────────────────────────
// Le cœur coupe un outil MCP après 30 s : au-delà de cette attente, l'opération continue et l'outil répond « running ».
const WAIT_MS = 25_000;
const PENDING = Symbol('pending');
async function within(ctx, promise) {
  let timer;
  promise.catch(() => {}); // l'échec d'une opération qui n'est plus attendue est déjà enregistré dans le cache
  try {
    return await Promise.race([promise, new Promise((resolve) => { timer = setTimeout(() => resolve(PENDING), ctx.mcpWaitMs ?? WAIT_MS); })]);
  } finally { clearTimeout(timer); }
}
/** La validation humaine du Co-Pilote doit venir d'un admin ; règles d'automatisation et clés API (sans rôle) sont refusées. */
function assertAdmin(ctx) {
  if (ctx.principal?.role !== 'admin') throw Object.assign(new Error('x'), { code: 'FORBIDDEN' });
}

export const checkUpdates = (args, ctx) => guard(async () => {
  if (!args.instanceId) {
    const seen = new Map((await ctx.instancesIndex.list({ moduleId: 'windows' })).map((i) => [i.instanceId, i]));
    const hosts = await Promise.all([...seen.values()].map(async (i) => {
      const { updates, lastInstall: _l, ...v } = await U.view(ctx, i.instanceId);
      const count = (level) => updates.filter((u) => u.severity.toLowerCase() === level).length;
      return { ...v, ...(args.details ? { updates } : {}), name: i.name, enabled: i.enabled, pending: v.checkedAt ? updates.length : null, critical: count('critical'), important: count('important') };
    }));
    return { hosts, note: 'Cached results. pending = null: never scanned. Pass an instanceId to scan one host.' };
  }
  let inst;
  try { inst = await ctx.getInstance(args.instanceId); } catch { throw Object.assign(new Error('x'), { code: 'NOT_FOUND' }); }
  const cache = await U.loadUpdates(ctx, inst.id);
  const fresh = cache.checkedAt && !cache.stale && !cache.error && Date.now() - Date.parse(cache.checkedAt) < 6 * 3_600_000;
  if (!fresh && inst.enabled !== false && !U.runningOf(inst.id)) {
    if (await within(ctx, U.scan(ctx, inst)) === PENDING) return { status: 'running', name: inst.name, ...(await U.view(ctx, inst.id)) };
  }
  return { name: inst.name, ...(await U.view(ctx, inst.id)) };
});

export const installUpdates = (args, ctx) => guard(async () => {
  const inst = ctx.instance;
  const target = args.autoReboot === true ? 'autoReboot' : '';
  const log = (result) => audit(ctx, inst, 'updates.install', target, result, 'mcp');
  try {
    assertAdmin(ctx);
    const work = U.install(ctx, inst, { autoReboot: args.autoReboot === true });
    work.then(() => log('ok'), (e) => log(e.code ?? 'error'));
    const r = await within(ctx, work);
    return r === PENDING ? { instanceId: inst.id, status: 'running', note: 'Installation continues on the host. Follow it with windows_check_updates.' } : { instanceId: inst.id, ...r };
  } catch (e) { if (e.code === 'FORBIDDEN') await log(e.code); throw e; }
});

export const rebootHost = (_a, ctx) => guard(async () => {
  const inst = ctx.instance;
  try {
    assertAdmin(ctx);
    const r = await U.reboot(ctx, inst);
    await audit(ctx, inst, 'host.reboot', '', 'ok', 'mcp');
    return { instanceId: inst.id, ...r };
  } catch (e) { await audit(ctx, inst, 'host.reboot', '', e.code ?? 'error', 'mcp'); throw e; }
});
