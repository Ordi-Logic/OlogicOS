// Module linux-host-monitor : validation, parseurs (fixtures synthétiques apt/dnf/pacman), collecte, sudo sans fuite,
// application des mises à jour en streaming, routes (RBAC, double confirmation) et MCP face à un faux SSH.
// Les sorties sont synthétiques : non validées sur de vrais hôtes (dnf/pacman, needs-restarting, températures).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import * as V from '../../../modules/linux-host-monitor/backend/validate.js';
import * as R from '../../../modules/linux-host-monitor/backend/remote.js';
import * as C from '../../../modules/linux-host-monitor/backend/collect.js';
import * as U from '../../../modules/linux-host-monitor/backend/updates.js';
import * as A from '../../../modules/linux-host-monitor/backend/actions.js';
import * as M from '../../../modules/linux-host-monitor/backend/mcp.js';
import { stateOf } from '../../../modules/linux-host-monitor/backend/state.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const SUDO_PW = 'S3cr3t-Sudo-PW';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });
const rejects = (p) => p.then(() => 'no-error', (e) => e.code ?? e.message);
let seq = 0;

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────
const OS_UBUNTU = 'NAME="Ubuntu"\nVERSION_ID="22.04"\nID=ubuntu\nID_LIKE=debian\nPRETTY_NAME="Ubuntu 22.04.4 LTS"';
const APT = [
  'Listing...',
  'libssl3/jammy-updates,jammy-security 3.0.2-0ubuntu1.15 amd64 [upgradable from: 3.0.2-0ubuntu1.10]',
  'openssh-server/jammy-updates,jammy-security 1:8.9p1-3ubuntu0.7 amd64 [upgradable from: 1:8.9p1-3ubuntu0.4]',
  'linux-image-generic/jammy-updates 5.15.0.100.98 amd64 [upgradable from: 5.15.0.91.89]',
  'vim/jammy-updates 2:8.2.3995-1ubuntu2.15 amd64 [upgradable from: 2:8.2.3995-1ubuntu2.13]',
].join('\n');
const STAT = (u, s, i, w = 0) => `cpu  ${u} 0 ${s} ${i} ${w} 0 0 0 0 0`;
const DF = [
  'Filesystem     Type     1024-blocks     Used Available Capacity Mounted on',
  '/dev/sda2      ext4        51474044 46000000   2900000      94% /',
  'tmpfs          tmpfs        4000000        0   4000000       0% /dev/shm',
  'overlay        overlay     51474044 46000000   2900000      94% /var/lib/docker/overlay2/x/merged',
  '/dev/sdb1      zfs        100000000 20000000  80000000      20% /data',
  'tmpfs          tmpfs         800000      600    799400       1% /run',
].join('\n');
const FAILED = '● nginx.service loaded failed failed A high performance web server\n● foo.service loaded failed failed Foo daemon';
function collectOut({ cpu = [1000, 500, 8000], reboot = 'yes', df = DF, failed = FAILED, rx = 1000, tx = 500 } = {}) {
  return `@@host\nweb01\n@@os\n${OS_UBUNTU}\n@@uname\n5.15.0-91-generic x86_64\n@@uptime\n123456.78 9999.0\n@@reboot\n${reboot}\n@@stat\n${STAT(...cpu)}\n@@cpuinfo\nprocessor : 0\nmodel name : Intel(R) Xeon(R) E5\nprocessor : 1\nmodel name : Intel(R) Xeon(R) E5\n@@load\n0.50 0.40 0.30 1/200 999\n@@mem\nMemTotal: 8000000 kB\nMemFree: 1000000 kB\nMemAvailable: 4000000 kB\nBuffers: 100000 kB\nCached: 2000000 kB\nSwapTotal: 2000000 kB\nSwapFree: 1500000 kB\n@@df\n${df}\n@@diskstats\n   8       0 sda 100 0 2000 50 200 0 4000 80 0 0 0\n   8       1 sda1 1 0 1 1 1 0 1 1 0 0 0\n@@thermal\nx86_pkg_temp 45000\n@@sensors\n@@netdev\nInter-|   Receive\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets\n    lo: 5 1 0 0 0 0 0 0 5 1 0 0 0 0 0 0\n  eth0: ${rx} 10 0 0 0 0 0 0 ${tx} 5 0 0 0 0 0 0\n@@addr\n2: eth0    inet 192.168.1.20/24 brd 192.168.1.255 scope global eth0\n2: eth0    inet6 fe80::1/64 scope link\n@@failed\n${failed}\n@@sysstate\ndegraded\n@@end\n`;
}

// ── Faux SSH : interprète le script transmis à `sh -c` ─────────────────────────────────────
function fakeSsh(o = {}) {
  const w = { calls: [], collect: collectOut(), managers: 'apt-get', aptRefreshCode: 0, sudoFail: null, applyChunks: ['Reading package lists...\n', 'Setting up libssl3\n'], applyCode: 0, aptList: APT, hold: null, ...o };
  const exec = async (target, command, opts = {}) => {
    w.calls.push({ target, command, stdin: opts.stdin });
    if (w.down) throw Object.assign(new Error('x'), { code: 'CONNECT' });
    const sudo = /^sudo /.test(command);
    if (sudo && w.sudoFail) return { code: 1, stdout: '', stderr: w.sudoFail, truncated: false };
    const m = /sh -c '([\s\S]*)'$/.exec(command);
    const script = m ? m[1].replaceAll("'\\''", "'") : command;
    const ok = (stdout, code = 0, stderr = '') => ({ code, stdout, stderr, truncated: false });
    if (script.includes("echo '@@host'")) return ok(w.collect);
    if (script.startsWith('for m in')) return ok(`${w.managers}\n`);
    if (script.startsWith('apt-get update')) return ok('Hit:1\n', w.aptRefreshCode);
    if (script.startsWith('apt list')) return ok(w.aptList);
    if (script.startsWith('apt-get ') || script.startsWith('dnf ') || script.startsWith('pacman ')) {
      w.applied = script;
      for (const c of w.applyChunks) { opts.onData?.(c.replace('libssl3', `libssl3 ${opts.stdin ? SUDO_PW : ''}`), 'stdout'); await new Promise((r) => setTimeout(r, 5)); }
      if (w.hold) await w.hold;
      return ok('', w.applyCode);
    }
    if (script.startsWith('systemctl list-units')) return ok('● nginx.service loaded failed failed Web server\nssh.service loaded active running OpenBSD Secure Shell\n');
    if (script.startsWith('systemctl show')) return ok('ActiveState=active\nSubState=running\nUnitFileState=enabled\nMainPID=42\nDescription=Web\n');
    if (script.startsWith('systemctl restart')) return ok('@@active active\n');
    if (script.startsWith('journalctl')) return ok('2024-01-01T00:00:00 web01 nginx[1]: started\n');
    if (script.startsWith('ps -eo')) return ok('  PID USER %CPU %MEM ELAPSED COMMAND\n 1 root 0.1 0.2 10:00 systemd\n 77 www 55.0 3.0 05:00 php-fpm\n 88 db 10.0 40.0 05:00 mongod\n');
    if (script.includes('kill -')) { w.killed = script; return /ps -p 1 /.test(script) ? ok('', 3) : ok(''); }
    if (script.includes('systemctl reboot')) { w.rebooted = true; return ok('scheduled\n'); }
    if (script.startsWith("echo '@@os'")) return ok(`@@os\n${OS_UBUNTU}\n@@uname\n5.15.0-91-generic x86_64\n@@id\n1000\n`);
    if (script === 'true') return ok('');
    return ok('', 127, 'unknown');
  };
  return { w, ssh: { exec, hostKey: async () => ({ sha256: 'SHA256:abc', sha256Hex: 'ab' }), shellQuote: (s) => s } };
}
function setup(o) {
  const { w, ssh } = fakeSsh(o);
  const events = [];
  const ctx = { moduleId: 'linux-host-monitor', connectors: { ssh }, events: { emit: (type, payload, opts) => events.push({ type, payload, opts }) }, logger: {}, db: null, signal: undefined };
  const id = `i-${++seq}`;
  const config = { host: '10.0.0.5', username: 'ologicos-mon', authType: 'password', password: 'pw', sudoPassword: SUDO_PW, pollingIntervalSec: 10 };
  const instance = (c = {}) => ({ id, name: 'web01', config: { ...config, ...c } });
  return { w, ctx, events, instance };
}

// ── Validation ──────────────────────────────────────────────────────────────────────────────
test('validate : configuration, unités, pid, signaux, paquets (anti-injection)', () => {
  const cfg = V.normConfig({ host: 'srv.lan', username: 'ologicos-mon', authType: 'password', password: 'x', pollingIntervalSec: 5, updatesCheckIntervalHours: 99 });
  assert.equal(cfg.pollMs, 10_000); assert.equal(cfg.updatesEveryMs, 24 * 3_600_000); assert.equal(cfg.autoRefreshUpdates, true);
  assert.throws(() => V.normConfig({ host: 'a;b', username: 'u', authType: 'password', password: 'x' }), { code: 'invalid_target' });
  assert.throws(() => V.normConfig({ host: 'a', username: 'u v', authType: 'password', password: 'x' }), { code: 'invalid_target' });
  assert.throws(() => V.normConfig({ host: 'a', username: 'u', authType: 'privateKey' }), { code: 'invalid_auth' });
  assert.throws(() => V.normConfig({ host: 'a', username: 'u', authType: 'password', password: V.MASK }), { code: 'invalid_auth' });
  assert.equal(V.checkUnit('nginx.service'), 'nginx.service');
  for (const bad of ['nginx', 'a;reboot.service', 'a b.service', '$(id).service', '../x.service', 'x.service;ls']) assert.throws(() => V.checkUnit(bad), { code: 'invalid_unit' }, bad);
  for (const bad of [1, 0, -4, 'x', 1.5, 99_999_999]) assert.throws(() => V.checkPid(bad), { code: 'invalid_pid' });
  assert.throws(() => V.checkSignal('HUP'), { code: 'invalid_signal' });
  assert.deepEqual(V.checkPackages(['vim', 'libc6:i386', 'vim']), ['vim', 'libc6:i386']);
  for (const bad of [['a;b'], ['$(x)'], ['-rf'], [], ['a b'], ['a\nb']]) assert.throws(() => V.checkPackages(bad), { code: 'invalid_packages' });
});

// ── Parseurs ────────────────────────────────────────────────────────────────────────────────
test('parseurs apt / dnf / pacman', () => {
  const apt = U.parseApt(APT);
  assert.equal(apt.length, 4);
  assert.deepEqual(apt.map((p) => p.security), [true, true, false, false]);
  assert.deepEqual(apt.map((p) => p.kernel), [false, false, true, false]);
  assert.deepEqual([apt[0].name, apt[0].current, apt[0].candidate, apt[0].arch], ['libssl3', '3.0.2-0ubuntu1.10', '3.0.2-0ubuntu1.15', 'amd64']);

  const dnf = U.parseDnfCheck('\nopenssl.x86_64   1:3.0.7-27.el9   baseos\nkernel-core.x86_64  5.14.0-427.el9  baseos\n\nObsoleting Packages\nold.x86_64 1 repo\n');
  assert.deepEqual(dnf.map((p) => [p.name, p.arch, p.candidate, p.kernel]), [['openssl', 'x86_64', '1:3.0.7-27.el9', false], ['kernel-core', 'x86_64', '5.14.0-427.el9', true]]);
  const sec = U.parseDnfSecurity('RLSA-2024:1 Important/Sec. openssl-1:3.0.7-27.el9.x86_64\nRLBA-2024:2 bugfix glibc-2.34-1.el9.x86_64\n');
  assert.deepEqual([...sec], ['openssl.x86_64']);
  assert.equal(U.parseRpmInstalled('openssl.x86_64 1:3.0.7-24.el9\n').get('openssl.x86_64'), '1:3.0.7-24.el9');

  const pac = U.parsePacman('linux 6.6.1.arch1-1 -> 6.6.2.arch1-1\nvim 9.0-1 -> 9.1-1\n');
  assert.deepEqual(pac.map((p) => [p.name, p.current, p.candidate, p.kernel]), [['linux', '6.6.1.arch1-1', '6.6.2.arch1-1', true], ['vim', '9.0-1', '9.1-1', false]]);
});

test('parseurs système : df filtré, ps, unités, os-release', () => {
  const df = C.parseDf(DF.split('\n'));
  assert.deepEqual(df.map((d) => d.mount), ['/', '/data']);
  assert.equal(df[0].pct, 94.1); assert.equal(df[0].type, 'ext4');
  assert.equal(C.parseOsRelease(OS_UBUNTU.split('\n')).prettyName, 'Ubuntu 22.04.4 LTS');
  assert.equal(C.parseFailed(FAILED.split('\n')).length, 2);
  const ps = A.parsePs(' PID USER %CPU %MEM ELAPSED COMMAND\n 77 www 55.0 3.0 05:00 php-fpm\n');
  assert.deepEqual([ps[0].pid, ps[0].cpu, ps[0].command], [77, 55, 'php-fpm']);
  assert.equal(A.parseUnits('● nginx.service loaded failed failed Web server\n')[0].unit, 'nginx.service');
});

// ── Sudo : jamais d'argv ────────────────────────────────────────────────────────────────────
test('sudo : mot de passe en stdin uniquement ; -n sans mot de passe ; aucun sudo pour root ; codes d\'erreur', async () => {
  const { w, ctx } = setup();
  const cfg = V.normConfig({ host: 'h', username: 'u', authType: 'password', password: 'pw', sudoPassword: SUDO_PW });
  await R.run(ctx, cfg, 'true', { sudo: true });
  const c = w.calls.at(-1);
  assert.match(c.command, /^sudo -S -p '' -k -- env /);
  assert.ok(!c.command.includes(SUDO_PW), 'mot de passe dans argv');
  assert.equal(c.stdin, `${SUDO_PW}\n`);
  await R.run(ctx, { ...cfg, sudoPassword: undefined }, 'true', { sudo: true });
  assert.match(w.calls.at(-1).command, /^sudo -n -- /); assert.equal(w.calls.at(-1).stdin, undefined);
  await R.run(ctx, { ...cfg, username: 'root' }, 'true', { sudo: true });
  assert.ok(!/sudo/.test(w.calls.at(-1).command));
  await R.run(ctx, cfg, "echo 'a'\\''b'; echo x");
  assert.ok(w.calls.at(-1).command.includes("sh -c 'echo '\\''a'\\''\\'\\'''\\''b'\\''; echo x'"));
  w.sudoFail = 'sudo: a password is required';
  assert.equal(await rejects(R.run(ctx, { ...cfg, sudoPassword: undefined }, 'true', { sudo: true })), 'SUDO_REQUIRED');
  w.sudoFail = 'Sorry, try again.';
  assert.equal(await rejects(R.run(ctx, cfg, 'true', { sudo: true })), 'SUDO_DENIED');
  w.sudoFail = 'ologicos is not in the sudoers file';
  assert.equal(await rejects(R.run(ctx, cfg, 'true', { sudo: true })), 'SUDO_DENIED');
});

// ── Collecte ────────────────────────────────────────────────────────────────────────────────
test('collecte : snapshot normalisé, deltas, transitions sans répétition, down après 2 échecs', async () => {
  const { w, ctx, events, instance } = setup();
  const inst = instance();
  assert.equal((await C.collect(inst, ctx, { force: true })).status, 'degraded');
  let s = stateOf(inst.id).snapshot;
  assert.deepEqual([s.hostname, s.os.prettyName, s.kernel, s.arch, s.rebootRequired], ['web01', 'Ubuntu 22.04.4 LTS', '5.15.0-91-generic', 'x86_64', true]);
  assert.deepEqual([s.cpu.cores, s.cpu.usagePct, s.cpu.load], [2, null, [0.5, 0.4, 0.3]]); // 1er cycle : pas de delta
  assert.equal(s.mem.total, 8_000_000 * 1024); assert.equal(s.mem.usedPct, 50); assert.equal(s.mem.swap.usedPct, 25);
  assert.deepEqual(s.disks.map((d) => d.mount), ['/', '/data']);
  assert.equal(s.net.length, 1); assert.deepEqual(s.net[0].addrs, ['192.168.1.20/24', 'fe80::1/64']);
  assert.deepEqual(s.temps, [{ label: 'x86_pkg_temp', c: 45 }]);
  const types = () => events.map((e) => e.type.replace('linux-host-monitor.', ''));
  assert.ok(types().includes('reboot-required') && types().includes('disk-high'));
  assert.equal(types().filter((t) => t === 'service-failed').length, 2);

  stateOf(inst.id).prevAt = Date.now() - 10_000;
  w.collect = collectOut({ cpu: [1500, 800, 8200], rx: 11_000, tx: 5_500 });
  await C.collect(inst, ctx, { force: true });
  s = stateOf(inst.id).snapshot;
  assert.ok(s.cpu.usagePct > 50 && s.cpu.usagePct < 100, `cpu ${s.cpu.usagePct}`);
  assert.ok(s.net[0].rxBps > 0 && s.net[0].txBps > 0);
  assert.equal(types().filter((t) => t === 'disk-high').length, 1, 'alerte sur transition seulement');
  assert.equal(types().filter((t) => t === 'service-failed').length, 2);

  w.collect = collectOut({ reboot: 'no', failed: '', df: DF.replace('94%', '40%').replace('46000000', '10000000') });
  await C.collect(inst, ctx, { force: true });
  assert.ok(types().includes('disk-recovered') && types().includes('reboot-cleared') && types().filter((t) => t === 'service-recovered').length === 2);
  assert.equal(stateOf(inst.id).snapshot.status, 'ok');

  w.down = true;
  assert.equal((await C.collect(inst, ctx, { force: true })).status, 'degraded');
  assert.equal((await C.collect(inst, ctx, { force: true })).status, 'down');
  assert.equal(types().filter((t) => t === 'down').length, 1);
  w.down = false; w.collect = 'garbage sans @@end';
  assert.equal((await C.collect(inst, ctx, { force: true })).status, 'down'); // sortie tronquée = échec, pas un snapshot vide
  w.collect = collectOut({ reboot: 'no', failed: '' });
  await C.collect(inst, ctx, { force: true });
  assert.equal(types().filter((t) => t === 'recovered').length, 1);
  assert.ok(!JSON.stringify(events).includes(SUDO_PW) && !JSON.stringify(events).includes('"pw"'));
});

test('service en échec : description et journal joints, expurgés ; SSH en échec ⇒ alerte quand même', async () => {
  const events = [];
  const inst = { id: `logs-${++seq}` };
  const ctx = (exec) => ({ events: { emit: (type, payload) => events.push({ type, payload }) }, connectors: { ssh: { exec } } });
  const snap = { rebootRequired: false, disks: [], failedServices: C.parseFailed(FAILED.split('\n')) };
  const fresh = () => ({ rebootRequired: false, diskHigh: new Set(), failedUnits: new Set() });
  const cfg = V.normConfig({ host: '192.168.1.20', username: 'root', authType: 'password', password: 'pw' });
  const out = 'nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)\nupstream password=hunter2';

  await C.transitions(snap, fresh(), ctx(async () => ({ code: 0, stdout: out, stderr: '', truncated: false })), inst, cfg);
  const nginx = events.find((e) => e.payload.unit === 'nginx.service').payload;
  assert.equal(nginx.summary, 'A high performance web server');
  assert.match(nginx.rawOutput, /Address already in use/);
  assert.ok(!nginx.rawOutput.includes('hunter2') && nginx.rawOutput.includes('[REDACTED]'));

  events.length = 0;
  await C.transitions(snap, fresh(), ctx(async () => { throw Object.assign(new Error('x'), { code: 'CONNECT' }); }), inst, cfg);
  assert.deepEqual(events.map((e) => e.payload), [{ unit: 'nginx.service', summary: 'A high performance web server' }, { unit: 'foo.service', summary: 'Foo daemon' }]);
});

// ── Mises à jour ────────────────────────────────────────────────────────────────────────────
test('audit apt : refresh via sudo, compteurs, cache, événement sécurité sur hausse, échec = stale', async () => {
  const { w, ctx, events, instance } = setup();
  const inst = instance(); const cfg = V.normConfig(inst.config);
  const r = await U.checkUpdates(ctx, inst, cfg, { refresh: true });
  assert.deepEqual([r.manager, r.total, r.security, r.kernel, r.securityKnown], ['apt', 4, 2, 1, true]);
  assert.ok(w.calls.some((c) => /^sudo .*apt-get update/.test(c.command) && /DEBIAN_FRONTEND=noninteractive/.test(c.command)));
  assert.equal(events.filter((e) => e.type.endsWith('security-updates')).length, 1);
  await U.checkUpdates(ctx, inst, cfg, { refresh: false });
  assert.equal(events.filter((e) => e.type.endsWith('security-updates')).length, 1, 'pas de répétition à nombre égal');
  w.aptRefreshCode = 100;
  assert.equal((await U.checkUpdates(ctx, inst, cfg, { refresh: true })).refreshError, 'REFRESH_FAILED');
  w.down = true;
  assert.equal(await rejects(U.checkUpdates(ctx, inst, cfg, {})), 'CONNECT');
  assert.equal(stateOf(inst.id).updates.stale, true); assert.equal(stateOf(inst.id).updates.total, 4);
  w.down = false; w.managers = ''; stateOf(inst.id).pkgBusy = null;
  assert.equal(await rejects(U.checkUpdates(ctx, inst, cfg, {})), 'NO_PACKAGE_MANAGER');
});

test('application : périmètre recoupé avec le cache, commande quotée, streaming, verrou, ré-audit', async () => {
  const { w, ctx, events, instance } = setup();
  const inst = instance(); const cfg = V.normConfig(inst.config);
  await assert.rejects(async () => U.startApply(ctx, inst, cfg, { scope: 'security' }), { code: 'NO_AUDIT' });
  await U.checkUpdates(ctx, inst, cfg, {});
  assert.throws(() => U.startApply(ctx, inst, cfg, { scope: 'selection', packages: ['paquet-inconnu'] }), { code: 'UNKNOWN_PACKAGE' });
  assert.throws(() => U.startApply(ctx, inst, cfg, { scope: 'selection', packages: ['vim; reboot'] }), { code: 'invalid_packages' });
  let release; w.hold = new Promise((r) => { release = r; });
  const run = U.startApply(ctx, inst, cfg, { scope: 'security' });
  assert.throws(() => U.startApply(ctx, inst, cfg, { scope: 'all' }), { code: 'update_in_progress' });
  await new Promise((r) => setTimeout(r, 400));
  release(); w.hold = null;
  const sum = await run.done;
  assert.equal(sum.ok, true); assert.equal(sum.packages, 2);
  assert.match(w.applied, /^apt-get install -y --only-upgrade .* -- 'libssl3' 'openssh-server'$/);
  const out = events.filter((e) => e.type.endsWith('update-output'));
  assert.ok(out.length >= 2 && out.every((e) => e.payload.runId === run.runId && e.opts.persist === false));
  assert.equal(out.at(-1).payload.done, true); assert.equal(out.at(-1).payload.code, 0);
  assert.ok(!JSON.stringify(events).includes(SUDO_PW), 'mot de passe sudo masqué dans le flux');
  assert.ok(events.some((e) => e.type.endsWith('update-finished')));
  assert.equal(stateOf(inst.id).pkgBusy, null);

  assert.equal(U.buildApply('apt', 'all', []), 'apt-get upgrade -y --with-new-pkgs -o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef');
  assert.equal(U.buildApply('dnf', 'security', []), 'dnf upgrade -y --security');
  assert.equal(U.buildApply('dnf', 'selection', ['a', "b'c"]), "dnf upgrade -y -- 'a' 'b'\\''c'");
  assert.equal(U.buildApply('pacman', 'all', []), 'pacman -Syu --noconfirm');
  assert.throws(() => U.buildApply('pacman', 'selection', ['vim']), { code: 'PARTIAL_UPGRADE' });
  assert.throws(() => U.resolveScope({ manager: 'pacman', securityKnown: false, packages: [{ name: 'a' }] }, 'security'), { code: 'SECURITY_UNKNOWN' });
  assert.throws(() => U.resolveScope({ manager: 'apt', securityKnown: true, packages: [{ name: 'a', security: false }] }, 'security'), { code: 'NOTHING_TO_DO' });
  assert.throws(() => U.resolveScope({ manager: 'apt', packages: [] }, 'all'), { code: 'NOTHING_TO_DO' });
  const audit = { checkedAt: new Date().toISOString(), securityKnown: true, packages: [{ name: 'a', security: false }] };
  assert.match(U.knownNothingToDo(audit, 'security'), /No pending security update/);
  assert.equal(U.knownNothingToDo(audit, 'all'), null);
  for (const doubt of [null, { ...audit, stale: true }, { ...audit, securityKnown: false }, { ...audit, checkedAt: '2000-01-01T00:00:00Z' }]) assert.equal(U.knownNothingToDo(doubt, 'security'), null);
});

test('actions : services, logs, processus protégés, redémarrage, sonde de connexion', async () => {
  const { w, ctx, instance } = setup();
  const cfg = V.normConfig(instance().config);
  assert.equal((await A.listServices(ctx, cfg)).length, 2);
  assert.deepEqual(await A.serviceAction(ctx, cfg, 'nginx.service', 'restart'), { unit: 'nginx.service', action: 'restart', active: 'active' });
  assert.equal(await rejects(A.serviceAction(ctx, cfg, 'nginx.service;reboot', 'restart')), 'invalid_unit');
  assert.equal(await rejects(A.serviceAction(ctx, cfg, 'nginx.service', 'mask')), 'invalid_action');
  assert.equal((await A.serviceStatus(ctx, cfg, 'nginx.service')).mainPid, 42);
  assert.match((await A.serviceLogs(ctx, cfg, 'nginx.service', 10)).text, /nginx\[1\]/);
  const top = await A.topProcesses(ctx, cfg, { sort: 'mem' });
  assert.deepEqual(top.map((p) => p.pid), [88, 77, 1]);
  assert.deepEqual(await A.signalProcess(ctx, cfg, 77, 'TERM'), { pid: 77, signal: 'TERM' });
  assert.match(w.killed, /kill -TERM 77$/);
  assert.equal(await rejects(A.signalProcess(ctx, cfg, 1, 'KILL')), 'invalid_pid');
  assert.deepEqual(await A.rebootHost(ctx, cfg), { scheduled: true });
  const p = await A.probe({ host: '10.0.0.5', username: 'ologicos-mon', authType: 'password', password: 'pw', sudoPassword: SUDO_PW }, ctx);
  assert.deepEqual([p.ok, p.distro, p.arch, p.kernel, p.packageManager, p.sudo, p.hostKeySha256], [true, 'Ubuntu 22.04.4 LTS', 'x86_64', '5.15.0-91-generic', 'apt', 'password', 'SHA256:abc']);
  assert.ok(!JSON.stringify(p).includes(SUDO_PW));
});

// ── Loader réel, routes, MCP ────────────────────────────────────────────────────────────────
async function setupServer(o) {
  const { w, ssh } = fakeSsh(o);
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }), connectorOverrides: { ssh } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  return { w, app, admin: await login('admin@x.io'), viewer: await login('viewer@x.io'), url };
}

test('loader réel : manifeste valide, outils MCP, secrets masqués, RBAC, double confirmation, apply 202', async () => {
  const { w, app, admin, viewer, url } = await setupServer();
  const m = (await app.inject({ url: '/api/modules', headers: admin })).json().find((x) => x.id === 'linux-host-monitor');
  assert.equal(m?.status, 'loaded', m?.error);
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  const names = (await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('linux_host_monitor_')).sort();
  assert.deepEqual(names, ['linux_host_monitor_apply_all_updates', 'linux_host_monitor_apply_security_updates', 'linux_host_monitor_check_available_updates', 'linux_host_monitor_get_host_status', 'linux_host_monitor_get_update_run', 'linux_host_monitor_list_processes', 'linux_host_monitor_manage_service', 'linux_host_monitor_poweroff_host', 'linux_host_monitor_reboot_host', 'linux_host_monitor_signal_process']);

  const mk = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'linux-host-monitor', name: 'web01', config: { instanceName: 'web01', host: '10.0.0.5', username: 'ologicos-mon', authType: 'password', password: 'SECRET-PW-1', sudoPassword: 'SECRET-SUDO-2', privateKey: 'SECRET-KEY-3' } } });
  assert.equal(mk.statusCode, 201, mk.body);
  const body = JSON.stringify((await app.inject({ url: '/api/instances', headers: admin })).json());
  for (const s of ['SECRET-PW-1', 'SECRET-SUDO-2', 'SECRET-KEY-3']) assert.ok(!body.includes(s), `${s} fuité`);
  const id = mk.json().id ?? mk.json()._id;
  const base = '/api/modules/linux-host-monitor';
  const call = (method, path, headers, payload) => app.inject({ method, url: `${base}${path}`, headers, payload });

  assert.equal((await call('GET', `/instances/${id}/latest`, viewer)).statusCode, 200);
  assert.equal((await call('GET', `/instances/${id}/processes`, viewer)).statusCode, 200);
  for (const [p, b] of [[`/instances/${id}/updates/check`, {}], [`/instances/${id}/reboot`, { confirm: 'web01', confirmReboot: true }], [`/instances/${id}/services/nginx.service/action`, { action: 'restart' }], [`/instances/${id}/processes/77/signal`, { signal: 'TERM' }], ['/test-connection', { host: 'h', username: 'u' }]]) {
    assert.equal((await call('POST', p, viewer, b)).statusCode, 403, p);
  }
  assert.equal((await call('GET', `/instances/${id}/services/nginx.service/logs`, viewer)).statusCode, 403);
  assert.equal((await call('GET', '/instances/inconnue/latest', admin)).statusCode, 404);
  assert.equal((await app.inject({ url: `${base}/instances/x/latest` })).statusCode, 401);
  assert.equal((await call('POST', `/instances/${id}/services/a%3Breboot.service/action`, admin, { action: 'restart' })).statusCode, 400);
  assert.equal((await call('POST', `/instances/${id}/services/nginx.service/action`, admin, { action: 'mask' })).statusCode, 400);

  // Double confirmation : drapeau + nom d'hôte, vérifiés côté serveur.
  assert.equal((await call('POST', `/instances/${id}/reboot`, admin, { confirm: 'web01' })).statusCode, 400);
  assert.equal((await call('POST', `/instances/${id}/reboot`, admin, { confirm: 'mauvais', confirmReboot: true })).statusCode, 403);
  assert.ok(!w.rebooted);
  assert.equal((await call('POST', `/instances/${id}/reboot`, admin, { confirm: 'web01', confirmReboot: true })).statusCode, 200);
  assert.ok(w.rebooted);

  assert.equal((await call('POST', `/instances/${id}/updates/apply`, admin, { scope: 'security' })).statusCode, 400, 'confirm obligatoire');
  assert.equal((await call('POST', `/instances/${id}/updates/apply`, admin, { scope: 'security', confirm: true })).statusCode, 409, 'pas d\'audit préalable');
  const chk = await call('POST', `/instances/${id}/updates/check`, admin, {});
  assert.equal(chk.statusCode, 200, chk.body); assert.equal(chk.json().updates.security, 2);
  const ap = await call('POST', `/instances/${id}/updates/apply`, admin, { scope: 'security', confirm: true });
  assert.equal(ap.statusCode, 202, ap.body); assert.ok(ap.json().runId);
  assert.equal((await call('POST', `/instances/${id}/updates/apply`, admin, { scope: 'all', confirm: true })).statusCode, 409);
  const tc = await call('POST', '/test-connection', admin, { host: '10.0.0.5', username: 'ologicos-mon', authType: 'password', password: 'x' });
  assert.equal(tc.json().packageManager, 'apt');
});

test('MCP : outils d\'action masqués aux clés en lecture seule ; handlers lecture/écriture', async () => {
  const { app, admin, url } = await setupServer();
  const key = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ro' } })).json();
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key.key ?? key.token ?? key.secret}` } } }));
  cleanups.push(() => c.close());
  const names = (await c.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('linux_host_monitor_get_host_status') && names.includes('linux_host_monitor_check_available_updates'));
  assert.ok(!names.includes('linux_host_monitor_apply_security_updates') && !names.includes('linux_host_monitor_apply_all_updates') && !names.includes('linux_host_monitor_manage_service') && !names.includes('linux_host_monitor_reboot_host'));
});

test('handlers MCP : statut, mises à jour, application (confirm), service (audité)', async () => {
  const { w, ctx, events, instance } = setup();
  const mctx = { ...ctx, instance: instance() };
  const st = await M.getHostStatus({}, mctx);
  assert.deepEqual([st.hostname, st.os, st.rebootRequired, st.failedServices.length, st.mainDiskPct], ['web01', 'Ubuntu 22.04.4 LTS', true, 2, 94.1]);
  assert.ok(!JSON.stringify(st).includes('pw'));
  const up = await M.checkAvailableUpdates({}, mctx);
  assert.deepEqual([up.total, up.security.length, up.other.length], [4, 2, 2]);
  assert.equal((await M.checkAvailableUpdates({ securityOnly: true }, mctx)).other.length, 0);
  assert.ok(!w.calls.some((c) => /apt-get update/.test(c.command)), 'lecture seule : aucun rafraîchissement');
  await assert.rejects(M.applySecurityUpdates({ confirm: false }, mctx), { message: 'CONFIRM_REQUIRED' });
  const ap = await M.applySecurityUpdates({ confirm: true }, mctx);
  assert.deepEqual([ap.ok, ap.packages, ap.code], [true, 2, 0]);
  const done = await M.getUpdateRun({ runId: ap.runId }, mctx); // résultat relisible après la fin
  assert.deepEqual([done.status, done.ok, done.code], ['done', true, 0]);
  assert.equal((await M.getUpdateRun({ runId: 'autre' }, mctx)).status, 'unknown');
  const before = w.calls.length;
  await M.getHostStatus({ fresh: true }, mctx);
  assert.ok(w.calls.length > before, 'fresh : nouvelle collecte');
  const down = { ...mctx, connectors: { ssh: { exec: async () => { throw Object.assign(new Error('x'), { code: 'CONNECT' }); } } } };
  await assert.rejects(M.getHostStatus({ fresh: true }, down), { message: 'UNAVAILABLE' }, 'jamais l’ancien relevé');

  await M.checkAvailableUpdates({}, mctx);
  const audited = w.calls.length;
  await M.checkAvailableUpdates({}, mctx);
  assert.equal(w.calls.length, audited, 'sans fresh : audit mémorisé');
  await M.checkAvailableUpdates({ fresh: true }, mctx);
  assert.ok(w.calls.length > audited, 'fresh : nouvel audit');
  await M.manageService({ serviceName: 'nginx.service', action: 'restart' }, mctx);
  assert.equal((await M.manageService({ serviceName: 'nginx.service', action: 'status' }, mctx)).active, 'active');
  assert.match((await M.manageService({ serviceName: 'nginx.service', action: 'logs', lines: 5 }, mctx)).text, /started/);
  await assert.rejects(M.manageService({ serviceName: 'x;y.service', action: 'restart' }, mctx), { message: 'invalid_unit' });
  const audits = events.filter((e) => e.type === 'linux-host-monitor.action');
  assert.ok(audits.length >= 2 && audits.every((e) => !JSON.stringify(e).includes(SUDO_PW)));
});

test('handler MCP : toutes les mises à jour (confirm exigé, apt-get upgrade, audité all)', async () => {
  const { w, ctx, events, instance } = setup();
  const mctx = { ...ctx, instance: instance() };
  await assert.rejects(M.applyAllUpdates({ confirm: false }, mctx), { message: 'CONFIRM_REQUIRED' });
  assert.equal(w.calls.length, 0);
  const ap = await M.applyAllUpdates({ confirm: true }, mctx);
  assert.deepEqual([ap.ok, ap.scope, ap.packages, ap.code], [true, 'all', 4, 0]);
  assert.ok(w.calls.some((c) => /apt-get upgrade -y --with-new-pkgs/.test(c.command)));
  assert.ok(!w.calls.some((c) => /--only-upgrade/.test(c.command)));
  assert.match(JSON.stringify(events.filter((e) => e.type === 'linux-host-monitor.action')), /all:4/);
});

test('handler MCP reboot : nom d\'hôte exact exigé, aucune commande sinon ; audité sans secret', async () => {
  const { w, ctx, events, instance } = setup();
  const mctx = { ...ctx, instance: instance() };
  for (const confirmHostname of [undefined, '', 'web02', 'WEB01', 'web01 ']) {
    await assert.rejects(M.rebootHost({ confirmHostname }, mctx), { message: 'FORBIDDEN' }, String(confirmHostname));
  }
  assert.ok(!w.rebooted); assert.equal(w.calls.length, 0);
  assert.deepEqual(await M.rebootHost({ confirmHostname: 'web01' }, mctx), { instanceId: mctx.instance.id, scheduled: true });
  assert.ok(w.rebooted);
  const audits = events.filter((e) => e.type === 'linux-host-monitor.action').map((e) => e.payload.result);
  assert.deepEqual(audits, [...Array(5).fill('FORBIDDEN'), 'ok']);
  assert.ok(!JSON.stringify(events).includes(SUDO_PW));
});

test('handlers MCP : processus (lecture) et signal (confirm exigé, protégés refusés, audité sans secret)', async () => {
  const { ctx, events, instance } = setup();
  const mctx = { ...ctx, instance: instance() };
  const top = await M.listProcesses({ sort: 'mem', limit: 2 }, mctx);
  assert.deepEqual([top.count, top.sort, top.processes[0].command, top.processes[0].pid], [2, 'mem', 'mongod', 88]);
  assert.equal((await M.listProcesses({}, mctx)).sort, 'cpu');
  await assert.rejects(M.signalProcess({ pid: 77, signal: 'TERM' }, mctx), { message: 'CONFIRM_REQUIRED' });
  await assert.rejects(M.signalProcess({ pid: 1, confirm: true }, mctx), { message: 'invalid_pid' });
  await assert.rejects(M.signalProcess({ pid: 77, signal: 'HUP', confirm: true }, mctx), { message: 'invalid_signal' });
  assert.deepEqual(await M.signalProcess({ pid: 77, confirm: true }, mctx), { instanceId: mctx.instance.id, pid: 77, signal: 'TERM' });
  const audits = events.filter((e) => e.type === 'linux-host-monitor.action');
  assert.ok(audits.some((e) => /signal/.test(JSON.stringify(e))) && audits.every((e) => !JSON.stringify(e).includes(SUDO_PW)));
});
