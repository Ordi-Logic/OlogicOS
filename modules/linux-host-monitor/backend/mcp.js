// ctx.instance est résolu et autorisé par le cœur (secrets déchiffrés, jamais renvoyés).
// Erreurs exposées = codes ; aucune valeur d'argument sensible dans l'audit.
import * as A from './actions.js';
import * as U from './updates.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadUpdates, audit } from './state.js';
import { normConfig } from './validate.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const cfgOf = (ctx) => normConfig(ctx.instance.config);
const pkgBrief = (p) => ({ name: p.name, current: p.current, candidate: p.candidate, security: p.security, kernel: p.kernel });
const updBrief = (u) => (u ? { manager: u.manager, checkedAt: u.checkedAt, stale: u.stale === true, total: u.total, security: u.security, kernel: u.kernel, securityKnown: u.securityKnown } : null);

export const getHostStatus = (args, ctx) => guard(async () => {
  const inst = ctx.instance;
  let snap = await loadLatest(ctx, inst.id);
  const cfg = cfgOf(ctx);
  const fresh = args?.fresh === true;
  if (fresh || !snap || Date.now() - Date.parse(snap.ts) > cfg.pollMs * 2) {
    const st = stateOf(inst.id);
    if (fresh && st.running) await st.running; // une collecte déjà lancée ne reflète pas forcément l'état demandé
    await collect(inst, ctx, { force: true, signal: ctx.signal });
    // Un échec n'enregistre aucun relevé : `fresh` ne doit jamais rendre l'ancien état comme actuel.
    if (fresh && st.failures > 0) throw Object.assign(new Error('x'), { code: 'UNAVAILABLE' });
    snap = await loadLatest(ctx, inst.id);
  }
  if (!snap) throw Object.assign(new Error('x'), { code: 'UNAVAILABLE' });
  const main = snap.disks?.[0];
  return {
    instanceId: inst.id, name: inst.name, status: snap.status, ts: snap.ts, error: snap.error ?? null,
    hostname: snap.hostname, os: snap.os?.prettyName, kernel: snap.kernel, arch: snap.arch, uptimeSec: snap.uptimeSec,
    cpu: { cores: snap.cpu?.cores, usagePct: snap.cpu?.usagePct, load: snap.cpu?.load },
    memory: { totalBytes: snap.mem?.total, usedPct: snap.mem?.usedPct, swapUsedPct: snap.mem?.swap?.usedPct },
    disks: (snap.disks ?? []).map((d) => ({ mount: d.mount, type: d.type, sizeBytes: d.size, pct: d.pct })), mainDiskPct: main?.pct ?? null,
    failedServices: (snap.failedServices ?? []).map((f) => f.unit), rebootRequired: snap.rebootRequired === true,
    updates: updBrief(await loadUpdates(ctx, inst.id)),
  };
});

/** Suivi d'une installation lancée par `apply_*_updates` : résultat conservé en mémoire jusqu'à l'installation suivante. */
export const getUpdateRun = (args, ctx) => guard(async () => {
  const st = stateOf(ctx.instance.id);
  const instanceId = ctx.instance.id;
  if (st.applyRun?.runId === args.runId) return { instanceId, runId: args.runId, status: 'running' };
  if (st.lastRun?.runId === args.runId) return { instanceId, status: 'done', ...st.lastRun };
  return { instanceId, runId: args.runId, status: 'unknown' };
});

export const checkAvailableUpdates = (args, ctx) => guard(async () => {
  const inst = ctx.instance;
  const running = stateOf(inst.id).applyRun;
  if (running) return { instanceId: inst.id, status: 'running', runId: running.runId, scope: running.scope, note: 'Updates are still being installed on the host. Check again later.' };
  let u;
  if (args.fresh === true) { // nouvel audit (index rafraîchi si l'instance l'autorise) ; un échec remonte, jamais l'ancienne liste
    const cfg = cfgOf(ctx);
    if (stateOf(inst.id).updatesRunning) await stateOf(inst.id).updatesRunning;
    u = await U.checkUpdates(ctx, inst, cfg, { refresh: cfg.autoRefreshUpdates });
  } else u = await loadUpdates(ctx, inst.id);
  if (!u) u = await U.checkUpdates(ctx, inst, cfgOf(ctx), { refresh: false }); // lecture du cache local du gestionnaire : ne modifie rien
  const all = u.packages ?? [];
  const list = (args.securityOnly ? all.filter((p) => p.security) : all);
  const limit = args.limit ?? 200;
  return {
    instanceId: inst.id, ...updBrief(u), refreshError: u.refreshError ?? null,
    security: all.filter((p) => p.security).map(pkgBrief).slice(0, limit),
    other: args.securityOnly ? [] : all.filter((p) => !p.security).map(pkgBrief).slice(0, limit),
    truncated: list.length > limit,
  };
});

// Au-delà, l'installation continue sur l'hôte et l'outil répond « running » (marge sous le `timeoutSec` du manifeste).
const WAIT_MS = 600_000;

const applyWith = (scope) => (args, ctx) => guard(async () => {
  if (args.confirm !== true) throw Object.assign(new Error('x'), { code: 'CONFIRM_REQUIRED' });
  const inst = ctx.instance;
  const cfg = cfgOf(ctx);
  const st = stateOf(inst.id);
  if (!st.updates) await U.checkUpdates(ctx, inst, cfg, { refresh: cfg.autoRefreshUpdates });
  const started = U.startApply(ctx, inst, cfg, { scope, user: 'mcp' });
  let timer;
  const wait = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ctx.mcpWaitMs ?? WAIT_MS);
    ctx.signal?.addEventListener?.('abort', () => resolve(null), { once: true });
  });
  const r = await Promise.race([started.done, wait]).finally(() => clearTimeout(timer));
  const result = r ? (r.ok ? 'ok' : (r.error ?? `exit:${r.code}`)) : 'running';
  await audit(ctx, inst, 'updates-apply', `${scope}:${started.packages}`, result, 'mcp');
  return r ? { instanceId: inst.id, ...r } : { instanceId: inst.id, runId: started.runId, status: 'running', packages: started.packages, note: 'Installation continues on the host. Follow it with linux_host_monitor_get_update_run.' };
});

export const applySecurityUpdates = applyWith('security');
export const applyAllUpdates = applyWith('all');

// Test à blanc avant approbation (convention `<handler>Precheck`) : audit déjà en cache ou en base, aucune commande sur l'hôte.
const precheckWith = (scope) => async (_args, ctx) => {
  if (stateOf(ctx.instance.id).pkgBusy) return null;
  const message = U.knownNothingToDo(await loadUpdates(ctx, ctx.instance.id), scope);
  return message ? { nothingToDo: true, message } : null;
};
export const applySecurityUpdatesPrecheck = precheckWith('security');
export const applyAllUpdatesPrecheck = precheckWith('all');

export const manageService = (args, ctx) => guard(async () => {
  const cfg = cfgOf(ctx);
  if (args.action === 'status') return { instanceId: ctx.instance.id, ...(await A.serviceStatus(ctx, cfg, args.serviceName)) };
  if (args.action === 'logs') {
    const l = await A.serviceLogs(ctx, cfg, args.serviceName, args.lines ?? 50);
    return { instanceId: ctx.instance.id, unit: l.unit, lines: l.lines, text: l.text.slice(-20_000) };
  }
  if (args.action !== 'restart') throw Object.assign(new Error('x'), { code: 'invalid_action' });
  try {
    const r = await A.serviceAction(ctx, cfg, args.serviceName, 'restart');
    await audit(ctx, ctx.instance, 'service', `${args.serviceName}:restart`, 'ok', 'mcp');
    return { instanceId: ctx.instance.id, ...r };
  } catch (e) { await audit(ctx, ctx.instance, 'service', `${args.serviceName}:restart`, e.code ?? 'error', 'mcp'); throw e; }
});

/** Processus de l'hôte (ps), triés par CPU ou mémoire. Lecture seule. */
export const listProcesses = (args, ctx) => guard(async () => {
  const list = await A.topProcesses(ctx, cfgOf(ctx), { sort: args.sort ?? 'cpu', limit: args.limit ?? 20 });
  return { instanceId: ctx.instance.id, sort: args.sort ?? 'cpu', count: list.length, processes: list };
});

/** Envoie TERM/KILL à un processus (sshd/systemd/init protégés), audité. */
export const signalProcess = (args, ctx) => guard(async () => {
  if (args.confirm !== true) throw Object.assign(new Error('x'), { code: 'CONFIRM_REQUIRED' });
  const inst = ctx.instance;
  const target = `${args.pid}:${args.signal ?? 'TERM'}`;
  try {
    const r = await A.signalProcess(ctx, cfgOf(ctx), args.pid, args.signal ?? 'TERM');
    await audit(ctx, inst, 'signal', target, 'ok', 'mcp');
    return { instanceId: inst.id, ...r };
  } catch (e) { await audit(ctx, inst, 'signal', target, e.code ?? 'error', 'mcp'); throw e; }
});

/** Même confirmation que la route HTTP : le nom d'hôte (ou le nom de l'instance) doit être fourni à l'identique. */
export const rebootHost = (args, ctx) => guard(async () => {
  const inst = ctx.instance;
  try {
    const snap = await loadLatest(ctx, inst.id);
    const expected = [snap?.hostname, inst.config?.instanceName, inst.name].filter(Boolean);
    if (!expected.includes(args.confirmHostname)) throw Object.assign(new Error('x'), { code: 'FORBIDDEN' });
    const r = await A.rebootHost(ctx, cfgOf(ctx));
    await audit(ctx, inst, 'reboot', 'host', 'ok', 'mcp');
    return { instanceId: inst.id, ...r };
  } catch (e) { await audit(ctx, inst, 'reboot', 'host', e.code ?? 'error', 'mcp'); throw e; }
});

export const poweroffHost = (args, ctx) => guard(async () => {
  const inst = ctx.instance;
  try {
    const snap = await loadLatest(ctx, inst.id);
    const expected = [snap?.hostname, inst.config?.instanceName, inst.name].filter(Boolean);
    if (!expected.includes(args.confirmHostname)) throw Object.assign(new Error('x'), { code: 'FORBIDDEN' });
    const r = await A.poweroffHost(ctx, cfgOf(ctx));
    await audit(ctx, inst, 'poweroff', 'host', 'ok', 'mcp');
    return { instanceId: inst.id, ...r };
  } catch (e) { await audit(ctx, inst, 'poweroff', 'host', e.code ?? 'error', 'mcp'); throw e; }
});

/** Faits de topologie (factsVersion 1) : l'hôte Linux (IP de connexion + MAC des interfaces si connues). Lecture seule. */
export const getTopologyFacts = (_a, ctx) => guard(async () => {
  const snap = (await loadLatest(ctx, ctx.instance.id)) ?? null;
  const ipv4 = (h) => (/^\d{1,3}(\.\d{1,3}){3}$/.test(String(h ?? '')) ? [String(h)] : []);
  const macs = (snap?.net ?? []).map((n) => n.mac).filter(Boolean);
  const ips = [...ipv4(ctx.instance.config?.host), ...(snap?.net ?? []).flatMap((n) => [n.ip, ...(n.ips ?? [])]).filter(Boolean).flatMap(ipv4)];
  return { factsVersion: 1, priority: 60, ts: Date.now(), devices: [{ key: 'self', role: 'server', name: snap?.hostname || ctx.instance.name, macs, ips: [...new Set(ips)], status: snap?.status === 'down' ? 'down' : snap?.status === 'degraded' ? 'degraded' : snap ? 'up' : 'unknown' }] };
});

/** Faits de sécurité (securityFacts v1) lus par le module Bouclier. Lecture seule. Aucune collecte : dernières données connues. */
export const getSecurityFacts = (_a, ctx) => guard(async () => {
  const snap = (await loadLatest(ctx, ctx.instance.id)) ?? null;
  const updates = (await loadUpdates(ctx, ctx.instance.id)) ?? null;
  // Jamais collecté : la source est « indisponible », pas « sans risque ».
  if (!snap && !updates) throw Object.assign(new Error('x'), { code: 'UNAVAILABLE' });
  const ipv4 = (h) => (/^\d{1,3}(\.\d{1,3}){3}$/.test(String(h ?? '')) ? [String(h)] : []);
  const ips = [...ipv4(ctx.instance.config?.host), ...(snap?.net ?? []).flatMap((n) => [n.ip, ...(n.ips ?? [])]).flatMap(ipv4)];
  const weaknesses = [];
  if (updates?.security > 0) weaknesses.push({ kind: 'updates.security', host: 'self', data: { count: updates.security } });
  else if (updates && !updates.securityKnown && updates.total > 0) weaknesses.push({ kind: 'updates.pending', host: 'self', data: { count: updates.total } });
  if (snap?.rebootRequired === true) weaknesses.push({ kind: 'reboot.required', host: 'self' });
  return { factsVersion: 1, ts: Date.now(), hosts: [{ key: 'self', name: snap?.hostname || ctx.instance.name, ips: [...new Set(ips)] }], weaknesses };
});
