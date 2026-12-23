import { randomUUID } from 'node:crypto';
import { loadLeases, matchLease } from './leases.js';
import { resolveTargets, parseRanges, iterate, contains, ipToInt, countIntervals } from './ranges.js';
import { portsForProfile } from './ports.js';
import { fingerprintPort } from './fingerprint.js';
import { lookupVendor } from './oui.js';
import { nmapScan, nmapAvailableCached, nmapArpLookup } from './nmap.js';
import { describePort } from './signatures.js';
import { detectServices, createSemaphore, SERVICE_SIGNATURES } from './serviceFingerprinter.js';
import { macReasonFor } from './localnet.js';
import * as S from './state.js';

const EV = (t) => `network-scanner.${t}`;
const SENTINELS = [22, 80, 443, 445, 3389, 8006, 8080, 53, 139];
const baselined = new Set(); // instances ayant terminé un premier scan (repli si la base est indisponible)
export const clampInt = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), lo), hi) : d; };

/** Configuration d'instance validée → { ok, targets, ports, engine, … } ; erreurs = codes. */
export function planFromConfig(cfg, ctx) {
  const targets = resolveTargets(cfg, { allowPublic: ctx.connectors.net.allowPublic === true, allowLoopback: ctx.connectors.net.allowLoopback === true });
  const prof = portsForProfile(cfg.portProfile, cfg.customPorts);
  const errors = [...targets.errors, ...(prof.ok ? [] : [{ token: 'ports', code: prof.error }])];
  const engine = cfg.scanEngine === 'nmap-cli' ? 'nmap-cli' : 'native-tcp';
  return {
    ok: errors.length === 0, errors, targets, ports: prof.ports, engine,
    concurrency: clampInt(cfg.concurrency, 5, 250, 50), timeoutMs: clampInt(cfg.timeoutMs, 100, 5000, 800),
    offlineAfterMisses: clampInt(cfg.offlineAfterMisses, 1, 10, 2),
    alertOnNewHost: cfg.alertOnNewHost !== false, alertOnNewPort: cfg.alertOnNewPort !== false, alertOnRiskyPort: cfg.alertOnRiskyPort !== false,
  };
}

/** Identité + empreintes d'un hôte déjà jugé vivant. `open` = [{port, latencyMs, banner}] (ports ouverts connus). */
async function describeHost(ip, open, ctx, { timeoutMs, signal, macHint, vendorHint, svc }) {
  const { net } = ctx.connectors;
  let [hostname, mac, ports] = await Promise.all([
    net.reverse(ip, { timeoutMs: 1500 }).catch(() => null),
    macHint ? Promise.resolve(macHint) : net.arp(ip).catch(() => null),
    Promise.all(open.map((o) => fingerprintPort(ip, o.port, o, ctx.connectors, { timeoutMs: Math.max(timeoutMs, 1000), signal }).catch(() => ({ port: o.port, protocol: 'tcp', ...describePort(o.port), detectedApp: null, banner: null, webUrl: null })))),
  ]);
  let nmapVendor = null;
  // Repli : IP du segment local sans MAC dans la table du noyau → ARP ciblé via nmap s'il est installé.
  if (!mac && macReasonFor(ip) === 'unresolved' && (await nmapAvailableCached().catch(() => null))?.available) {
    const r = await nmapArpLookup(ip, { signal });
    if (r) { mac = r.mac; nmapVendor = r.vendor; }
  }
  const v = mac ? lookupVendor(mac) : { vendor: null };
  const services = svc?.installed?.size ? await detectServices(ip, open, ctx, { installed: svc.installed, scanned: svc.scanned, sem: svc.sem, signal, probeUnscanned: svc.probeUnscanned }).catch(() => []) : [];
  return { hostname, macAddress: mac ?? null, macReason: mac ? null : macReasonFor(ip), vendor: vendorHint || v.vendor || nmapVendor || null, openPorts: ports.map(compactPort), services: services.map(compactService) };
}

/** Champ stockés d'un port (jamais de corps de page ; texte déjà borné par sanitize). */
function compactPort(p) {
  return {
    port: p.port, protocol: 'tcp', serviceName: p.serviceName, category: p.category, detectedApp: p.detectedApp ?? null,
    banner: p.banner ?? p.title ?? null, webUrl: p.webUrl ?? null, riskLevel: p.riskLevel,
    ...(p.server ? { server: p.server } : {}),
  };
}

/** Champs stockés d'un service détecté (borné ; le préremplissage ne contient jamais de secret). */
const compactService = (x) => ({ port: x.port, scheme: x.scheme, app: x.app, version: x.version, category: x.category, targetModuleId: x.targetModuleId, confidence: x.confidence, suggestedName: x.suggestedName, prefill: x.prefill });

/** Ports TCP des signatures dont le module est installé (profil de scan « OlogicOS »). */
export const signaturePorts = (installed) => [...new Set(SERVICE_SIGNATURES.filter((s) => s.targetModuleId && installed.has(s.targetModuleId)).flatMap((s) => s.ports))].sort((a, b) => a - b);

/** Modules OlogicOS chargés (index cœur `ctx.instancesIndex`, permission `instances:read`) ; vide sans la permission. */
export const installedModuleIds = (ctx) => { try { return new Set((ctx.instancesIndex?.installedModules() ?? []).map((m) => m.moduleId)); } catch { return new Set(); } };

const sentinelsFor = (ports) => {
  const s = SENTINELS.filter((p) => ports.includes(p));
  return s.length ? s : ports.slice(0, 5);
};

/** Scanne un seul hôte (moteur natif). Ne lève pas : un hôte muet est `alive:false`. */
export async function scanHost(ip, plan, ctx, { signal } = {}) {
  const { net } = ctx.connectors;
  const { ports, timeoutMs, concurrency } = plan;
  const sent = sentinelsFor(ports);
  const t0 = Date.now();
  const [pg, probes] = await Promise.all([
    net.ping(ip, { timeoutMs }).catch(() => ({ alive: false })),
    Promise.all(sent.map((p) => net.tcpProbe(ip, p, { timeoutMs, readBanner: true, signal }).then((r) => ({ port: p, ...r })).catch(() => ({ port: p, state: 'filtered' })))),
  ]);
  const alive = pg.alive || probes.some((r) => r.state === 'open' || r.alive === true);
  if (!alive) return { ip, alive: false };
  const rest = ports.filter((p) => !sent.includes(p));
  const more = rest.length ? await net.scanPorts(ip, rest, { concurrency: Math.min(10, concurrency), timeoutMs, signal }) : [];
  const open = [...probes, ...more].filter((r) => r.state === 'open').sort((a, b) => a.port - b.port);
  const latencies = [pg.latencyMs, ...probes.filter((r) => r.state !== 'filtered').map((r) => r.latencyMs)].filter((x) => Number.isFinite(x) && x > 0);
  const latencyMs = latencies.length ? Math.min(...latencies) : Date.now() - t0;
  return { ip, alive: true, latencyMs, open };
}

/** File de travail bornée : `limit` tâches simultanées, interrompue par `signal`. */
async function pool(items, limit, fn, signal) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, async () => {
    while (i < items.length && !signal?.aborted) { const idx = i++; await fn(items[idx], idx); }
  }));
}

/**
 * Scan d'une instance. Un seul à la fois par instance (sinon `{ error: 'scan_in_progress' }`).
 * `onlyIp` : IP unique (doit appartenir aux plages) — met à jour cet hôte seulement.
 * Retourne { ok, scanId, status:'ok'|'degraded', hostsUp, openPorts, durationMs, baseline } | { ok:false, error }.
 */
export async function runScan(instance, ctx, { signal, trigger = 'schedule', onlyIp, scanId = randomUUID(), servicesProfile = 'full' } = {}) {
  const id = instance.id;
  if (S.getRunning(id)) return { ok: false, error: 'scan_in_progress' };
  const plan = planFromConfig(instance.config ?? {}, ctx);
  if (!plan.ok) return { ok: false, error: 'invalid_config', errors: plan.errors };
  if (onlyIp && (ipToInt(onlyIp) === null || !contains(plan.targets.intervals, ipToInt(onlyIp)))) return { ok: false, error: 'out_of_scope' };
  // Détection de services : profil « ologicos » = uniquement les ports des signatures de modules installés (rapide) ; « full » = profil de l'instance + signatures.
  const installed = installedModuleIds(ctx);
  if (servicesProfile === 'ologicos' && installed.size) plan.ports = signaturePorts(installed);
  const svc = { installed, sem: createSemaphore(), scanned: new Set(plan.ports), probeUnscanned: servicesProfile !== 'ologicos' };

  const startedAt = new Date();
  const run = { scanId, startedAt: startedAt.toISOString(), percent: 0, hostsFound: 0, trigger };
  S.setRunning(id, run);
  S.setLastRun(id, Date.now());
  await S.ensureIndexes(ctx);

  const emit = (t, payload, severity = 'info', persist = false) => ctx.events.emit(EV(t), payload, { instanceId: id, severity, ...(persist ? { persist: true } : {}) });
  let status = 'ok';
  try {
    const ips = onlyIp ? [onlyIp] : [...iterate(plan.targets.intervals)];
    const previous = new Map((await S.loadHosts(ctx, id)).map((h) => [h.ip, h]));
    const wasScanned = baselined.has(id) || (await S.loadScans(ctx, id, 1)).some((s) => s.status === 'ok' || s.status === 'degraded');
    const baseline = !wasScanned && !onlyIp;
    const diffOpts = { offlineAfterMisses: plan.offlineAfterMisses, baseline };
    let done = 0; let hostsUp = 0; let openCount = 0; let lastEmit = 0; let servicesFound = 0;
    const allChanges = []; const seenIps = new Set();
    const progress = (force = false) => {
      run.percent = ips.length ? Math.min(100, Math.floor((done / ips.length) * 100)) : 100; run.hostsFound = hostsUp;
      if (force || Date.now() - lastEmit >= 1000) { lastEmit = Date.now(); emit('scan-progress', { scanId, percent: run.percent, hostsFound: hostsUp, total: ips.length, scannedHosts: done, totalHosts: ips.length, servicesFound }); }
    };

    const leases = await loadLeases(instance, ctx, { signal });
    const macOnly = Boolean(instance.satelliteId); // site distant : mêmes IP possibles que chez le maître

    const handle = async (res) => {
      const now = new Date();
      const prev = previous.get(res.ip);
      let seen = null;
      if (res.alive) {
        const d = await describeHost(res.ip, res.open ?? [], ctx, { timeoutMs: plan.timeoutMs, signal, macHint: res.mac, vendorHint: res.vendor, svc });
        // Profil « ologicos » : sous-ensemble de ports ; les ports connus hors sous-ensemble sont conservés (pas de faux « port fermé »).
        if (servicesProfile === 'ologicos' && prev?.openPorts) d.openPorts = [...d.openPorts, ...prev.openPorts.filter((p) => !svc.scanned.has(p.port))];
        seen = { alive: true, latencyMs: res.latencyMs, ...d };
        seen.dhcp = matchLease(leases, { ip: res.ip, mac: d.macAddress ?? prev?.macAddress }, { macOnly });
        hostsUp++; openCount += d.openPorts.length; seenIps.add(res.ip);
        const known = new Set((prev?.services ?? []).map((x) => `${x.port}:${x.targetModuleId}`));
        for (const x of d.services) { servicesFound++; if (!known.has(`${x.port}:${x.targetModuleId}`)) emit('service-found', { ip: res.ip, port: x.port, app: x.app, version: x.version, module: x.targetModuleId }, 'info'); }
      }
      const { doc, changes } = S.diffHost(prev, res.ip, seen, { ...diffOpts, now });
      await S.saveHost(ctx, id, res.ip, ipToInt(res.ip), doc, now);
      for (const c of changes) allChanges.push({ ...c, at: now });
      if (seen && !prev) previous.set(res.ip, { ip: res.ip, status: 'online', openPorts: seen.openPorts, services: seen.services });
      announce(changes, seen, prev);
    };

    const announce = (changes, seen, prev) => {
      for (const c of changes) {
        const risky = (list) => list.filter((p) => p.riskLevel === 'high');
        if (c.type === 'host-discovered' && plan.alertOnNewHost) {
          // Appareil réservé dans un serveur DHCP : déjà connu de l'administrateur, simple information.
          const l = seen?.dhcp;
          emit('host-discovered', { ip: c.ip, hostname: l?.name ?? seen?.hostname ?? null, vendor: seen?.vendor ?? null, ports: seen?.openPorts.map((p) => p.port) ?? [], dhcpType: l?.type ?? null, switchPort: l?.port ?? null, switchName: l?.device ?? null }, l?.type === 'reserved' ? 'info' : 'warning', true);
        }
        else if (c.type === 'port-opened' && plan.alertOnNewPort) emit('port-opened', { ip: c.ip, port: c.port, service: c.detail?.service ?? null, risk: c.detail?.risk ?? 'info' }, 'warning', true);
        else if (c.type === 'port-closed') emit('port-closed', { ip: c.ip, port: c.port }, 'info');
        else if (c.type === 'host-offline') emit('host-offline', { ip: c.ip }, 'info');
        else if (c.type === 'host-recovered') emit('host-recovered', { ip: c.ip }, 'info');
        if (plan.alertOnRiskyPort && (c.type === 'port-opened' || (c.type === 'host-discovered' && !prev))) {
          const list = c.type === 'port-opened' ? risky((seen?.openPorts ?? []).filter((p) => p.port === c.port)) : risky(seen?.openPorts ?? []);
          for (const p of list) emit('risky-port', { ip: c.ip, port: p.port, service: p.detectedApp ?? p.serviceName }, 'warning', true);
        }
      }
    };

    if (plan.engine === 'nmap-cli' && !onlyIp) {
      let found;
      try { found = await nmapScan(ips, plan.ports, { timeoutMs: plan.timeoutMs, signal, onChunk: (d) => { done = d; progress(); } }); }
      catch (e) { return fail(instance, ctx, run, e.code ?? 'nmap_failed', emit); }
      const byIp = new Map(found.map((h) => [h.ip, h]));
      const alive = found.map((h) => h.ip);
      await pool(alive, Math.max(1, Math.floor(plan.concurrency / 10)), (ip) => {
        const h = byIp.get(ip);
        return handle({ ip, alive: true, latencyMs: h.latencyMs, mac: h.mac, vendor: h.vendor, open: h.openPorts.map((p) => ({ port: p.port, state: 'open' })) });
      }, signal);
      if (!signal?.aborted) for (const ip of ips) if (!byIp.has(ip) && previous.has(ip)) await handle({ ip, alive: false });
      done = ips.length;
    } else {
      await pool(ips, Math.max(1, Math.floor(plan.concurrency / 10)), async (ip) => {
        const res = await scanHost(ip, plan, ctx, { signal });
        await handle(res);
        done++; progress();
      }, signal);
    }
    if (signal?.aborted) status = 'degraded';
    progress(true);

    await S.recordChanges(ctx, id, allChanges.map((c) => ({ ...c, scanId })));
    const endedAt = new Date();
    const durationMs = endedAt - startedAt;
    await S.recordScan(ctx, id, { scanId, startedAt, endedAt, durationMs, hostsUp, openPorts: openCount, status, trigger, targets: ips.length });
    if (status === 'ok' && !onlyIp) baselined.add(id);
    await S.purgeOld(ctx);
    emit('scan-complete', { scanId, hostsUp, openPorts: openCount, servicesFound, durationMs, baseline, status, changes: allChanges.length }, 'info');
    return { ok: true, scanId, status, hostsUp, openPorts: openCount, servicesFound, durationMs, baseline, changes: allChanges.length };
  } catch (e) {
    return fail(instance, ctx, run, e.code ?? 'error', emit);
  } finally {
    S.setRunning(id, null);
  }
}

function fail(instance, ctx, run, code, emit) {
  emit('scan-complete', { scanId: run.scanId, status: 'failed', error: code }, 'warning');
  return { ok: false, error: code };
}

/** Scan ad hoc d'une cible unique : aucune persistance, aucune instance. Retourne l'hôte décrit (ou alive:false). */
export async function scanAdhoc(ctx, { host, ports, timeoutMs = 800, signal }) {
  const ip = await ctx.connectors.net.resolve(host); // INVALID_TARGET si interdit
  const plan = { ports, timeoutMs, concurrency: 50 };
  const res = await scanHost(ip, plan, ctx, { signal });
  if (!res.alive) return { ip, alive: false, openPorts: [] };
  const d = await describeHost(ip, res.open, ctx, { timeoutMs, signal });
  return { ip, alive: true, latencyMs: res.latencyMs, ...d };
}

export { countIntervals };

const MAX_SCAN_MS = 30 * 60_000;
/**
 * Lance un scan en arrière-plan (les scans de plage dépassent le délai d'un job/outil MCP) et rend la main.
 * Erreurs synchrones : invalid_config | out_of_scope | scan_in_progress. Une IP unique est attendue (court).
 */
export async function startScan(instance, ctx, { trigger, onlyIp, signal, servicesProfile } = {}) {
  if (S.getRunning(instance.id)) return { ok: false, error: 'scan_in_progress' };
  const plan = planFromConfig(instance.config ?? {}, ctx);
  if (!plan.ok) return { ok: false, error: 'invalid_config', errors: plan.errors };
  if (onlyIp && (ipToInt(onlyIp) === null || !contains(plan.targets.intervals, ipToInt(onlyIp)))) return { ok: false, error: 'out_of_scope' };
  const scanId = randomUUID();
  if (onlyIp) return runScan(instance, ctx, { trigger, onlyIp, scanId, signal, servicesProfile });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), MAX_SCAN_MS); timer.unref?.();
  runScan(instance, ctx, { trigger, scanId, signal: ac.signal, servicesProfile }).catch(() => {}).finally(() => clearTimeout(timer));
  return { ok: true, started: true, scanId, targets: plan.targets.count };
}

/**
 * Restreint une instance à un sous-réseau `cidr` (CIDR ou plage) qui doit être entièrement inclus dans ses plages.
 * → { ok:true, instance } (copie : la configuration enregistrée n'est jamais modifiée) | { ok:false, error }.
 */
export function scopeInstance(instance, ctx, cidr) {
  const plan = planFromConfig(instance.config ?? {}, ctx);
  if (!plan.ok) return { ok: false, error: 'invalid_config' };
  const sub = resolveTargets({ ipRanges: String(cidr ?? '') }, { allowPublic: ctx.connectors.net.allowPublic === true, allowLoopback: ctx.connectors.net.allowLoopback === true });
  if (sub.errors.length || !sub.intervals.length) return { ok: false, error: 'invalid_input' };
  const parent = parseRanges(instance.config?.ipRanges, { allowPublic: ctx.connectors.net.allowPublic === true, allowLoopback: ctx.connectors.net.allowLoopback === true }).intervals;
  if (!sub.intervals.every(([a, b]) => parent.some(([x, y]) => a >= x && b <= y))) return { ok: false, error: 'out_of_scope' };
  return { ok: true, instance: { ...instance, config: { ...instance.config, ipRanges: String(cidr), excludedIps: instance.config?.excludedIps } } };
}
