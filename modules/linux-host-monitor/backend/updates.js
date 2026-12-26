// Audit et application des mises à jour : apt | dnf | yum | pacman, détectés par `command -v` sur la cible.
// Parseurs purs (exportés pour les tests). Aucune commande libre : les paquets sont validés ET recoupés avec le cache.
import { run } from './remote.js';
import { LhmError, checkPackages, checkScope } from './validate.js';
import { stateOf, persistUpdates, loadUpdates } from './state.js';

const EV = 'linux-host-monitor';
const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
const KERNEL_APT = /^linux-(image|headers|modules|generic|signed|tools|cloud|aws|azure|gcp|oem|raspi)|^raspberrypi-kernel/;
const KERNEL_RPM = /^kernel(-core|-modules|-devel|-headers)?$/;
const KERNEL_ARCH = /^linux(-lts|-zen|-hardened|-rt)?(-headers)?$/;

// ── Parseurs ───────────────────────────────────────────────────────────────────────────────
/** `apt list --upgradable` : `nom/suite1,suite2 version arch [upgradable from: ancienne]`. Sécurité = suite `*-security`. */
export function parseApt(stdout) {
  const out = [];
  for (const l of String(stdout).split('\n')) {
    const m = /^([^/\s]+)\/(\S+)\s+(\S+)\s+(\S+)\s+\[upgradable from:\s+([^\]]+)\]/.exec(l.trim());
    if (!m) continue;
    const suites = m[2].split(',');
    out.push({ name: m[1], current: m[5].trim(), candidate: m[3], arch: m[4], repo: suites[0], security: suites.some((x) => /-security$/.test(x)), kernel: KERNEL_APT.test(m[1]) });
  }
  return out;
}

/** `dnf check-update` : `nom.arch  version  dépôt` (s'arrête aux « Obsoleting Packages »). */
export function parseDnfCheck(stdout) {
  const out = [];
  for (const l of String(stdout).split('\n')) {
    if (/^Obsoleting Packages/i.test(l.trim())) break;
    const m = /^(\S+)\.([A-Za-z0-9_]+)\s+(\S+)\s+(\S+)\s*$/.exec(l.trim());
    if (!m || /^(Last|Security:|Loaded)/i.test(l)) continue;
    out.push({ name: m[1], arch: m[2], current: null, candidate: m[3], repo: m[4], security: false, kernel: KERNEL_RPM.test(m[1]) });
  }
  return out;
}
/** `rpm -qa --qf '%{NAME}.%{ARCH} %{EVR}\n'` → Map nom.arch → version installée. */
export function parseRpmInstalled(stdout) {
  const m = new Map();
  for (const l of String(stdout).split('\n')) { const x = /^(\S+)\s+(\S+)$/.exec(l.trim()); if (x) m.set(x[1], x[2]); }
  return m;
}
/** `dnf updateinfo list security` : `ID Sév/Sec. nom-version-release.arch` → ensemble de `nom.arch`. */
export function parseDnfSecurity(stdout) {
  const set = new Set();
  for (const l of String(stdout).split('\n')) {
    const f = l.trim().split(/\s+/);
    if (f.length < 3 || !/Sec/i.test(f[1])) continue;
    const m = /^(.+)-[^-]+-[^-]+\.([A-Za-z0-9_]+)$/.exec(f[2]);
    if (m) set.add(`${m[1]}.${m[2]}`);
  }
  return set;
}
/** `checkupdates` / `pacman -Qu` : `nom ancienne -> nouvelle`. */
export function parsePacman(stdout) {
  const out = [];
  for (const l of String(stdout).split('\n')) {
    const m = /^(\S+)\s+(\S+)\s+->\s+(\S+)/.exec(l.trim());
    if (m) out.push({ name: m[1], arch: null, current: m[2], candidate: m[3], repo: null, security: false, kernel: KERNEL_ARCH.test(m[1]) });
  }
  return out;
}

const summarize = (manager, packages, securityKnown, extra = {}) => ({
  manager, checkedAt: new Date().toISOString(), securityKnown, total: packages.length,
  security: securityKnown ? packages.filter((p) => p.security).length : null,
  kernel: packages.filter((p) => p.kernel).length, packages, stale: false, ...extra,
});

export const DETECT = 'for m in apt-get dnf yum pacman; do command -v $m >/dev/null 2>&1 && { echo $m; break; }; done';

export async function detectManager(ctx, cfg) {
  const r = await run(ctx, cfg, DETECT, { timeoutMs: 15_000 });
  const m = r.stdout.trim().split('\n')[0];
  return m === 'apt-get' ? 'apt' : ['dnf', 'yum', 'pacman'].includes(m) ? m : null;
}

/** Audit des mises à jour. `refresh` : rafraîchit les dépôts (apt-get update via sudo). Pas d'événement ici. */
export async function auditUpdates(ctx, cfg, { refresh = false } = {}) {
  const manager = await detectManager(ctx, cfg);
  if (!manager) throw new LhmError('NO_PACKAGE_MANAGER');
  if (manager === 'apt') {
    let refreshError = null;
    if (refresh) {
      try {
        const r = await run(ctx, cfg, 'apt-get update -q', { sudo: true, env: { DEBIAN_FRONTEND: 'noninteractive' }, timeoutMs: 180_000, maxBytes: 256 * 1024 });
        if (r.code !== 0) refreshError = 'REFRESH_FAILED';
      } catch (e) { refreshError = e.code ?? 'REFRESH_FAILED'; }
    }
    const r = await run(ctx, cfg, 'apt list --upgradable 2>/dev/null', { timeoutMs: 60_000, maxBytes: 2 * 1024 * 1024 });
    if (r.code !== 0 && !r.stdout) throw new LhmError('PKG_ERROR');
    return summarize('apt', parseApt(r.stdout), true, { refreshError });
  }
  if (manager === 'dnf' || manager === 'yum') {
    const bin = manager;
    const script = `${bin} -q check-update 2>/dev/null; echo "@@rc $?"; echo '@@sec'; ${bin} -q updateinfo list --security 2>/dev/null || ${bin} -q updateinfo list security 2>/dev/null; echo "@@secrc $?"; echo '@@rpm'; rpm -qa --qf '%{NAME}.%{ARCH} %|EPOCH?{%{EPOCH}:}|%{VERSION}-%{RELEASE}\\n' 2>/dev/null`;
    const r = await run(ctx, cfg, script, { timeoutMs: 240_000, maxBytes: 4 * 1024 * 1024 });
    const [head, rest = ''] = r.stdout.split(/^@@sec\s*$/m);
    const rc = Number(/^@@rc (\d+)/m.exec(head)?.[1] ?? 1);
    if (rc !== 0 && rc !== 100) throw new LhmError('PKG_ERROR');
    const [secOut, rpmOut = ''] = rest.split(/^@@rpm\s*$/m);
    const secRc = Number(/^@@secrc (\d+)/m.exec(secOut)?.[1] ?? 1);
    const securityKnown = secRc === 0;
    const secSet = securityKnown ? parseDnfSecurity(secOut) : new Set();
    const inst = parseRpmInstalled(rpmOut);
    const pkgs = rc === 100 ? parseDnfCheck(head) : [];
    for (const p of pkgs) { p.current = inst.get(`${p.name}.${p.arch}`) ?? null; p.security = secSet.has(`${p.name}.${p.arch}`); }
    return summarize(manager, pkgs, securityKnown);
  }
  // pacman : checkupdates (base temporaire, sans toucher à la base locale) sinon `pacman -Qu` (base locale non synchronisée)
  const r = await run(ctx, cfg, 'if command -v checkupdates >/dev/null 2>&1; then echo "@@via checkupdates"; checkupdates 2>/dev/null; else echo "@@via pacman"; pacman -Qu 2>/dev/null; fi', { timeoutMs: 120_000, maxBytes: 2 * 1024 * 1024 });
  const via = /^@@via (\w+)/m.exec(r.stdout)?.[1] ?? 'pacman';
  // checkupdates : code 2 = rien à faire ; pacman -Qu : code 1 = rien (une sortie vide est donc un résultat, pas une erreur)
  return summarize('pacman', parsePacman(r.stdout), false, { localDbOnly: via === 'pacman' });
}

/** Audit + cache + événements (transitions : sécurité 0 → >0 ou en hausse). Un échec conserve l'ancienne liste (`stale`). */
export async function checkUpdates(ctx, instance, cfg, { refresh = false, force = false } = {}) {
  const st = stateOf(instance.id);
  if (st.pkgBusy) throw new LhmError('busy');
  st.pkgBusy = 'check';
  try {
    const prev = await loadUpdates(ctx, instance.id);
    let res;
    try { res = await auditUpdates(ctx, cfg, { refresh }); } catch (e) {
      const code = e.code ?? 'error';
      st.updates = { ...(prev ?? { manager: null, total: 0, security: null, kernel: 0, packages: [], securityKnown: false }), stale: true, error: code, lastErrorAt: new Date().toISOString() };
      st.updatesAt = Date.now();
      throw e;
    }
    st.updates = res; st.updatesAt = Date.now();
    await persistUpdates(ctx, instance.id, res);
    ctx.events.emit(`${EV}.updates-checked`, { total: res.total, security: res.security, kernel: res.kernel, manager: res.manager }, { instanceId: instance.id, severity: 'info' });
    if (res.security > 0 && res.security > (prev?.security ?? 0)) {
      ctx.events.emit(`${EV}.security-updates`, { security: res.security, total: res.total }, { instanceId: instance.id, severity: 'warning', persist: true });
    }
    return res;
  } finally { st.pkgBusy = null; }
}

// ── Application ────────────────────────────────────────────────────────────────────────────
/** Construit la commande d'installation (pure). Les noms viennent du cache d'audit ; ils sont validés puis quotés. */
export function buildApply(manager, scope, names) {
  const list = names.map(q).join(' ');
  if (manager === 'apt') {
    const opts = '-o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef';
    return scope === 'all' ? `apt-get upgrade -y --with-new-pkgs ${opts}` : `apt-get install -y --only-upgrade ${opts} -- ${list}`;
  }
  if (manager === 'dnf' || manager === 'yum') {
    if (scope === 'all') return `${manager} upgrade -y`;
    if (scope === 'security') return `${manager} upgrade -y --security`;
    return `${manager} upgrade -y -- ${list}`;
  }
  if (manager === 'pacman') {
    if (scope === 'all') return 'pacman -Syu --noconfirm';
    throw new LhmError('PARTIAL_UPGRADE'); // mises à jour partielles non supportées sous Arch
  }
  throw new LhmError('NO_PACKAGE_MANAGER');
}

/** Résout le périmètre demandé contre le cache. Retourne { names, scope }. */
export function resolveScope(cache, scope, packages) {
  checkScope(scope);
  if (!cache?.manager || !cache.packages) throw new LhmError('NO_AUDIT');
  if (scope === 'all') {
    if (!cache.packages.length) throw new LhmError('NOTHING_TO_DO');
    return { names: cache.packages.map((p) => p.name) };
  }
  if (scope === 'security') {
    if (!cache.securityKnown) throw new LhmError('SECURITY_UNKNOWN');
    const names = [...new Set(cache.packages.filter((p) => p.security).map((p) => p.name))];
    if (!names.length) throw new LhmError('NOTHING_TO_DO');
    return { names };
  }
  const wanted = checkPackages(packages);
  const known = new Set(cache.packages.map((p) => p.name));
  if (!wanted.every((n) => known.has(n))) throw new LhmError('UNKNOWN_PACKAGE');
  return { names: wanted };
}

const PRECHECK_MAX_AGE_MS = 24 * 3600_000;
/** D'après le seul audit déjà connu : message si ce périmètre n'a rien à installer, null sinon ou dans le doute (ancien, périmé, inconnu). */
export function knownNothingToDo(cache, scope) {
  if (!cache?.packages || cache.stale || !(Date.now() - Date.parse(cache.checkedAt) < PRECHECK_MAX_AGE_MS)) return null;
  if (scope === 'security' && (!cache.securityKnown || cache.packages.some((p) => p.security))) return null;
  if (scope === 'all' && cache.packages.length) return null;
  return `No pending ${scope === 'security' ? 'security ' : ''}update according to the audit of ${cache.checkedAt}.`;
}

const TAIL = 4000;
/**
 * Lance l'installation en arrière-plan : retourne { runId, done: Promise<résumé> } immédiatement.
 * Sortie diffusée par ctx.events (`update-output`, non persisté) ; un seul run par instance (`update_in_progress`).
 */
export function startApply(ctx, instance, cfg, { scope, packages, user }) {
  const st = stateOf(instance.id);
  if (st.pkgBusy) throw new LhmError(st.pkgBusy === 'apply' ? 'update_in_progress' : 'busy');
  const cache = st.updates;
  const { names } = resolveScope(cache, scope, packages);
  const cmd = buildApply(cache.manager, scope, names);
  const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  st.pkgBusy = 'apply'; st.applyRun = { runId, startedAt: Date.now(), scope };
  let seq = 0; let buf = ''; let bufStream = 'stdout'; let timer = null; let tail = '';
  const emit = (payload) => ctx.events.emit(`${EV}.update-output`, { runId, ...payload }, { instanceId: instance.id, severity: 'info', persist: false });
  const flush = () => { if (timer) { clearTimeout(timer); timer = null; } if (buf) { emit({ seq: seq++, stream: bufStream, chunk: buf }); buf = ''; } };
  const onData = (text, stream) => {
    tail = (tail + text).slice(-TAIL);
    if (stream !== bufStream && buf) flush();
    bufStream = stream; buf += text;
    if (buf.length >= 4096) flush(); else if (!timer) timer = setTimeout(flush, 250);
  };
  const done = (async () => {
    let code = null; let error = null;
    try {
      const r = await run(ctx, cfg, cmd, { sudo: true, env: cache.manager === 'apt' ? { DEBIAN_FRONTEND: 'noninteractive' } : {}, timeoutMs: 30 * 60_000, maxBytes: 1024 * 1024, onData });
      code = r.code;
    } catch (e) { error = e.code ?? 'error'; }
    flush();
    emit({ seq: seq++, done: true, code, error });
    ctx.events.emit(`${EV}.update-finished`, { runId, scope, packages: names.length, code, error }, { instanceId: instance.id, severity: code === 0 ? 'info' : 'warning', persist: true });
    const summary = { runId, scope, packages: names.length, code, error, ok: code === 0 && !error, tail: tail.slice(-2000) };
    st.pkgBusy = null; st.applyRun = null; st.lastRun = summary; // relu par `get_update_run` quand l'appelant n'a pas attendu la fin
    // Ré-audit sans refresh (la liste locale vient d'être modifiée par le gestionnaire de paquets).
    try { await checkUpdates(ctx, instance, cfg, { refresh: false }); } catch { /* l'ancien cache reste marqué stale */ }
    return summary;
  })();
  return { runId, done, packages: names.length, user };
}
