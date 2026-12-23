// État en mémoire (scan en cours) + persistance best-effort (ctx.db). Le diff de dérive est pur : diffHost().
import { lookupVendor } from './oui.js';
const running = new Map(); // instanceId → { scanId, startedAt, percent, hostsFound, trigger }
const lastRun = new Map(); // instanceId → timestamp du dernier scan terminé/lancé (espacement du job)
export const getRunning = (id) => running.get(id) ?? null;
export const setRunning = (id, v) => (v ? running.set(id, v) : running.delete(id));
export const getLastRun = (id) => lastRun.get(id) ?? 0;
export const setLastRun = (id, t) => lastRun.set(id, t);
export const forget = (id) => { running.delete(id); lastRun.delete(id); };

const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };
const RETENTION = { changes: 90, scans: 30, actions: 30 };
let lastPurge = 0;
let indexed = false;

export async function ensureIndexes(ctx) {
  if (indexed) return;
  indexed = true;
  try {
    const hosts = ctx.db?.collection('hosts');
    await hosts?.createIndex?.({ instanceId: 1, ip: 1 }, { unique: true });
    await hosts?.createIndex?.({ instanceId: 1, status: 1 });
    await ctx.db?.collection('changes')?.createIndex?.({ instanceId: 1, at: -1 });
  } catch { indexed = false; /* base indisponible : réessayé au prochain scan */ }
}

export async function purgeOld(ctx) {
  if (Date.now() - lastPurge < 3_600_000) return;
  lastPurge = Date.now();
  try {
    for (const [name, days] of Object.entries(RETENTION)) {
      const field = name === 'changes' ? 'at' : name === 'scans' ? 'startedAt' : 'ts';
      await ctx.db?.collection(name)?.deleteMany({ [field]: { $lt: new Date(Date.now() - days * 86_400_000) } });
    }
  } catch { /* best-effort */ }
}

export async function loadHosts(ctx, id, filter = {}) {
  try { return (await col(ctx, id, 'hosts')?.find(filter, { sort: { ipNum: 1 } }).toArray()) ?? []; } catch { return []; }
}
export async function loadHost(ctx, id, ip) {
  try { return (await col(ctx, id, 'hosts')?.findOne({ ip })) ?? null; } catch { return null; }
}
export async function loadChanges(ctx, id, { limit = 100, type, ip } = {}) {
  try {
    const f = {}; if (type) f.type = type; if (ip) f.ip = ip;
    return (await col(ctx, id, 'changes')?.find(f, { sort: { at: -1 }, limit }).toArray()) ?? [];
  } catch { return []; }
}
export async function loadScans(ctx, id, limit = 10) {
  try { return (await col(ctx, id, 'scans')?.find({}, { sort: { startedAt: -1 }, limit }).toArray()) ?? []; } catch { return []; }
}
export async function recordScan(ctx, id, doc) { try { await col(ctx, id, 'scans')?.insertOne(doc); } catch { /* best-effort */ } }
export async function recordChanges(ctx, id, list) { if (list.length) { try { await col(ctx, id, 'changes')?.insertMany(list); } catch { /* best-effort */ } } }
export async function audit(ctx, instance, action, target, result, userId) {
  try { await col(ctx, instance.id, 'actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target, result }); } catch { /* l'événement persisté sert d'audit */ }
  ctx.events.emit('network-scanner.action', { action, target, result, by: userId ?? null }, { instanceId: instance.id, severity: 'info', persist: true });
}

/** Champs édités par l'utilisateur : jamais écrasés par un scan. */
export async function patchHost(ctx, id, ip, { isTrusted, customLabel, notes }) {
  const $set = {};
  if (typeof isTrusted === 'boolean') $set.isTrusted = isTrusted;
  if (typeof customLabel === 'string') $set.customLabel = customLabel.slice(0, 80);
  if (typeof notes === 'string') $set.notes = notes.slice(0, 1000);
  if (!Object.keys($set).length) return null;
  const r = await col(ctx, id, 'hosts')?.updateOne({ ip }, { $set });
  return r?.matchedCount ? loadHost(ctx, id, ip) : null;
}

const portKey = (p) => `${p.port}/${p.protocol ?? 'tcp'}`;

/**
 * Diff pur entre l'ancien état d'un hôte (ou null) et le résultat d'un scan.
 * `seen` = résultat { alive, latencyMs, openPorts, hostname, macAddress, vendor }. `seen === null` = hôte absent du scan.
 * → { doc (champs scannés à $set), $setOnInsert, changes:[{type,ip,port?,detail}] }
 */
export function diffHost(prev, ip, seen, { now = new Date(), offlineAfterMisses = 2, baseline = false } = {}) {
  const changes = []; const add = (type, extra = {}) => { if (!baseline) changes.push({ type, ip, ...extra }); };
  if (!seen?.alive) {
    if (!prev) return { doc: null, changes };
    const missed = (prev.missedScans ?? 0) + 1;
    if (prev.status === 'online' && missed >= offlineAfterMisses) {
      add('host-offline');
      return { doc: { status: 'offline', missedScans: missed, lastScanAt: now }, changes };
    }
    return { doc: { missedScans: missed, lastScanAt: now }, changes };
  }
  const prevPorts = new Map((prev?.openPorts ?? []).map((p) => [portKey(p), p]));
  const openPorts = seen.openPorts.map((p) => {
    const old = prevPorts.get(portKey(p));
    return { ...p, firstSeenAt: old?.firstSeenAt ?? now, lastSeenAt: now };
  });
  if (!prev) add('host-discovered', { detail: { ports: openPorts.length } });
  else if (prev.status === 'offline') add('host-recovered');
  const nowKeys = new Set(openPorts.map(portKey));
  if (prev) for (const p of openPorts) if (!prevPorts.has(portKey(p))) add('port-opened', { port: p.port, detail: { service: p.detectedApp ?? p.serviceName, risk: p.riskLevel } });
  for (const [k, p] of prevPorts) if (!nowKeys.has(k) && prev?.status === 'online') add('port-closed', { port: p.port, detail: { service: p.detectedApp ?? p.serviceName } });
  for (const p of openPorts) {
    const old = prevPorts.get(portKey(p));
    if (old && old.detectedApp && p.detectedApp && old.detectedApp !== p.detectedApp) add('service-changed', { port: p.port, detail: { from: old.detectedApp, to: p.detectedApp } });
  }
  return {
    doc: {
      status: 'online', missedScans: 0, lastSeenAt: now, lastScanAt: now, latencyMs: seen.latencyMs ?? null, openPorts,
      hostname: seen.hostname ?? prev?.hostname ?? null, macAddress: seen.macAddress ?? prev?.macAddress ?? null, macReason: (seen.macAddress ?? prev?.macAddress) ? null : seen.macReason ?? null, vendor: seen.vendor ?? lookupVendor(seen.macAddress ?? prev?.macAddress).vendor ?? prev?.vendor ?? null, // recalculé à chaque scan : suit la base des fabricants
      services: seen.services ?? prev?.services ?? [],
      dhcp: seen.dhcp !== undefined ? seen.dhcp : prev?.dhcp ?? null,
    },
    isNew: !prev,
    changes,
  };
}

/** Persiste le résultat du diff. `setOnInsert` : firstSeenAt + champs utilisateur par défaut (jamais réécrits ensuite). */
export async function saveHost(ctx, id, ip, ipNum, doc, now) {
  if (!doc) return;
  try {
    await col(ctx, id, 'hosts')?.updateOne({ ip }, { $set: { ...doc, ip, ipNum }, $setOnInsert: { firstSeenAt: now, isTrusted: false, customLabel: '', notes: '' } }, { upsert: true });
  } catch { /* best-effort */ }
}

// ── Services ignorés (faux positifs, équipements invités) : clé `ip:port:targetModuleId`, par instance ──
export async function loadIgnored(ctx, id) {
  try { return new Set(((await col(ctx, id, 'ignored_services')?.find({}).toArray()) ?? []).map((d) => d.key)); } catch { return new Set(); }
}
export async function setIgnored(ctx, id, key, ignored, userId) {
  const c = col(ctx, id, 'ignored_services');
  if (!c) return;
  if (ignored) await c.updateOne({ key }, { $set: { key, ts: new Date(), user: userId ?? null } }, { upsert: true });
  else await c.deleteMany({ key });
}
