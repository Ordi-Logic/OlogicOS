// Collecte d'un hôte Windows : sections PowerShell → snapshot normalisé → événements aux transitions → échantillon.
import * as winrm from './winrmTransport.js';
import * as ssh from './sshTransport.js';
import { SECTIONS } from './telemetryScript.js';
import { normConfig, WinError } from './validate.js';
import { stateOf, loadLatest, pushSample, persist } from './state.js';

export const transportOf = (cfg) => (cfg.transport === 'ssh' ? ssh : winrm);
export const runSections = (ctx, cfg, sections, opts) => transportOf(cfg).runSections(ctx, cfg, sections, opts);

const FAIL_BEFORE_DOWN = 3;
const DEFAULTS = { cpu: 90, memory: 90, diskFree: 15 };
// Hystérésis : une valeur qui oscille autour du seuil ne doit pas ouvrir/fermer l'alerte à chaque cycle.
const HYSTERESIS = { cpu: 5, memory: 3, diskFree: 1 };

/** Services « Auto » qui s'arrêtent d'eux-mêmes en fonctionnement normal (déclenchés ou ponctuels). */
const NORMALLY_STOPPED = /^(sppsvc|edgeupdate|gupdate|GoogleUpdater.*|MapsBroker|RemoteRegistry|TrustedInstaller|tiledatamodelsvc|CDPSvc|WbioSrvc|ShellHWDetection|BITS|wuauserv|UsoSvc|DoSvc|SysMain|gpsvc|MicrosoftEdgeElevationService|OneSyncSvc(_.*)?|CDPUserSvc(_.*)?|clr_optimization_.*)$/i;

export function parseJson(text) {
  const t = String(text ?? '').trim();
  if (!t) return [];
  let v;
  try { v = JSON.parse(t); } catch { throw new WinError('PROTOCOL'); }
  return v === null ? [] : Array.isArray(v) ? v : [v];
}

/** Date PowerShell 5.1 (`/Date(ms)/`, éventuellement enveloppée dans { value }) ou ISO → ms epoch. */
export function parseDate(v) {
  const raw = v && typeof v === 'object' ? v.value : v;
  if (typeof raw !== 'string') return null;
  const m = /\/Date\((-?\d+)/.exec(raw);
  const n = m ? Number(m[1]) : Date.parse(raw);
  return Number.isFinite(n) ? n : null;
}

const round1 = (n) => Math.round(n * 10) / 10;
const numOr = (v, d = null) => { const n = Number(v); return v !== null && v !== undefined && v !== '' && Number.isFinite(n) ? n : d; };
const text = (v, max = 256) => (v === null || v === undefined ? null : String(v).slice(0, max));

export function buildSnapshot(sec, cfg, now) {
  const failed = [];
  const rows = (key) => {
    try {
      const r = parseJson(sec[key]?.text);
      if (!r.length && sec[key]?.errors?.some((e) => !/NoMatchingEventsFound/i.test(e))) failed.push(key);
      return r;
    } catch { failed.push(key); return []; }
  };
  const os = rows('os')[0];
  if (!os) throw new WinError(sec.os?.errors?.some((e) => /CommandNotFound|AccessDenied|Unauthorized/i.test(e)) ? 'COLLECT_DENIED' : 'PROTOCOL');
  const cs = rows('computer')[0] ?? {};
  const loads = rows('cpu').map((c) => numOr(c.LoadPercentage)).filter((n) => n !== null);
  const logical = numOr(cs.NumberOfLogicalProcessors);
  const totalKb = numOr(os.TotalVisibleMemorySize, 0); const freeKb = numOr(os.FreePhysicalMemory, 0);
  const boot = parseDate(os.LastBootUpTime); const remoteNow = parseDate(os.LocalDateTime) ?? now;

  const disks = rows('disks').filter((d) => numOr(d.Size, 0) > 0).map((d) => {
    const size = Number(d.Size); const free = numOr(d.FreeSpace, 0);
    return { drive: text(d.DeviceID, 16), label: text(d.VolumeName, 128) || null, sizeGb: round1(size / 2 ** 30), freeGb: round1(free / 2 ** 30), usedPct: round1(((size - free) / size) * 100), freePct: round1((free / size) * 100) };
  }).sort((a, b) => a.drive.localeCompare(b.drive));

  const net = rows('net').map((n) => ({
    name: text(n.Description), mac: text(n.MACAddress, 32),
    ipv4: [].concat(n.IPAddress ?? []).map(String).filter((ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)),
  }));

  const services = rows('services').map((s) => ({ name: text(s.Name), displayName: text(s.DisplayName), state: text(s.State, 32), startMode: text(s.StartMode, 32), account: text(s.StartName) }));
  const byName = new Map(services.map((s) => [s.name?.toLowerCase(), s]));
  const monitored = cfg.monitoredServices.map((name) => byName.get(name.toLowerCase()) ?? { name, displayName: null, state: null, startMode: null, account: null });
  const stoppedAuto = services.filter((s) => s.startMode === 'Auto' && s.state === 'Stopped');

  const events = [...rows('eventsSystem'), ...rows('eventsApplication')]
    .map((e) => ({ time: parseDate(e.TimeCreated), log: text(e.LogName, 64), provider: text(e.ProviderName), id: numOr(e.Id), level: numOr(e.Level), recordId: numOr(e.RecordId), message: text(e.Message, 300) }))
    .sort((a, b) => (b.time ?? 0) - (a.time ?? 0)).slice(0, 15)
    .map((e) => ({ ...e, time: e.time === null ? null : new Date(e.time).toISOString() }));

  const processes = rows('processes').filter((p) => !['_Total', 'Idle'].includes(p.Name))
    .map((p) => ({ name: text(p.Name, 128), pid: numOr(p.IDProcess), cpuPct: round1(Math.min(100, numOr(p.PercentProcessorTime, 0) / (logical || 1))), memoryMb: Math.round(numOr(p.WorkingSetPrivate, 0) / 2 ** 20) }))
    .sort((a, b) => b.cpuPct - a.cpuPct || b.memoryMb - a.memoryMb).slice(0, 5);

  // Clé absente = erreur PathNotFound ; clé présente = aucune erreur (même sans valeur, donc sans sortie).
  const keyExists = (k) => !!sec[k] && sec[k].errors.length === 0;
  const rebootReasons = [];
  if (keyExists('rebootCbs')) rebootReasons.push('servicing');
  if (keyExists('rebootWu')) rebootReasons.push('windowsUpdate');
  try {
    if (parseJson(sec.rebootRename?.text).some((r) => [].concat(r.PendingFileRenameOperations ?? []).some((x) => String(x).trim()))) rebootReasons.push('fileRename');
  } catch { /* valeur illisible : pas de signal */ }

  return {
    ts: new Date(now).toISOString(), status: 'ok', transport: cfg.transport,
    hostname: text(os.CSName), domain: text(cs.Domain),
    os: { name: text(os.Caption)?.trim() ?? null, version: text(os.Version, 64), build: text(os.BuildNumber, 32), arch: text(os.OSArchitecture, 32) },
    uptimeSec: boot === null ? null : Math.max(0, Math.round((remoteNow - boot) / 1000)),
    lastBoot: boot === null ? null : new Date(boot).toISOString(),
    rebootPending: rebootReasons.length > 0, rebootReasons,
    cpu: { usagePct: loads.length ? round1(loads.reduce((a, b) => a + b, 0) / loads.length) : null, logical },
    memory: { totalMb: Math.round(totalKb / 1024), freeMb: Math.round(freeKb / 1024), usedPct: totalKb > 0 ? round1(((totalKb - freeKb) / totalKb) * 100) : null },
    disks, net, services, monitored, stoppedAuto: stoppedAuto.map((s) => s.name), events, processes, partial: failed,
  };
}

/** Services en alerte : surveillés explicitement et non démarrés, plus les « Auto » arrêtés si l'option est active. */
export function servicesInAlert(snap, cfg) {
  const out = new Set(snap.monitored.filter((s) => s.state === 'Stopped').map((s) => s.name));
  if (cfg.alertOnAllAutoServices) for (const n of snap.stoppedAuto) if (!NORMALLY_STOPPED.test(n)) out.add(n);
  return out;
}

async function thresholds(ctx, id) {
  const get = async (key, d) => (await Promise.resolve(ctx.getInstanceAlertThreshold?.(id, key)).catch(() => null)) ?? d;
  return { cpu: await get('windows.cpu.high', DEFAULTS.cpu), memory: await get('windows.memory.high', DEFAULTS.memory), diskFree: await get('windows.disk.low', DEFAULTS.diskFree) };
}

const emptyAlerts = () => ({ down: false, cpu: false, memory: false, disks: [], services: [], reboot: false, events: null });

export function transitions(snap, cfg, st, th, emit) {
  const a = st.alerts;
  if (a.down) { emit('windows.host.online', {}, 'info'); a.down = false; }

  const gauge = (key, value, limit, event) => {
    if (value === null) return;
    if (!a[key] && value >= limit) { a[key] = true; emit(`windows.${event}.high`, { value, threshold: limit }, 'warning'); }
    else if (a[key] && value < limit - HYSTERESIS[key]) { a[key] = false; emit(`windows.${event}.recovered`, { value }, 'info'); }
  };
  gauge('cpu', snap.cpu.usagePct, th.cpu, 'cpu');
  gauge('memory', snap.memory.usedPct, th.memory, 'memory');

  if (!snap.partial.includes('disks')) {
    const low = new Set(a.disks);
    for (const d of snap.disks) {
      if (!low.has(d.drive) && d.freePct < th.diskFree) { low.add(d.drive); emit('windows.disk.low', { entity: { id: d.drive }, drive: d.drive, freePct: d.freePct, threshold: th.diskFree }, 'warning'); }
      else if (low.has(d.drive) && d.freePct >= th.diskFree + HYSTERESIS.diskFree) { low.delete(d.drive); emit('windows.disk.recovered', { entity: { id: d.drive }, drive: d.drive, freePct: d.freePct }, 'info'); }
    }
    a.disks = [...low];
  }

  if (!snap.partial.includes('services') && snap.services.length) {
    const now = servicesInAlert(snap, cfg); const before = new Set(a.services);
    for (const n of now) if (!before.has(n)) emit('windows.service.stopped', { entity: { id: n }, service: n }, 'critical');
    for (const n of before) if (!now.has(n)) emit('windows.service.recovered', { entity: { id: n }, service: n }, 'info');
    a.services = [...now];
  }

  if (!snap.partial.some((k) => k.startsWith('events'))) {
    const last = { ...(a.events ?? {}) };
    for (const e of snap.events) if (e.recordId !== null) last[e.log] = Math.max(last[e.log] ?? 0, e.recordId);
    if (a.events) { // premier cycle = référence : l'historique déjà présent n'est pas une nouvelle alerte
      const fresh = snap.events.filter((e) => e.level === 1 && e.recordId !== null && e.recordId > (a.events[e.log] ?? 0));
      // Le texte du message reste hors du bus : il peut contenir des données de l'hôte.
      if (fresh.length) emit('windows.eventlog.critical', { entity: { id: `${fresh[0].log}:${fresh[0].provider}:${fresh[0].id}` }, log: fresh[0].log, provider: fresh[0].provider, eventId: fresh[0].id, count: fresh.length }, 'warning');
    }
    a.events = last;
  }

  if (snap.rebootPending && !a.reboot) { a.reboot = true; emit('windows.reboot.pending', { reasons: snap.rebootReasons }, 'info'); }
  else if (!snap.rebootPending && a.reboot) { a.reboot = false; emit('windows.reboot.cleared', {}, 'info'); }
}

const emitter = (ctx, id) => (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: id, severity, persist: true });
const live = (ctx, id, payload) => ctx.events.emit('windows.metrics', payload, { instanceId: id, severity: 'info' });

async function fail(instance, ctx, st, code, now) {
  st.failures += 1;
  const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
  st.snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code };
  live(ctx, instance.id, { status, error: code, ts: st.snapshot.ts });
  if (status === 'down' && !st.alerts.down) {
    st.alerts.down = true;
    emitter(ctx, instance.id)('windows.host.offline', { error: code }, 'critical');
  }
  await persist(ctx, instance.id, null);
  return { status };
}

async function go(instance, ctx, st, now, signal) {
  st.lastAt = now;
  await loadLatest(ctx, instance.id);
  st.alerts ??= emptyAlerts();
  let cfg; let snap;
  try {
    cfg = normConfig(instance.config);
    const sec = await runSections(ctx, cfg, SECTIONS, { timeoutMs: 60_000, signal });
    if (signal?.aborted) return { status: 'unknown' };
    snap = buildSnapshot(sec, cfg, now);
  } catch (e) {
    if (signal?.aborted) return { status: 'unknown' };
    return fail(instance, ctx, st, e.code ?? 'CONNECT', now);
  }
  st.failures = 0;
  const th = await thresholds(ctx, instance.id);
  transitions(snap, cfg, st, th, emitter(ctx, instance.id));
  const a = st.alerts;
  snap.alertServices = a.services;
  if (a.cpu || a.memory || a.disks.length || a.services.length) snap.status = 'degraded';
  st.snapshot = snap;
  const sample = { ts: snap.ts, cpu: snap.cpu.usagePct, memory: snap.memory.usedPct, disks: snap.disks.map((d) => ({ drive: d.drive, usedPct: d.usedPct })) };
  pushSample(instance.id, sample);
  await persist(ctx, instance.id, sample);
  live(ctx, instance.id, { status: snap.status, ts: snap.ts });
  return { status: snap.status };
}

export function collect(instance, ctx, { signal, force = false, now = Date.now() } = {}) {
  const st = stateOf(instance.id);
  if (st.running) return st.running;
  let pollMs = 60_000;
  try { pollMs = normConfig(instance.config).pollMs; } catch { /* signalé par go() */ }
  if (!force && st.lastAt && now - st.lastAt < pollMs - 1000) return Promise.resolve({ status: 'unknown' });
  st.running = go(instance, ctx, st, now, signal).finally(() => { st.running = null; });
  return st.running;
}
