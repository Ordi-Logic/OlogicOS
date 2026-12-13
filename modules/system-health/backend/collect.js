import os from 'node:os';
import { readFile, statfs } from 'node:fs/promises';
import path from 'node:path';

const MAX_SAMPLES = 120;
const states = new Map(); // instanceId → { prevCpu, samples, status }

const round1 = (n) => Math.round(n * 10) / 10;

function cpuTimes() {
  return os.cpus().reduce((a, c) => ({ idle: a.idle + c.times.idle, total: a.total + Object.values(c.times).reduce((x, y) => x + y, 0) }), { idle: 0, total: 0 });
}

async function memory() {
  let total = os.totalmem(); let available = os.freemem();
  try { // MemAvailable reflète la mémoire réellement récupérable (freemem() ignore les caches sous Linux)
    const m = /MemAvailable:\s+(\d+) kB/.exec(await readFile('/proc/meminfo', 'utf8'));
    if (m) available = Number(m[1]) * 1024;
  } catch { /* pas de /proc : on garde freemem() */ }
  return { totalBytes: total, usedBytes: total - available, pct: round1(((total - available) / total) * 100) };
}

async function disk(p) {
  const s = await statfs(p);
  const total = s.blocks * s.bsize; const free = s.bavail * s.bsize;
  return { path: p, totalBytes: total, usedBytes: total - free, pct: total ? round1(((total - free) / total) * 100) : 0 };
}

/** Un chemin de disque valide est absolu, sans octet nul ni segment « .. ». */
export function validDiskPath(p) {
  return typeof p === 'string' && p.length <= 512 && !p.includes('\0') && path.isAbsolute(p) && !p.split('/').includes('..');
}

export async function collectMetrics(instance) {
  const cfg = instance.config ?? {};
  const st = states.get(instance.id) ?? { prevCpu: null, samples: [], status: 'unknown' };
  states.set(instance.id, st);

  const now = cpuTimes();
  const cores = os.cpus().length || 1;
  let cpuPct;
  if (st.prevCpu && now.total > st.prevCpu.total) cpuPct = round1((1 - (now.idle - st.prevCpu.idle) / (now.total - st.prevCpu.total)) * 100);
  else cpuPct = round1(Math.min(100, (os.loadavg()[0] / cores) * 100)); // 1re mesure : approximation par la charge
  st.prevCpu = now;

  const diskPath = validDiskPath(cfg.diskPath) ? path.normalize(cfg.diskPath) : '/';
  let dsk = null; let diskError = null;
  try { dsk = await disk(diskPath); } catch (e) { diskError = e.code ?? 'error'; }

  const mem = await memory();
  const warn = { cpu: Number(cfg.cpuWarn) || 85, mem: Number(cfg.memWarn) || 90, disk: Number(cfg.diskWarn) || 90 };
  const breaches = [];
  if (cpuPct >= warn.cpu) breaches.push('cpu');
  if (mem.pct >= warn.mem) breaches.push('mem');
  if (dsk && dsk.pct >= warn.disk) breaches.push('disk');
  if (diskError) breaches.push('disk');

  const metrics = {
    ts: new Date().toISOString(),
    cpu: { pct: cpuPct, cores, load: os.loadavg().map(round1) },
    memory: mem,
    disk: dsk ?? { path: diskPath, error: diskError },
    uptimeSec: Math.round(os.uptime()),
    host: os.hostname(),
    breaches,
  };
  const prev = st.status;
  st.status = breaches.length ? 'degraded' : 'ok';
  st.samples.push({ ts: metrics.ts, cpu: cpuPct, mem: mem.pct, disk: dsk?.pct ?? null });
  if (st.samples.length > MAX_SAMPLES) st.samples.shift();
  return { metrics, status: st.status, prev };
}

export const latest = (id) => { const s = states.get(id); return s?.samples.length ? { status: s.status, last: s.samples.at(-1) } : null; };
export const history = (id, n = 60) => (states.get(id)?.samples ?? []).slice(-n);
export const lastMetrics = new Map();
