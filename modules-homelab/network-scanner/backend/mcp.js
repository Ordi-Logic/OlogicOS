// ctx.instance est résolu et autorisé par le cœur. Erreurs = codes, jamais de texte brut.
import * as S from './state.js';
import * as V from './validate.js';
import { startScan, scopeInstance } from './scanner.js';
import { loadServices } from './services.js';
import { ipToInt, resolveTargets, contains } from './ranges.js';
import { viewHost, viewChange, filterHosts, findByService } from './view.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const clamp = (v, d, max) => Math.min(Math.max(Number(v) || d, 1), max);

export const listHosts = (args, ctx) => guard(async () => {
  const all = await S.loadHosts(ctx, ctx.instance.id);
  const hosts = filterHosts(all, { status: args.status, untrustedOnly: args.untrustedOnly === true });
  const limit = clamp(args.limit, 100, 200);
  return { instanceId: ctx.instance.id, name: ctx.instance.name, total: hosts.length, truncated: hosts.length > limit, hosts: hosts.slice(0, limit).map(viewHost) };
});

export const getHostDetails = (args, ctx) => guard(async () => {
  V.ip(args.ip);
  const h = await S.loadHost(ctx, ctx.instance.id, args.ip);
  if (!h) throw Object.assign(new Error('not_found'), { code: 'not_found' });
  return { instanceId: ctx.instance.id, host: viewHost(h), changes: (await S.loadChanges(ctx, ctx.instance.id, { ip: h.ip, limit: 20 })).map(viewChange) };
});

export const findService = (args, ctx) => guard(async () => {
  const port = args.port === undefined ? undefined : Number(args.port);
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  const service = typeof args.service === 'string' ? args.service.slice(0, 64) : undefined;
  if (!port && !service) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  // Par défaut : l'instance passée. `allInstances` = lecture seule inter-plages (collection du module, jamais d'autre module).
  let hosts;
  if (args.allInstances === true) {
    try { hosts = (await ctx.db.collection('hosts').find({ status: 'online' }, { limit: 5000 }).toArray()); } catch { hosts = []; }
  } else hosts = await S.loadHosts(ctx, ctx.instance.id);
  const found = findByService(hosts, { port, service });
  return { query: { port: port ?? null, service: service ?? null, allInstances: args.allInstances === true }, count: found.length, hosts: found.slice(0, 200) };
});

export const triggerScan = (args, ctx) => guard(async () => {
  const onlyIp = args.targetIp === undefined ? undefined : V.ip(args.targetIp);
  const r = await startScan(ctx.instance, ctx, { trigger: 'mcp', onlyIp, signal: ctx.signal });
  await S.audit(ctx, ctx.instance, 'mcp.scan', onlyIp ?? 'range', r.ok ? 'ok' : r.error);
  if (!r.ok) throw Object.assign(new Error(r.error), { code: r.error });
  return onlyIp ? { instanceId: ctx.instance.id, targetIp: onlyIp, hostsUp: r.hostsUp, openPorts: r.openPorts } : { instanceId: ctx.instance.id, started: true, scanId: r.scanId, targets: r.targets };
});

/** Faits de topologie (factsVersion 1) : hôtes découverts de l'instance (priorité basse : les modules dédiés l'emportent). Lecture seule. */
export const getTopologyFacts = (_a, ctx) => guard(async () => {
  const hosts = (await S.loadHosts(ctx, ctx.instance.id)).filter((h) => h.status === 'online' || h.status === 'up').slice(0, 2000);
  return {
    factsVersion: 1, priority: 10, ts: Date.now(),
    devices: hosts.map((h) => ({ key: `host:${h.ip}`, role: 'endpoint', name: h.customLabel || h.hostname || h.ip, macs: h.macAddress ? [h.macAddress] : [], ips: [h.ip], status: 'up', meta: { vendor: h.vendor ?? null } })),
  };
});

const WAIT_MS = 25_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sumService = (s) => ({ ip: s.ip, hostname: s.hostname, port: s.port, app: s.app, version: s.version, recommendedModule: s.targetModuleId, status: s.status, managedBy: s.managedBy?.name ?? null, suggestedName: s.suggestedName });

/** Lance un scan « services OlogicOS » (profil rapide) sur le segment (ou un sous-réseau inclus) et attend jusqu'à ~25 s. Ne crée jamais d'instance. */
export const discoverServices = (args, ctx) => guard(async () => {
  let inst = ctx.instance; let range = null;
  if (args.cidr !== undefined) {
    const sc = scopeInstance(ctx.instance, ctx, args.cidr);
    if (!sc.ok) throw Object.assign(new Error(sc.error), { code: sc.error });
    inst = sc.instance; range = resolveTargets({ ipRanges: String(args.cidr) }, { allowPublic: ctx.connectors.net.allowPublic === true, allowLoopback: ctx.connectors.net.allowLoopback === true }).intervals;
  }
  const r = await startScan(inst, ctx, { trigger: 'mcp', signal: ctx.signal, servicesProfile: 'ologicos' });
  if (!r.ok && r.error !== 'scan_in_progress') throw Object.assign(new Error(r.error), { code: r.error });
  if (r.ok) await S.audit(ctx, ctx.instance, 'mcp.discover', args.cidr ?? 'range', 'ok');
  const t0 = Date.now();
  await sleep(200);
  while (S.getRunning(ctx.instance.id) && Date.now() - t0 < WAIT_MS && !ctx.signal?.aborted) await sleep(500);
  const partial = !!S.getRunning(ctx.instance.id);
  let list = await loadServices(ctx, ctx.instance.id);
  if (range) list = list.filter((x) => contains(range, ipToInt(x.ip)));
  if (args.onlyUnmanaged === true) list = list.filter((x) => x.status === 'unmanaged');
  return { instanceId: ctx.instance.id, partial, total: list.length, services: list.slice(0, 200).map(sumService) };
});

export const listServices = (args, ctx) => guard(async () => {
  const list = await loadServices(ctx, ctx.instance.id, { status: args.status, module: typeof args.module === 'string' ? args.module.slice(0, 64) : undefined });
  return { instanceId: ctx.instance.id, total: list.length, services: list.slice(0, 200).map((x) => ({ ...sumService(x), category: x.category })) };
});
