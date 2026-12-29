// Actions d'administration : services systemd, processus, redémarrage, sonde de connexion.
// Toute valeur variable est validée (validate.js) puis quotée ; les erreurs sont des codes.
import { run, PERM } from './remote.js';
import { LhmError, checkUnit, checkServiceAction, checkLines, checkPid, checkSignal, checkSort, normConfig } from './validate.js';
import { parseOsRelease, splitSections } from './collect.js';
import { detectManager } from './updates.js';

const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

// ── Services ───────────────────────────────────────────────────────────────────────────────
export function parseUnits(stdout) {
  const out = [];
  for (const l of String(stdout).split('\n')) {
    const m = /^[●*\s]*(\S+\.service)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(l.trim());
    if (m) out.push({ unit: m[1], load: m[2], active: m[3], sub: m[4], description: m[5] || null });
  }
  return out.slice(0, 800);
}
export async function listServices(ctx, cfg) {
  const r = await run(ctx, cfg, 'systemctl list-units --type=service --all --no-legend --plain --no-pager 2>/dev/null', { timeoutMs: 20_000, maxBytes: 1024 * 1024 });
  if (r.code !== 0 && !r.stdout) throw new LhmError('SYSTEMD_UNAVAILABLE');
  return parseUnits(r.stdout);
}
export async function serviceAction(ctx, cfg, unit, action) {
  checkUnit(unit); checkServiceAction(action);
  const r = await run(ctx, cfg, `systemctl ${action} -- ${q(unit)}; rc=$?; echo "@@active $(systemctl is-active -- ${q(unit)} 2>/dev/null)"; exit $rc`, { sudo: true, timeoutMs: 60_000, maxBytes: 64 * 1024 });
  if (r.code !== 0) throw new LhmError('SERVICE_ACTION_FAILED');
  return { unit, action, active: /^@@active (\S+)/m.exec(r.stdout)?.[1] ?? null };
}
export async function serviceStatus(ctx, cfg, unit) {
  checkUnit(unit);
  const r = await run(ctx, cfg, `systemctl show -p ActiveState,SubState,UnitFileState,MainPID,ActiveEnterTimestamp,Description -- ${q(unit)} 2>/dev/null`, { timeoutMs: 20_000, maxBytes: 16 * 1024 });
  const kv = {};
  for (const l of r.stdout.split('\n')) { const m = /^(\w+)=(.*)$/.exec(l); if (m) kv[m[1]] = m[2]; }
  if (!kv.ActiveState) throw new LhmError('NOT_FOUND');
  return { unit, active: kv.ActiveState, sub: kv.SubState ?? null, enabled: kv.UnitFileState || null, mainPid: Number(kv.MainPID) || null, since: kv.ActiveEnterTimestamp || null, description: kv.Description || null };
}
export async function serviceLogs(ctx, cfg, unit, lines, { timeoutMs = 30_000, maxBytes = 512 * 1024 } = {}) {
  checkUnit(unit);
  const n = checkLines(lines, 50);
  const script = `journalctl -u ${q(unit)} -n ${n} --no-pager -o short-iso 2>&1`;
  let r = await run(ctx, cfg, script, { timeoutMs, maxBytes });
  if (PERM.test(r.stdout) && cfg.username !== 'root') r = await run(ctx, cfg, script, { sudo: true, timeoutMs, maxBytes });
  return { unit, lines: n, text: r.stdout.slice(-200_000), truncated: r.truncated };
}

// ── Processus ──────────────────────────────────────────────────────────────────────────────
export function parsePs(stdout) {
  const out = [];
  for (const l of String(stdout).split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\S+)\s+(.+)$/.exec(l);
    if (m) out.push({ pid: Number(m[1]), user: m[2], cpu: Number(m[3]), mem: Number(m[4]), elapsed: m[5], command: m[6].trim() });
  }
  return out;
}
export async function topProcesses(ctx, cfg, { sort = 'cpu', limit = 20 } = {}) {
  const r = await run(ctx, cfg, 'ps -eo pid,user,pcpu,pmem,etime,comm 2>/dev/null', { timeoutMs: 20_000, maxBytes: 2 * 1024 * 1024 });
  const key = checkSort(sort) === 'mem' ? 'mem' : 'cpu';
  return parsePs(r.stdout).sort((a, b) => b[key] - a[key] || a.pid - b.pid).slice(0, Math.min(Math.max(limit, 1), 50));
}
const PROTECTED = new Set(['sshd', 'systemd', 'init']);
export async function signalProcess(ctx, cfg, pid, signal) {
  const p = checkPid(pid); const sig = checkSignal(signal);
  const script = `c=$(ps -p ${p} -o comm= 2>/dev/null); case "$c" in '') echo GONE; exit 4;; sshd|systemd|init) echo PROTECTED; exit 3;; esac; kill -${sig} ${p}`;
  const r = await run(ctx, cfg, script, { sudo: true, timeoutMs: 20_000, maxBytes: 16 * 1024 });
  if (r.code === 4) throw new LhmError('NOT_FOUND');
  if (r.code === 3) throw new LhmError('PROTECTED_PROCESS');
  if (r.code !== 0) throw new LhmError('SIGNAL_FAILED');
  return { pid: p, signal: sig };
}
export { PROTECTED };

// ── Redémarrage ────────────────────────────────────────────────────────────────────────────
export async function rebootHost(ctx, cfg) {
  // Détaché (sleep 2) pour que la commande SSH se termine proprement avant la coupure de la connexion.
  const r = await run(ctx, cfg, '( sleep 2; systemctl reboot || shutdown -r now ) >/dev/null 2>&1 </dev/null & echo scheduled', { sudo: true, timeoutMs: 20_000, maxBytes: 4096 });
  if (!/scheduled/.test(r.stdout)) throw new LhmError('REBOOT_FAILED');
  return { scheduled: true };
}

// ── Extinction ──────────────────────────────────────────────────────────────────────────────
export async function poweroffHost(ctx, cfg) {
  const r = await run(ctx, cfg, '( sleep 2; systemctl poweroff || shutdown -h now ) >/dev/null 2>&1 </dev/null & echo scheduled', { sudo: true, timeoutMs: 20_000, maxBytes: 4096 });
  if (!/scheduled/.test(r.stdout)) throw new LhmError('SHUTDOWN_FAILED');
  return { scheduled: true };
}

// ── Sonde de connexion ─────────────────────────────────────────────────────────────────────
/** SSH + /etc/os-release + uname + gestionnaire de paquets + niveau sudo. N'écrit rien. */
export async function probe(rawCfg, ctx) {
  const cfg = normConfig(rawCfg);
  const r = await run(ctx, cfg, "echo '@@os'; cat /etc/os-release 2>/dev/null; echo '@@uname'; uname -rm; echo '@@id'; id -u", { timeoutMs: 20_000, maxBytes: 64 * 1024 });
  const s = splitSections(r.stdout);
  const os = parseOsRelease(s.os);
  const [kernel, arch] = (s.uname ?? [''])[0].trim().split(/\s+/);
  let manager = null;
  try { manager = await detectManager(ctx, cfg); } catch { /* informatif */ }
  let sudo = 'none';
  if ((s.id ?? [''])[0].trim() === '0') sudo = 'root';
  else {
    try { await run(ctx, cfg, 'true', { sudo: true, timeoutMs: 15_000, maxBytes: 4096 }); sudo = cfg.sudoPassword ? 'password' : 'nopasswd'; } catch (e) { sudo = e.code === 'SUDO_REQUIRED' ? 'required' : 'none'; }
  }
  let hostKeySha256 = null;
  try { hostKeySha256 = (await ctx.connectors.ssh.hostKey({ host: cfg.host, port: cfg.sshPort })).sha256; } catch { /* non bloquant */ }
  return { ok: true, distro: os.prettyName, distroId: os.id, version: os.version, arch: arch ?? null, kernel: kernel ?? null, packageManager: manager, sudo, hostKeySha256 };
}
