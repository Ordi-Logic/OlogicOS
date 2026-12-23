// Collecte de télémétrie : UNE session SSH par cycle, script sh POSIX sans dépendance externe.
// Sections `@@nom` ; les débits (CPU, réseau, I/O) sont des deltas contre l'échantillon précédent (1er cycle : null).
import { run } from './remote.js';
import { serviceLogs } from './actions.js';
import { normConfig } from './validate.js';
import { stateOf, pushSample, persistSnapshot, loadLatest } from './state.js';

const EV = 'linux-host-monitor';
const FAIL_BEFORE_DOWN = 2;
export const DISK_HIGH_PCT = 85;
const SKIP_FS = new Set(['tmpfs', 'devtmpfs', 'overlay', 'squashfs', 'ramfs', 'efivarfs', 'proc', 'sysfs', 'cgroup', 'cgroup2', 'devpts', 'securityfs', 'debugfs', 'tracefs', 'fusectl', 'configfs', 'pstore', 'bpf', 'autofs', 'mqueue', 'hugetlbfs', 'binfmt_misc', 'nsfs', 'rpc_pipefs']);
const SKIP_MOUNT = /^\/(proc|sys|dev|run|snap)(\/|$)|^\/var\/lib\/(docker|containers|kubelet)\//;

export const SCRIPT = String.raw`
echo '@@host'; hostname 2>/dev/null || cat /proc/sys/kernel/hostname 2>/dev/null
echo '@@os'; cat /etc/os-release 2>/dev/null || cat /usr/lib/os-release 2>/dev/null
echo '@@uname'; uname -rm 2>/dev/null
echo '@@uptime'; cat /proc/uptime 2>/dev/null
echo '@@reboot'
if [ -f /var/run/reboot-required ]; then echo yes
elif [ -f /etc/arch-release ]; then if [ -d "/usr/lib/modules/$(uname -r)" ]; then echo no; else echo yes; fi
elif command -v needs-restarting >/dev/null 2>&1; then needs-restarting -r >/dev/null 2>&1; [ $? -eq 1 ] && echo yes || echo no
else echo no; fi
echo '@@stat'; head -1 /proc/stat 2>/dev/null
echo '@@cpuinfo'; grep -E '^(model name|Model|Hardware|processor)' /proc/cpuinfo 2>/dev/null
echo '@@load'; cat /proc/loadavg 2>/dev/null
echo '@@mem'; grep -E '^(MemTotal|MemAvailable|MemFree|Buffers|Cached|SwapTotal|SwapFree):' /proc/meminfo 2>/dev/null
echo '@@df'; df -PkT 2>/dev/null || df -Pk 2>/dev/null
echo '@@diskstats'; cat /proc/diskstats 2>/dev/null
echo '@@thermal'; for z in /sys/class/thermal/thermal_zone*; do [ -r "$z/temp" ] && echo "$(cat "$z/type" 2>/dev/null) $(cat "$z/temp" 2>/dev/null)"; done
echo '@@sensors'; command -v sensors >/dev/null 2>&1 && sensors 2>/dev/null
echo '@@netdev'; cat /proc/net/dev 2>/dev/null
echo '@@addr'; ip -o addr show 2>/dev/null
echo '@@failed'; systemctl --failed --no-legend --plain --no-pager 2>/dev/null
echo '@@sysstate'; systemctl is-system-running 2>/dev/null
echo '@@end'
`;

/** Découpe la sortie en sections `@@nom`. */
export function splitSections(out) {
  const sec = {}; let cur = null;
  for (const line of String(out).split('\n')) {
    const m = /^@@(\w+)\s*$/.exec(line);
    if (m) { cur = m[1]; sec[cur] = []; continue; }
    if (cur) sec[cur].push(line.replace(/\r$/, ''));
  }
  return sec;
}
const txt = (s) => (s ?? []).join('\n').trim();
const round = (n, d = 1) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);

export function parseOsRelease(lines) {
  const kv = {};
  for (const l of lines ?? []) { const m = /^([A-Z_]+)=(.*)$/.exec(l); if (m) kv[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
  return { id: (kv.ID ?? 'linux').toLowerCase(), idLike: (kv.ID_LIKE ?? '').toLowerCase(), name: kv.NAME ?? null, prettyName: kv.PRETTY_NAME ?? kv.NAME ?? 'Linux', version: kv.VERSION_ID ?? null };
}

const cpuTimes = (line) => {
  const f = String(line ?? '').trim().split(/\s+/);
  if (f[0] !== 'cpu') return null;
  const [user, nice, system, idle, iowait = 0, irq = 0, softirq = 0, steal = 0] = f.slice(1).map(Number);
  if (![user, nice, system, idle].every(Number.isFinite)) return null;
  return { user: user + nice, system: system + irq + softirq, idle, iowait, steal, total: user + nice + system + idle + iowait + irq + softirq + steal };
};
export function cpuUsage(prev, cur) {
  if (!prev || !cur) return null;
  const dt = cur.total - prev.total;
  if (dt <= 0) return null;
  const p = (k) => round(((cur[k] - prev[k]) / dt) * 100);
  const idle = p('idle'); const iowait = p('iowait');
  return { usagePct: round(100 - idle - iowait), user: p('user'), system: p('system'), iowait, idle };
}

export function parseCpuInfo(lines) {
  let cores = 0; let model = null;
  for (const l of lines ?? []) {
    if (/^processor\s*:/.test(l)) cores += 1;
    else if (!model) { const m = /^(?:model name|Model|Hardware)\s*:\s*(.+)$/.exec(l); if (m) model = m[1].trim(); }
  }
  return { model, cores: cores || null };
}

export function parseMem(lines) {
  const kv = {};
  for (const l of lines ?? []) { const m = /^(\w+):\s+(\d+)/.exec(l); if (m) kv[m[1]] = Number(m[2]) * 1024; }
  const total = kv.MemTotal ?? 0;
  const available = kv.MemAvailable ?? ((kv.MemFree ?? 0) + (kv.Buffers ?? 0) + (kv.Cached ?? 0));
  const swapTotal = kv.SwapTotal ?? 0;
  return {
    total, available, used: Math.max(0, total - available), buffers: kv.Buffers ?? 0, cached: kv.Cached ?? 0,
    usedPct: total ? round(((total - available) / total) * 100) : null,
    swap: { total: swapTotal, used: Math.max(0, swapTotal - (kv.SwapFree ?? 0)), usedPct: swapTotal ? round(((swapTotal - (kv.SwapFree ?? 0)) / swapTotal) * 100) : null },
  };
}

export function parseDf(lines) {
  const rows = (lines ?? []).filter(Boolean);
  if (!rows.length) return [];
  const typed = /\bType\b/.test(rows[0]);
  const out = []; const seen = new Set();
  for (const l of rows.slice(1)) {
    const f = l.trim().split(/\s+/);
    const base = typed ? 7 : 6;
    if (f.length < base) continue;
    const fs = f[0]; const type = typed ? f[1] : null; const o = typed ? 2 : 1;
    const size = Number(f[o]) * 1024; const used = Number(f[o + 1]) * 1024; const avail = Number(f[o + 2]) * 1024;
    const mount = f.slice(o + 4).join(' ');
    if (!Number.isFinite(size) || size <= 0 || !mount.startsWith('/')) continue;
    if ((type && SKIP_FS.has(type)) || SKIP_MOUNT.test(mount) || /^(tmpfs|devtmpfs|overlay|shm)$/.test(fs)) continue;
    const key = `${fs}|${mount}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ mount, device: fs, type, size, used, avail, pct: round((used / (used + avail || size)) * 100) });
  }
  return out;
}

export function parseDiskstats(lines) {
  const io = {};
  for (const l of lines ?? []) {
    const f = l.trim().split(/\s+/);
    if (f.length < 10) continue;
    if (/^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/.test(f[2])) io[f[2]] = { read: Number(f[5]) * 512, write: Number(f[9]) * 512 };
  }
  return io;
}

export function parseTemps(thermal, sensors) {
  const out = [];
  for (const l of thermal ?? []) {
    const m = /^(\S*)\s+(-?\d+)$/.exec(l.trim());
    if (m && Number(m[2]) > -50_000 && Number(m[2]) < 200_000) out.push({ label: m[1] || 'thermal', c: round(Number(m[2]) / 1000) });
  }
  if (!out.length) for (const l of sensors ?? []) { const m = /^([^:]{1,40}):\s+\+?(-?\d+(?:\.\d+)?)\s*°C/.exec(l.trim()); if (m) out.push({ label: m[1].trim(), c: Number(m[2]) }); }
  return out.slice(0, 16);
}

export function parseNet(devLines, addrLines) {
  const ifs = {};
  for (const l of devLines ?? []) {
    const m = /^\s*([^:\s]+):\s*(.*)$/.exec(l);
    if (!m) continue;
    const f = m[2].trim().split(/\s+/).map(Number);
    if (f.length >= 9 && m[1] !== 'lo') ifs[m[1]] = { name: m[1], rxBytes: f[0], txBytes: f[8], addrs: [] };
  }
  for (const l of addrLines ?? []) {
    const m = /^\d+:\s+(\S+?)(?:@\S+)?\s+(inet6?)\s+(\S+)/.exec(l.trim());
    if (m && ifs[m[1]]) ifs[m[1]].addrs.push(m[3]);
  }
  return ifs;
}

export function parseFailed(lines) {
  const out = [];
  for (const l of lines ?? []) {
    const m = /^[●*\s]*(\S+\.(?:service|socket|timer|mount|target))\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(l.trim());
    if (m) out.push({ unit: m[1], active: m[3], sub: m[4], description: m[5] || null });
  }
  return out.slice(0, 50);
}

/** Construit le snapshot normalisé à partir de la sortie du script (pure, exportée pour les tests). */
export function buildSnapshot(out, st, now) {
  const s = splitSections(out);
  if (!s.end) throw Object.assign(new Error('PROTOCOL'), { code: 'PROTOCOL' }); // sortie tronquée / script interrompu
  const os = parseOsRelease(s.os);
  const [kernel, arch] = txt(s.uname).split(/\s+/);
  const cpuNow = cpuTimes(txt(s.stat));
  const cpuInfo = parseCpuInfo(s.cpuinfo);
  const usage = cpuUsage(st.prevCpu, cpuNow);
  const la = txt(s.load).split(/\s+/).slice(0, 3).map(Number);
  const dt = st.prevAt ? (now - st.prevAt) / 1000 : 0;

  const nets = parseNet(s.netdev, s.addr);
  for (const n of Object.values(nets)) {
    const p = st.prevNet?.[n.name];
    n.rxBps = p && dt > 0 && n.rxBytes >= p.rxBytes ? Math.round((n.rxBytes - p.rxBytes) / dt) : null;
    n.txBps = p && dt > 0 && n.txBytes >= p.txBytes ? Math.round((n.txBytes - p.txBytes) / dt) : null;
  }
  const ioNow = parseDiskstats(s.diskstats);
  const io = Object.entries(ioNow).map(([dev, v]) => {
    const p = st.prevIo?.[dev];
    return { dev, readBps: p && dt > 0 && v.read >= p.read ? Math.round((v.read - p.read) / dt) : null, writeBps: p && dt > 0 && v.write >= p.write ? Math.round((v.write - p.write) / dt) : null };
  });
  const disks = parseDf(s.df).sort((a, b) => (a.mount === '/' ? -1 : b.mount === '/' ? 1 : a.mount.localeCompare(b.mount)));
  const failed = parseFailed(s.failed);
  const reboot = txt(s.reboot) === 'yes';
  const diskHigh = disks.some((d) => d.pct >= (st.diskHighPct ?? DISK_HIGH_PCT));
  const sysState = txt(s.sysstate).split('\n')[0] || null;

  st.prevCpu = cpuNow; st.prevNet = Object.fromEntries(Object.values(nets).map((n) => [n.name, { rxBytes: n.rxBytes, txBytes: n.txBytes }]));
  st.prevIo = ioNow; st.prevAt = now;

  return {
    ts: new Date(now).toISOString(),
    status: failed.length || diskHigh ? 'degraded' : 'ok',
    hostname: txt(s.host) || null, os, kernel: kernel ?? null, arch: arch ?? null,
    uptimeSec: Math.round(Number(txt(s.uptime).split(/\s+/)[0])) || null,
    rebootRequired: reboot,
    cpu: { ...cpuInfo, ...(usage ?? { usagePct: null, user: null, system: null, iowait: null, idle: null }), load: la.every(Number.isFinite) ? la : null },
    mem: parseMem(s.mem), disks, io, temps: parseTemps(s.thermal, s.sensors),
    net: Object.values(nets), failedServices: failed, systemState: sysState,
  };
}

const LOG_UNITS_MAX = 5;
const LOG_LINES = 20;
const LOG_TIMEOUT_MS = 8_000;
const LOG_CHARS_MAX = 4096;
const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED]'],
  [/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  [/(:\/\/[^\s/:@]+:)[^\s/@]+(@)/g, '$1[REDACTED]$2'],
  [/((?:pass(?:word|wd)?|pwd|secret|token|api[-_]?key|apikey|authorization|credential)s?["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, '$1[REDACTED]'],
];

/** Extrait de journal prêt à émettre : l'événement est persisté et diffusé tel quel, l'expurgation se fait donc ici. */
export function cleanLog(text) {
  let out = String(text ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out.trim().slice(-LOG_CHARS_MAX); // la fin du journal porte la cause
}

/** Dernières lignes de journal d'une unité ; null si indisponibles (l'alerte part quand même). */
async function failureLog(ctx, cfg, unit) {
  let timer;
  try {
    const r = await Promise.race([
      serviceLogs(ctx, cfg, unit, LOG_LINES, { timeoutMs: LOG_TIMEOUT_MS, maxBytes: 64 * 1024 }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), LOG_TIMEOUT_MS); }),
    ]);
    return r ? cleanLog(r.text) || null : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

/** Alertes sur transitions uniquement (aucun secret dans les payloads). */
export async function transitions(snap, st, ctx, instance, cfg) {
  const emit = (type, payload, o) => ctx.events.emit(`${EV}.${type}`, payload, { instanceId: instance.id, ...o });
  if (snap.rebootRequired && !st.rebootRequired) emit('reboot-required', { kernel: snap.kernel }, { severity: 'warning', persist: true });
  else if (!snap.rebootRequired && st.rebootRequired) emit('reboot-cleared', {}, { severity: 'info', persist: true });
  st.rebootRequired = snap.rebootRequired;
  const diskLimit = st.diskHighPct ?? DISK_HIGH_PCT;
  const high = new Set(snap.disks.filter((d) => d.pct >= diskLimit).map((d) => d.mount));
  for (const d of snap.disks) {
    if (high.has(d.mount) && !st.diskHigh.has(d.mount)) emit('disk-high', { mount: d.mount, pct: d.pct, thresholdPct: diskLimit }, { severity: 'warning', persist: true });
  }
  for (const m of st.diskHigh) if (!high.has(m)) emit('disk-recovered', { mount: m }, { severity: 'info', persist: true });
  st.diskHigh = high;
  const failed = new Set(snap.failedServices.map((f) => f.unit));
  const fresh = snap.failedServices.filter((f) => !st.failedUnits.has(f.unit));
  const logs = await Promise.all(fresh.map((f, i) => (cfg && i < LOG_UNITS_MAX ? failureLog(ctx, cfg, f.unit) : null)));
  fresh.forEach((f, i) => emit('service-failed', {
    unit: f.unit, ...(f.description ? { summary: cleanLog(f.description) } : {}), ...(logs[i] ? { rawOutput: logs[i] } : {}),
  }, { severity: 'warning', persist: true }));
  for (const u of st.failedUnits) if (!failed.has(u)) emit('service-recovered', { unit: u }, { severity: 'info', persist: true });
  st.failedUnits = failed;
}

export async function collect(instance, ctx, { signal, force = false } = {}) {
  const st = stateOf(instance.id);
  let cfg;
  try { cfg = normConfig(instance.config); } catch (e) { return fail(instance, ctx, st, e.code ?? 'invalid_target', Date.now()); }
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < cfg.pollMs - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  if (st.running) return st.running;
  st.running = go(instance, ctx, cfg, st, now, signal).finally(() => { st.running = null; });
  return st.running;
}

function fail(instance, ctx, st, code, now) {
  st.failures += 1;
  const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
  st.snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code };
  ctx.events.emit(`${EV}.metrics`, { status, error: code, ts: st.snapshot.ts }, { instanceId: instance.id, severity: 'info' });
  if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit(`${EV}.down`, { error: code }, { instanceId: instance.id, severity: 'warning', persist: true });
  st.prevStatus = status;
  return { status };
}

async function go(instance, ctx, cfg, st, now, signal) {
  st.lastAt = now;
  await loadLatest(ctx, instance.id).catch(() => null);
  let out;
  try {
    const r = await run(ctx, cfg, SCRIPT, { timeoutMs: 20_000, maxBytes: 512 * 1024 });
    if (signal?.aborted) return { status: 'unknown' };
    out = r.stdout;
  } catch (e) { return fail(instance, ctx, st, e.code ?? 'CONNECT', now); }
  // Seuil d'occupation disque de l'instance (règles d'alertes) ; repli = valeur historique.
  st.diskHighPct = (await ctx.getInstanceAlertThreshold?.(instance.id, 'linux-host-monitor.disk-high').catch(() => null)) ?? DISK_HIGH_PCT;
  let snap;
  try { snap = buildSnapshot(out, st, now); } catch (e) { return fail(instance, ctx, st, e.code ?? 'PROTOCOL', now); }
  st.failures = 0;
  if (st.prevStatus === 'down') ctx.events.emit(`${EV}.recovered`, {}, { instanceId: instance.id, severity: 'info', persist: true });
  await transitions(snap, st, ctx, instance, cfg);
  st.prevStatus = snap.status;
  st.snapshot = snap;
  const main = snap.disks[0];
  const sample = { ts: snap.ts, cpu: snap.cpu.usagePct, mem: snap.mem.usedPct, swap: snap.mem.swap.usedPct, disk: main?.pct ?? null, load1: snap.cpu.load?.[0] ?? null };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snap, sample);
  ctx.events.emit(`${EV}.metrics`, { status: snap.status, ...sample }, { instanceId: instance.id, severity: 'info' });
  return { status: snap.status };
}
