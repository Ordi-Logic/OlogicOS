// Module windows : validation, collecte (fixtures au format PowerShell 5.1), transitions d'alertes, transports,
// routes (RBAC, audit, injection) et MCP. Fixtures synthétiques : non capturées sur un vrai hôte Windows.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import * as V from '../../../modules-pro/windows/backend/validate.js';
import * as T from '../../../modules-pro/windows/backend/telemetryScript.js';
import * as C from '../../../modules-pro/windows/backend/collector.js';
import * as S from '../../../modules-pro/windows/backend/sshTransport.js';
import * as A from '../../../modules-pro/windows/backend/actions.js';
import * as M from '../../../modules-pro/windows/backend/mcp.js';
import * as U from '../../../modules-pro/windows/backend/updates.js';
import { defineLine, FUNCTIONS } from '../../../modules-pro/windows/backend/updateFunctions.js';
import { checkUpdates as updatesJob } from '../../../modules-pro/windows/backend/jobs.js';
import { stateOf, forget } from '../../../modules-pro/windows/backend/state.js';
import { classify } from '../../../modules/incident-center/backend/classify.js';
import { detectServices } from '../../../modules-homelab/network-scanner/backend/serviceFingerprinter.js';
import { specialistOfTool } from '../../../modules/ologicos-copilot/backend/specialists.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const PW = 'S3cr3t-Win-PW';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });
let seq = 0;

const NOW = Date.parse('2026-12-16T12:00:00Z');
const date = (ms) => `/Date(${ms})/`;
const NOT_FOUND = 'PathNotFound,Microsoft.PowerShell.Commands.GetItemPropertyCommand';
const svc = (Name, State, StartMode) => ({ Name, DisplayName: `${Name} service`, State, StartMode, StartName: 'LocalSystem' });
const ev = (RecordId, Level, LogName = 'System') => ({ TimeCreated: date(NOW - 60_000), LogName, ProviderName: 'disk', Id: 7, Level, RecordId, Message: 'Bad block on device' });

function world(o = {}) {
  const w = {
    cpu: 20, freeKb: 8 * 1024 * 1024, cFree: 60, reboot: false,
    services: [svc('Spooler', 'Running', 'Auto'), svc('W32Time', 'Running', 'Manual'), svc('sppsvc', 'Stopped', 'Auto')],
    events: [ev(100, 2)], down: false, calls: [], actionErrors: [], ...o,
    // Réponses des fonctions Ologic*, par nom : { text?, errors?, gate? (promesse à attendre), throws? (code) }
    fn: {},
  };
  const out = (v) => ({ text: JSON.stringify(v), errors: [] });
  w.section = (key) => {
    switch (key) {
      case 'os': return out({ CSName: 'SRV-AD01', Caption: 'Microsoft Windows Server 2022 Standard ', Version: '10.0.20348', BuildNumber: '20348', OSArchitecture: '64 bits', LastBootUpTime: date(NOW - 90_000_000), LocalDateTime: { value: date(NOW), DateTime: 'x' }, TotalVisibleMemorySize: 16 * 1024 * 1024, FreePhysicalMemory: w.freeKb });
      case 'computer': return out({ Domain: 'corp.local', NumberOfLogicalProcessors: 4 });
      case 'cpu': return out({ LoadPercentage: w.cpu });
      case 'disks': return out([{ DeviceID: 'D:', VolumeName: 'Data', Size: 500 * 2 ** 30, FreeSpace: 400 * 2 ** 30 }, { DeviceID: 'C:', VolumeName: null, Size: 100 * 2 ** 30, FreeSpace: w.cFree * 2 ** 30 }]);
      case 'net': return out({ Description: 'Intel NIC', IPAddress: ['192.168.1.10', 'fe80::1'], MACAddress: '00:11:22:33:44:55' });
      case 'services': return out(w.services);
      case 'eventsSystem': return out(w.events);
      case 'eventsApplication': return { text: '', errors: ['NoMatchingEventsFound,Microsoft.PowerShell.Commands.GetWinEventCommand'] };
      case 'processes': return out([{ Name: '_Total', IDProcess: 0, PercentProcessorTime: 400, WorkingSetPrivate: 1 }, { Name: 'sqlservr', IDProcess: 42, PercentProcessorTime: 120, WorkingSetPrivate: 2 * 2 ** 30 }, ...[1, 2, 3, 4, 5].map((i) => ({ Name: `p${i}`, IDProcess: i, PercentProcessorTime: i, WorkingSetPrivate: 2 ** 20 }))]);
      case 'rebootCbs': return { text: '', errors: w.reboot ? [] : [NOT_FOUND] };
      case 'rebootWu': return { text: '', errors: [NOT_FOUND] };
      case 'rebootRename': return { text: '', errors: [NOT_FOUND] };
      default: return { text: '', errors: [] };
    }
  };
  w.winrm = {
    async run(target, pipelines) {
      w.calls.push({ target, pipelines });
      if (w.down) throw Object.assign(new Error(`connexion ${target.password}`), { code: w.down });
      if (/Ologic/.test(pipelines[0][0].name)) {
        const r = w.fn[pipelines[0][0].name] ?? {};
        if (r.gate) await r.gate;
        if (r.throws) throw Object.assign(new Error(`x ${target.password}`), { code: r.throws });
        return [{ output: r.text ? [r.text] : [], errors: r.errors ?? [] }];
      }
      return pipelines.map((p) => {
        const first = p[0];
        if (/^(Start|Stop|Restart)-Service$/.test(first.name)) return { output: [], errors: w.actionErrors };
        if (first.params?.Filter?.startsWith('Name=')) return { output: [JSON.stringify({ Name: 'Spooler', State: 'Running' })], errors: [] };
        const s = T.SECTIONS.find((x) => JSON.stringify(x.commands) === JSON.stringify(p));
        const r = w.section(s.key);
        return { output: r.text ? [r.text] : [], errors: r.errors };
      });
    },
    certFingerprint: async () => 'ab'.repeat(32),
  };
  return w;
}

function setup(o) {
  const w = world(o);
  const events = [];
  const ctx = { moduleId: 'windows', connectors: { winrm: w.winrm }, events: { emit: (type, payload, opts) => events.push({ type, payload, opts }) }, logger: {}, db: null };
  const id = `win-${++seq}`;
  const config = { host: '10.0.0.7', username: 'svc_ologicos', password: PW };
  const instance = (c = {}) => ({ id, name: 'SRV-AD01', config: { ...config, ...c } });
  cleanups.push(() => forget(id));
  const run = (c) => C.collect(instance(c), ctx, { force: true, now: NOW });
  const alerts = () => events.filter((e) => !['windows.metrics', 'windows.action'].includes(e.type)).map((e) => e.type);
  return { w, ctx, events, instance, run, alerts, id };
}

// ── Validation ──────────────────────────────────────────────────────────────────────────────
test('validate : défauts, endpoint JEA, endpoint standard, authentification', () => {
  const base = { host: 'srv.lan', username: 'svc_ologicos', password: 'x' };
  const cfg = V.normConfig(base);
  assert.deepEqual([cfg.transport, cfg.winrm.port, cfg.winrm.useSsl, cfg.winrm.insecure, cfg.winrm.auth, cfg.winrm.configurationName, cfg.pollMs], ['winrm', 5986, true, true, 'negotiate', 'OlogicOS-Monitoring', 60_000]);
  assert.equal(V.normConfig({ ...base, winrmConfigurationName: '' }).winrm.configurationName, '');
  assert.equal(V.normConfig({ ...base, winrmCertSha256: 'none' }).winrm.certSha256, undefined);
  assert.equal(V.normConfig({ ...base, username: 'CORP\\svc' }).username, 'CORP\\svc');
  assert.throws(() => V.normConfig({ ...base, winrmAuthType: 'kerberos' }), { code: 'AUTH_UNSUPPORTED' });
  assert.throws(() => V.normConfig({ ...base, host: 'a;b' }), { code: 'invalid_target' });
  assert.throws(() => V.normConfig({ ...base, password: V.MASK }), { code: 'invalid_auth' });
  assert.throws(() => V.normConfig({ host: 'a', username: 'u', authType: 'privateKey', privateKey: 'k' }), { code: 'invalid_auth' }, 'clé SSH refusée en WinRM');
  assert.equal(V.normConfig({ host: 'a', username: 'u', transport: 'ssh', authType: 'privateKey', privateKey: 'k' }).privateKey, 'k');
  assert.deepEqual(V.parseServiceList('Spooler, W32Time, MSSQLSERVER, W3SVC, DNS, NTDS, bad;name, *'), ['Spooler', 'W32Time', 'MSSQLSERVER', 'W3SVC', 'DNS', 'NTDS']);
});

test('validate : noms de service (jokers, injection, services protégés)', () => {
  for (const ok of ['Spooler', 'MSSQL$SQLEXPRESS', 'W3SVC', 'My App Service']) assert.equal(V.checkService(ok, 'restart'), ok);
  for (const bad of ['*', 'Win*', 'S?ooler', '[W]inRM', "a'b", 'a;b', 'a|b', 'a`b', ' WinRM', 'WinRM ', '', '../x', 'a\nb', 'a,b']) assert.throws(() => V.checkService(bad, 'stop'), { code: 'invalid_service' }, bad);
  for (const p of ['WinDefend', 'windefend', 'WINRM', 'EventLog']) {
    assert.throws(() => V.checkService(p, 'stop'), { code: 'PROTECTED_SERVICE' }, p);
    assert.throws(() => V.checkService(p, 'restart'), { code: 'PROTECTED_SERVICE' }, p);
    assert.equal(V.checkService(p, 'start'), p);
  }
  assert.throws(() => V.checkService('Spooler', 'delete'), { code: 'invalid_action' });
});

// ── Sections de collecte ────────────────────────────────────────────────────────────────────
test('collecte : uniquement les cmdlets autorisées par le profil JEA, sans script', () => {
  const allowed = new Set(['Get-CimInstance', 'Get-WinEvent', 'Get-Counter', 'Get-ItemProperty', 'ConvertTo-Json']);
  for (const s of T.SECTIONS) for (const c of s.commands) assert.ok(allowed.has(c.name), `${s.key}: ${c.name}`);
});

test('collecte : pas de Select-Object, bridé en session RestrictedRemoteServer (régression)', () => {
  for (const s of [...T.SECTIONS, ...T.serviceActionSections('Spooler', 'restart')]) {
    assert.ok(!s.commands.some((c) => c.name === 'Select-Object'), s.key);
    const last = s.commands.at(-1);
    if (s.key !== 'action') assert.deepEqual(last, { name: 'ConvertTo-Json', params: { Compress: true, Depth: 1 } }, s.key);
  }
});

test('test de connexion : collecte complète, erreurs normales ignorées, section refusée signalée', async () => {
  const t = setup();
  assert.equal((await A.probe(t.instance().config, t.ctx)).detail, undefined);
  assert.equal(t.w.calls[0].pipelines.length, T.SECTIONS.length);
  const section = t.w.section;
  t.w.section = (key) => (key === 'services' ? { text: '', errors: ['CommandNotFoundException'] } : section(key));
  const r = await A.probe(t.instance().config, t.ctx);
  assert.deepEqual([r.ok, r.detail], [true, 'services -> CommandNotFoundException']);
});

test('transport SSH : une ligne par section, apostrophes doublées, sortie découpée par marqueurs', () => {
  const script = T.renderScript([{ key: 'x', commands: [{ name: 'Get-ItemProperty', params: { Path: 'HKLM:\\a\'b\u2019c' } }] }]);
  assert.match(script, /Get-ItemProperty -Path 'HKLM:\\a''b\u2019\u2019c'/);
  assert.equal(script.split('\n').filter((l) => l.includes('Get-ItemProperty')).length, 1);
  const secs = [{ key: 'os' }, { key: 'rebootWu' }];
  const out = S.parseSections(`bruit\r\n@@ologicos:os:\r\n{"CSName":"A"}\r\n@@ologicos:rebootWu:${NOT_FOUND}\r\n@@ologicos:end:\r\n`, secs);
  assert.deepEqual(out, { os: { text: '{"CSName":"A"}', errors: [] }, rebootWu: { text: '', errors: [NOT_FOUND] } });
  assert.throws(() => S.parseSections('@@ologicos:os:\n{"CSName"', secs), { code: 'PROTOCOL' }, 'sortie tronquée');
});

test('transport SSH : commande fixe, script et cible par ctx.connectors.ssh', async () => {
  let seen;
  const ctx = { connectors: { ssh: { exec: async (target, command, opts) => { seen = { target, command, opts }; return { stdout: '@@ologicos:os:\n{"CSName":"WS1","Caption":"Windows 11 Pro"}\n@@ologicos:end:\n', truncated: false }; }, hostKey: async () => ({ sha256: 'SHA256:abc' }) } } };
  const r = await A.probe({ host: '10.0.0.9', username: 'ops', transport: 'ssh', authType: 'privateKey', privateKey: 'ED25519-KEY' }, ctx);
  assert.deepEqual([r.ok, r.hostname, r.os, r.fingerprint], [true, 'WS1', 'Windows 11 Pro', 'SHA256:abc']);
  assert.equal(seen.command, S.COMMAND);
  assert.ok(!seen.command.includes('10.0.0.9') && seen.opts.stdin.includes('Win32_OperatingSystem'));
  assert.equal(seen.target.privateKey, 'ED25519-KEY');
});

// ── Snapshot ────────────────────────────────────────────────────────────────────────────────
test('snapshot : OS, uptime, mémoire, volumes, réseau, processus, événements', () => {
  const w = world();
  const sec = Object.fromEntries(T.SECTIONS.map((s) => [s.key, w.section(s.key)]));
  const s = C.buildSnapshot(sec, V.normConfig({ host: 'a', username: 'u', password: 'p', monitoredServices: 'spooler, Absent' }), NOW);
  assert.deepEqual([s.hostname, s.domain, s.os.name, s.os.build, s.uptimeSec], ['SRV-AD01', 'corp.local', 'Microsoft Windows Server 2022 Standard', '20348', 90_000]);
  assert.deepEqual(s.memory, { totalMb: 16384, freeMb: 8192, usedPct: 50 });
  assert.deepEqual(s.disks.map((d) => [d.drive, d.sizeGb, d.freePct, d.usedPct]), [['C:', 100, 60, 40], ['D:', 500, 80, 20]]);
  assert.deepEqual(s.net, [{ name: 'Intel NIC', mac: '00:11:22:33:44:55', ipv4: ['192.168.1.10'] }]);
  assert.equal(s.processes.length, 5);
  assert.deepEqual(s.processes[0], { name: 'sqlservr', pid: 42, cpuPct: 30, memoryMb: 2048 });
  assert.deepEqual(s.monitored.map((m) => [m.name, m.state]), [['Spooler', 'Running'], ['Absent', null]]);
  assert.equal(s.events.length, 1);
  assert.deepEqual(s.partial, [], 'aucun événement applicatif = pas une collecte partielle');
  assert.equal(s.rebootPending, false);
});

test('snapshot : sources de redémarrage en attente', () => {
  const w = world();
  const sec = Object.fromEntries(T.SECTIONS.map((s) => [s.key, w.section(s.key)]));
  const cfg = V.normConfig({ host: 'a', username: 'u', password: 'p' });
  const reasons = (patch) => C.buildSnapshot({ ...sec, ...patch }, cfg, NOW).rebootReasons;
  assert.deepEqual(reasons({ rebootCbs: { text: '', errors: [] } }), ['servicing']);
  assert.deepEqual(reasons({ rebootWu: { text: '{"PSChildName":"RebootRequired"}', errors: [] } }), ['windowsUpdate']);
  assert.deepEqual(reasons({ rebootRename: { text: '{"PendingFileRenameOperations":["\\\\??\\\\C:\\\\x",""]}', errors: [] } }), ['fileRename']);
  assert.deepEqual(reasons({ rebootRename: { text: '{"PendingFileRenameOperations":[]}', errors: [] } }), []);
});

test('snapshot : section OS refusée ou illisible → code, jamais de texte brut', () => {
  const cfg = V.normConfig({ host: 'a', username: 'u', password: 'p' });
  assert.throws(() => C.buildSnapshot({ os: { text: '', errors: ['CommandNotFoundException'] } }, cfg, NOW), { code: 'COLLECT_DENIED' });
  assert.throws(() => C.buildSnapshot({ os: { text: '<html>', errors: [] } }, cfg, NOW), { code: 'PROTOCOL' });
});

// ── Transitions ─────────────────────────────────────────────────────────────────────────────
test('hôte sain : aucune alerte (sppsvc arrêté est normal)', async () => {
  const t = setup();
  assert.deepEqual(await t.run(), { status: 'ok' });
  assert.deepEqual(t.alerts(), []);
});

test('CPU et RAM : une émission au franchissement, hystérésis au retour', async () => {
  const t = setup();
  t.w.cpu = 95; t.w.freeKb = 1024 * 1024;
  assert.deepEqual(await t.run(), { status: 'degraded' });
  assert.deepEqual(t.alerts(), ['windows.cpu.high', 'windows.memory.high']);
  t.w.cpu = 88; await t.run();
  assert.equal(t.alerts().length, 2, '88 % est dans la bande d\'hystérésis');
  t.w.cpu = 40; t.w.freeKb = 8 * 1024 * 1024; await t.run();
  assert.deepEqual(t.alerts().slice(2), ['windows.cpu.recovered', 'windows.memory.recovered']);
});

test('disque : seuil de l\'instance, une entité par lecteur', async () => {
  const t = setup();
  t.ctx.getInstanceAlertThreshold = async (_id, key) => (key === 'windows.disk.low' ? 30 : null);
  t.w.cFree = 25; await t.run();
  const low = t.events.find((e) => e.type === 'windows.disk.low');
  assert.deepEqual(low.payload, { entity: { id: 'C:' }, drive: 'C:', freePct: 25, threshold: 30 });
  t.w.cFree = 50; await t.run();
  assert.deepEqual(t.alerts(), ['windows.disk.low', 'windows.disk.recovered']);
});

test('services : Auto arrêté, surveillé arrêté, option désactivable', async () => {
  const t = setup();
  t.w.services = [svc('Spooler', 'Stopped', 'Auto'), svc('W32Time', 'Stopped', 'Manual')];
  await t.run({ monitoredServices: 'W32Time' });
  assert.deepEqual(t.events.filter((e) => e.type === 'windows.service.stopped').map((e) => e.payload.service).sort(), ['Spooler', 'W32Time']);
  t.w.services = [svc('Spooler', 'Running', 'Auto'), svc('W32Time', 'Stopped', 'Manual')];
  await t.run({ monitoredServices: 'W32Time' });
  assert.deepEqual(t.events.filter((e) => e.type === 'windows.service.recovered').map((e) => e.payload.service), ['Spooler']);
  const off = setup({ services: [svc('Spooler', 'Stopped', 'Auto')] });
  await off.run({ alertOnAllAutoServices: false });
  assert.deepEqual(off.alerts(), []);
});

test('journal : le premier cycle sert de référence, seuls les nouveaux Critiques alertent, sans message', async () => {
  const t = setup({ events: [ev(100, 1)] });
  await t.run();
  assert.deepEqual(t.alerts(), []);
  t.w.events = [ev(102, 2), ev(101, 1), ev(100, 1)];
  await t.run();
  const e = t.events.filter((x) => x.type === 'windows.eventlog.critical');
  assert.equal(e.length, 1); assert.equal(e[0].payload.count, 1);
  assert.ok(!JSON.stringify(e).includes('Bad block'));
  await t.run();
  assert.equal(t.alerts().length, 1);
});

test('redémarrage en attente : info persistée puis levée', async () => {
  const t = setup({ reboot: true });
  await t.run();
  assert.deepEqual(t.events.find((e) => e.type === 'windows.reboot.pending').opts, { instanceId: t.id, severity: 'info', persist: true });
  t.w.reboot = false; await t.run();
  assert.deepEqual(t.alerts(), ['windows.reboot.pending', 'windows.reboot.cleared']);
});

test('hôte injoignable : offline au 3e échec, une seule fois, online au retour', async () => {
  const t = setup();
  t.w.down = 'TIMEOUT';
  assert.deepEqual(await t.run(), { status: 'degraded' });
  assert.deepEqual(await t.run(), { status: 'degraded' });
  assert.deepEqual(t.alerts(), []);
  assert.deepEqual(await t.run(), { status: 'down' });
  await t.run();
  assert.deepEqual(t.alerts(), ['windows.host.offline']);
  assert.ok(!JSON.stringify([t.events, stateOf(t.id).snapshot]).includes(PW));
  t.w.down = false;
  assert.deepEqual(await t.run(), { status: 'ok' });
  assert.deepEqual(t.alerts(), ['windows.host.offline', 'windows.host.online']);
});

test('espacement : un tick avant pollingIntervalSec ne contacte pas l\'hôte', async () => {
  const t = setup();
  await C.collect(t.instance(), t.ctx, { now: NOW });
  assert.deepEqual(await C.collect(t.instance(), t.ctx, { now: NOW + 5000 }), { status: 'unknown' });
  assert.equal(t.w.calls.length, 1);
});

// ── incident-center : chaque alerte avec rétablissement partage sa clé de règle ─────────────
test('incident-center : alertes et rétablissements se correspondent', () => {
  const k = (type, severity = 'info') => classify({ type, severity, payload: { entity: { id: 'e' } } });
  for (const [alert, recovery] of [['windows.host.offline', 'windows.host.online'], ['windows.cpu.high', 'windows.cpu.recovered'], ['windows.memory.high', 'windows.memory.recovered'], ['windows.disk.low', 'windows.disk.recovered'], ['windows.service.stopped', 'windows.service.recovered']]) {
    assert.equal(k(alert, 'warning').kind, 'alert', alert);
    assert.equal(k(recovery).kind, 'recovery', recovery);
    assert.equal(k(alert, 'warning').ruleKey, k(recovery).ruleKey, alert);
  }
  assert.equal(k('windows.service.stopped').severity, 'critical');
  assert.equal(k('windows.reboot.pending').kind, 'ignore');
  assert.equal(k('jellyfin.session.stopped').kind, 'ignore');
});

// ── Découverte réseau et Co-Pilote ──────────────────────────────────────────────────────────
test('network-scanner : WinRM 5986 et bannière OpenSSH for Windows', async () => {
  const ctx = { connectors: {
    rest: { request: async (o) => { assert.equal(o.path, '/wsman'); return { status: 405, headers: { server: 'Microsoft-HTTPAPI/2.0' }, body: '' }; } },
    net: { tcpProbe: async () => ({ state: 'closed' }) },
  } };
  const found = await detectServices('10.0.0.7', [{ port: 5986 }, { port: 22, banner: 'SSH-2.0-OpenSSH_for_Windows_9.5' }], ctx, { installed: new Set(['windows']), probeUnscanned: false });
  assert.deepEqual(found.map((f) => [f.port, f.sigId, f.prefill.config.transport]), [[22, 'windows-openssh', 'ssh'], [5986, 'windows-winrm', 'winrm']]);
  const linux = await detectServices('10.0.0.8', [{ port: 22, banner: 'SSH-2.0-OpenSSH_9.6p1 Ubuntu-3' }], ctx, { installed: new Set(['windows']), probeUnscanned: false });
  assert.deepEqual(linux, []);
});

test('Co-Pilote : les outils windows_* reviennent au spécialiste infra', () => {
  assert.equal(specialistOfTool({ moduleId: 'windows', name: 'windows_get_host_status' }), 'infra');
});

// ── Actions et MCP ──────────────────────────────────────────────────────────────────────────
test('action de service : cmdlet structurée puis relecture ; refus sans appel à l\'hôte', async () => {
  const t = setup();
  const cfg = V.normConfig(t.instance().config);
  assert.deepEqual(await A.serviceAction(t.ctx, cfg, 'Spooler', 'restart'), { ok: true, service: 'Spooler', action: 'restart', state: 'Running' });
  assert.deepEqual(t.w.calls[0].pipelines[0], [{ name: 'Restart-Service', params: { Name: 'Spooler' } }]);
  assert.equal(t.w.calls[0].target.configurationName, 'OlogicOS-Monitoring');
  await assert.rejects(A.serviceAction(t.ctx, cfg, 'WinDefend', 'stop'), { code: 'PROTECTED_SERVICE' });
  assert.equal(t.w.calls.length, 1);
  t.w.actionErrors = ['NoServiceFoundForGivenName,Microsoft.PowerShell.Commands.RestartServiceCommand'];
  await assert.rejects(A.serviceAction(t.ctx, cfg, 'Nope', 'restart'), { code: 'NOT_FOUND' });
});

test('handlers MCP : statut, journal, service audité', async () => {
  const t = setup();
  const mctx = { ...t.ctx, instance: t.instance() };
  const st = await M.getHostStatus({}, mctx);
  assert.equal(st.hostname, 'SRV-AD01');
  assert.ok(!JSON.stringify(st).includes(PW));
  assert.equal((await M.getEventLog({}, mctx)).events[0].provider, 'disk');
  await M.manageService({ serviceName: 'Spooler', action: 'start' }, mctx);
  await assert.rejects(M.manageService({ serviceName: 'WinRM', action: 'stop' }, mctx), { message: 'PROTECTED_SERVICE' });
  assert.deepEqual(t.events.filter((e) => e.type === 'windows.action').map((e) => e.payload.result), ['ok', 'PROTECTED_SERVICE']);
  assert.deepEqual((await M.getTopologyFacts({}, mctx)).devices[0].macs, ['00:11:22:33:44:55']);
});

test('test de connexion refusé : diagnostic étage par étage, identifiants seuls', async () => {
  const t = setup();
  const seen = [];
  t.ctx.connectors.winrm = { run: async (_target, pipelines) => {
    seen.push(pipelines.map((p) => p.map((c) => c.name)));
    return pipelines.map((p) => (p.some((c) => c.name === 'ConvertTo-Json')
      ? { output: [], errors: ['CommandNotFoundException<script>'] }
      : { output: ['SECRET-HOST-DATA'], errors: [] }));
  } };
  const r = await A.probe(t.instance().config, t.ctx);
  assert.deepEqual(r, { ok: false, error: 'COLLECT_DENIED', detail: [
    'winrm OlogicOS-Monitoring',
    'Get-CimInstance -> OK',
    '| ConvertTo-Json -> CommandNotFoundExceptionscript',
  ].join('\n') });
  assert.deepEqual(seen[1], [['Get-CimInstance'], ['Get-CimInstance', 'ConvertTo-Json']]);
});

// ── Loader réel, routes, MCP ────────────────────────────────────────────────────────────────
test('loader réel : manifeste, outils MCP, secrets masqués, RBAC, audit, test-connection', async () => {
  const w = world();
  const repos = memoryRepos();
  const hash = await hashPassword('correct-horse');
  for (const role of ['admin', 'operator', 'viewer']) await repos.users.create({ email: `${role}@x.io`, passwordHash: hash, role });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }), connectorOverrides: { winrm: w.winrm } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const login = async (role) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${role}@x.io`, password: 'correct-horse' } })).json().accessToken}` });
  const [admin, operator, viewer] = [await login('admin'), await login('operator'), await login('viewer')];

  const m = (await app.inject({ url: '/api/modules', headers: admin })).json().find((x) => x.id === 'windows');
  assert.equal(m?.status, 'loaded', m?.error);
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${app.server.address().port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  assert.deepEqual((await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('windows_')).sort(), ['windows_check_updates', 'windows_get_event_log', 'windows_get_host_status', 'windows_get_topology_facts', 'windows_install_updates', 'windows_manage_service', 'windows_reboot_host']);

  const mk = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'windows', name: 'ad01', config: { instanceName: 'ad01', host: '10.0.0.7', username: 'svc_ologicos', password: PW } } });
  assert.equal(mk.statusCode, 201, mk.body);
  assert.ok(!(await app.inject({ url: '/api/instances', headers: admin })).body.includes(PW));
  const id = mk.json().id ?? mk.json()._id;
  cleanups.push(() => forget(String(id)));
  const call = (method, path, headers, payload) => app.inject({ method, url: `/api/modules/windows${path}`, headers, payload });

  assert.equal((await call('GET', `/instances/${id}/latest`, viewer)).statusCode, 200);
  assert.equal((await call('GET', `/instances/${id}/history`, viewer)).statusCode, 200);
  assert.equal((await call('GET', `/instances/${id}/services`, viewer)).json().services.length, 3);
  assert.equal((await call('GET', '/instances/inconnue/latest', admin)).statusCode, 404);
  assert.equal((await app.inject({ url: `/api/modules/windows/instances/${id}/latest` })).statusCode, 401);

  assert.equal((await call('POST', `/${id}/services/Spooler/restart`, viewer, {})).statusCode, 403);
  assert.equal((await call('POST', `/instances/${id}/collect`, viewer, {})).statusCode, 403);
  const before = w.calls.length;
  assert.equal((await call('POST', `/${id}/services/a%3BStop-Computer/restart`, admin, {})).statusCode, 400);
  assert.equal((await call('POST', `/${id}/services/*/stop`, admin, {})).statusCode, 400);
  assert.equal((await call('POST', `/${id}/services/WinDefend/stop`, admin, {})).statusCode, 403);
  assert.equal((await call('POST', `/${id}/services/Spooler/delete`, admin, {})).statusCode, 400);
  assert.equal((await call('POST', '/inconnue/services/Spooler/restart', admin, {})).statusCode, 404);
  assert.equal(w.calls.length, before, 'aucun refus n\'a atteint l\'hôte');
  const ok = await call('POST', `/${id}/services/Spooler/restart`, operator, {});
  assert.equal(ok.statusCode, 200, ok.body);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(JSON.stringify(repos.audit._all).includes('windows.service.restart'), 'audit du cœur');

  // Mises à jour et redémarrage : RBAC, audit, verrou.
  w.fn['Get-OlogicWindowsUpdates'] = { text: JSON.stringify([kb('5034441', 'Critical')]) };
  assert.equal((await call('POST', `/${id}/updates/scan`, viewer, {})).statusCode, 403);
  const scanned = await call('POST', `/${id}/updates/scan`, operator, {});
  assert.equal(scanned.statusCode, 200, scanned.body);
  assert.deepEqual(scanned.json().updates.map((u) => u.kb), [['5034441']]);
  assert.ok((await call('GET', `/${id}/updates`, viewer)).json().checkedAt);
  assert.equal((await call('GET', '/inconnue/updates', admin)).statusCode, 404);
  const sent = w.calls.length;
  for (const who of [operator, viewer]) {
    assert.equal((await call('POST', `/${id}/updates/install`, who, {})).statusCode, 403);
    assert.equal((await call('POST', `/${id}/reboot`, who, {})).statusCode, 403);
  }
  assert.equal(w.calls.length, sent, 'aucun refus RBAC n\'a atteint l\'hôte');
  let release;
  w.fn['Install-OlogicWindowsUpdates'] = { gate: new Promise((r) => { release = r; }), text: JSON.stringify({ installed: 1, resultCode: 2, rebootRequired: true }) };
  const installing = call('POST', `/${id}/updates/install`, admin, { autoReboot: false }).then((r) => r);
  for (let i = 0; i < 100 && !U.runningOf(String(id)); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal((await call('GET', `/${id}/updates`, viewer)).json().running?.kind, 'install');
  for (const path of ['updates/install', 'updates/scan', 'reboot']) {
    const busy = await call('POST', `/${id}/${path}`, admin, {});
    assert.equal(busy.statusCode, 409, `${path}: ${busy.body}`);
  }
  release();
  const installed = await installing;
  assert.equal(installed.statusCode, 200, installed.body);
  assert.deepEqual(installed.json(), { installed: 1, resultCode: 2, rebootRequired: true });
  w.fn['Restart-OlogicComputer'] = { text: JSON.stringify({ scheduled: true, delaySec: 15 }) };
  assert.deepEqual((await call('POST', `/${id}/reboot`, admin, {})).json(), { scheduled: true, delaySec: 15 });
  await new Promise((r) => setTimeout(r, 20));
  for (const action of ['windows.updates.install', 'windows.host.reboot']) assert.ok(JSON.stringify(repos.audit._all).includes(action), action);

  // instanceId facultatif d'un outil noInstance : transmis au handler par le runtime du cœur.
  const tool = async (args) => JSON.parse((await c.callTool({ name: 'windows_check_updates', arguments: args })).content[0].text);
  assert.deepEqual((await tool({})).hosts.map((h) => [h.instanceId, h.name, h.pending, h.critical]), [[String(id), 'ad01', 1, 1]]);
  assert.equal((await tool({})).hosts[0].updates, undefined);
  assert.equal((await tool({ details: true })).hosts[0].updates.length, 1);
  assert.equal((await tool({ instanceId: String(id) })).instanceId, String(id));
  // Une clé API n'a pas de rôle admin : ni installation ni redémarrage.
  const before2 = w.calls.filter((x) => /Install-|Restart-Ologic/.test(x.pipelines[0][0].name)).length;
  for (const name of ['windows_install_updates', 'windows_reboot_host']) {
    const r = await c.callTool({ name, arguments: { instanceId: String(id) } });
    assert.ok(r.isError && JSON.stringify(r.content).includes('FORBIDDEN'), name);
  }
  assert.equal(w.calls.filter((x) => /Install-|Restart-Ologic/.test(x.pipelines[0][0].name)).length, before2);

  // Test de connexion : admin seulement ; le mot de passe stocké ne part jamais vers une autre cible.
  assert.equal((await call('POST', '/test-connection', operator, { host: 'h', username: 'u' })).statusCode, 403);
  const same = await call('POST', '/test-connection', admin, { instanceId: id, host: '10.0.0.7', username: 'svc_ologicos' });
  assert.equal(same.json().ok, true, same.body);
  assert.equal(same.json().fingerprint, 'ab'.repeat(32));
  const n = w.calls.length;
  for (const patch of [{ host: '10.66.6.6' }, { winrmPort: 9999 }, { winrmUseSsl: false }, { transport: 'ssh' }]) {
    const r = await call('POST', '/test-connection', admin, { instanceId: id, host: '10.0.0.7', username: 'svc_ologicos', ...patch });
    assert.deepEqual(r.json(), { ok: false, error: 'invalid_auth' }, JSON.stringify(patch));
  }
  assert.equal(w.calls.length, n);
});

// ── Mises à jour Windows et redémarrage ─────────────────────────────────────────────────────
function kb(id, severity) {
  return { Title: `Update KB${id}`, KBArticleIDs: [id], MsrcSeverity: severity, SizeMb: 12.5, IsDownloaded: false, RebootRequired: true };
}
const found = (t, ...rows) => { t.w.fn['Get-OlogicWindowsUpdates'] = { text: rows.length ? JSON.stringify(rows.length === 1 ? rows[0] : rows) : '' }; };
const settle = async (id) => { for (let i = 0; i < 100 && U.runningOf(id); i++) await new Promise((r) => setTimeout(r, 5)); };
const asAdmin = (t, o = {}) => ({ ...t.ctx, instance: t.instance(), principal: { role: 'admin' }, ...o });

test('mises à jour : sortie PowerShell 5.1 (aucun, un objet nu, tableau), KB assainis', () => {
  assert.deepEqual(U.parseUpdates(''), []);
  assert.deepEqual(U.parseUpdates(JSON.stringify(kb('5034441', 'Critical'))), [{ title: 'Update KB5034441', kb: ['5034441'], severity: 'Critical', sizeMb: 12.5, downloaded: false, rebootRequired: true }]);
  assert.equal(U.parseUpdates(JSON.stringify([kb('5034441', 'Critical'), kb('890830', 'Unspecified')])).length, 2);
  assert.deepEqual(U.parseUpdates(JSON.stringify({ Title: 'x', KBArticleIDs: { value: ['5034441', '"><script>'], Count: 2 } }))[0].kb, ['5034441']);
  assert.throws(() => U.parseUpdates('<html>'), { code: 'PROTOCOL' });
  assert.throws(() => U.parseUpdates('{"nope":1}'), { code: 'PROTOCOL' });
});

test('mises à jour : la recherche appelle la fonction JEA, sans paramètre ni autre cmdlet', async () => {
  const t = setup();
  found(t, kb('5034441', 'Critical'));
  await U.scan(t.ctx, t.instance());
  assert.deepEqual(t.w.calls[0].pipelines, [[{ name: 'Get-OlogicWindowsUpdates', params: {} }]]);
  assert.equal(t.w.calls[0].target.configurationName, 'OlogicOS-Monitoring');
});

test('mises à jour : alerte sur Critical/Important, une seule fois, levée ensuite', async () => {
  const t = setup();
  found(t, kb('890830', 'Moderate'));
  await U.scan(t.ctx, t.instance());
  assert.deepEqual(t.alerts(), []);
  found(t, kb('5034441', 'Critical'), kb('5034439', 'Important'));
  await U.scan(t.ctx, t.instance());
  await U.scan(t.ctx, t.instance());
  assert.deepEqual(t.alerts(), ['windows.updates.available']);
  assert.deepEqual(t.events.find((e) => e.type === 'windows.updates.available').payload, { critical: 1, important: 1, total: 2 });
  found(t);
  await U.scan(t.ctx, t.instance());
  assert.deepEqual(t.alerts(), ['windows.updates.available', 'windows.updates.cleared']);
});

test('incident-center : mises à jour en attente et levée partagent leur clé de règle', () => {
  const alert = classify({ type: 'windows.updates.available', severity: 'warning', payload: { total: 2 } });
  const recovery = classify({ type: 'windows.updates.cleared', severity: 'info', payload: { total: 0 } });
  assert.deepEqual([alert.kind, recovery.kind, alert.ruleKey, alert.entityId], ['alert', 'recovery', recovery.ruleKey, recovery.entityId]);
});

test('mises à jour : erreur COM sans sortie ≠ « 0 mise à jour » ; cache et alerte conservés', async () => {
  const t = setup();
  found(t, kb('5034441', 'Critical'));
  await U.scan(t.ctx, t.instance());
  t.w.fn['Get-OlogicWindowsUpdates'] = { errors: ['ComMethodTargetInvocation'] };
  await assert.rejects(U.scan(t.ctx, t.instance()), { code: 'UPDATE_SCAN_FAILED' });
  const v = await U.view(t.ctx, t.id);
  assert.deepEqual([v.updates.length, v.error, v.running], [1, 'UPDATE_SCAN_FAILED', null]);
  assert.deepEqual(t.alerts(), ['windows.updates.available']);
  t.w.fn['Get-OlogicWindowsUpdates'] = { errors: ['CommandNotFoundException'] };
  await assert.rejects(U.scan(t.ctx, t.instance()), { code: 'UPDATES_UNAVAILABLE' });
});

test('installation : commutateur AutoReboot envoyé seulement sur demande', async () => {
  const t = setup();
  t.w.fn['Install-OlogicWindowsUpdates'] = { text: JSON.stringify({ installed: 3, resultCode: 2, rebootRequired: true }) };
  assert.deepEqual(await U.install(t.ctx, t.instance()), { installed: 3, resultCode: 2, rebootRequired: true });
  await U.install(t.ctx, t.instance(), { autoReboot: true });
  assert.deepEqual(t.w.calls.map((c) => c.pipelines[0][0].params), [{}, { AutoReboot: true }]);
  assert.equal((await U.view(t.ctx, t.id)).stale, true);
});

test('installation : re-scan immédiat sauf si un redémarrage est attendu', async () => {
  const t = setup();
  found(t);
  t.w.fn['Install-OlogicWindowsUpdates'] = { text: JSON.stringify({ installed: 1, resultCode: 2, rebootRequired: false }) };
  await U.install(t.ctx, t.instance());
  await settle(t.id);
  assert.deepEqual(t.w.calls.map((c) => c.pipelines[0][0].name), ['Install-OlogicWindowsUpdates', 'Get-OlogicWindowsUpdates']);
  assert.equal((await U.view(t.ctx, t.id)).stale, false);
});

test('installation : un « succès » accompagné d\'une erreur PowerShell est un échec', async () => {
  const t = setup();
  found(t);
  t.w.fn['Install-OlogicWindowsUpdates'] = { text: JSON.stringify({ installed: 0, resultCode: 2, rebootRequired: false }), errors: ['ComMethodTargetInvocation'] };
  await assert.rejects(U.install(t.ctx, t.instance()), { code: 'UPDATE_INSTALL_FAILED' });
  await settle(t.id);
  assert.equal((await U.view(t.ctx, t.id)).lastInstall.error, 'UPDATE_INSTALL_FAILED');
});

test('installation : coupure ou délai = résultat indéterminé ; refus d\'authentification = échec franc', async () => {
  for (const [r, code] of [[{ throws: 'TIMEOUT' }, 'UPDATE_OUTCOME_UNKNOWN'], [{ throws: 'CONNECT' }, 'UPDATE_OUTCOME_UNKNOWN'], [{}, 'UPDATE_OUTCOME_UNKNOWN'], [{ throws: 'AUTH' }, 'AUTH'], [{ errors: ['CommandNotFoundException'] }, 'UPDATES_UNAVAILABLE']]) {
    const t = setup();
    found(t);
    t.w.fn['Install-OlogicWindowsUpdates'] = r;
    await assert.rejects(U.install(t.ctx, t.instance()), { code }, code);
    await settle(t.id);
    assert.equal((await U.view(t.ctx, t.id)).lastInstall.error, code);
    assert.ok(!JSON.stringify(await U.view(t.ctx, t.id)).includes(PW));
  }
});

test('verrou : par instance, partagé entre recherche, installation et redémarrage, libéré après échec', async () => {
  const a = setup(); const b = setup();
  let release;
  a.w.fn['Install-OlogicWindowsUpdates'] = { gate: new Promise((r) => { release = r; }), throws: 'AUTH' };
  const first = U.install(a.ctx, a.instance());
  await assert.rejects(U.install(a.ctx, a.instance()), { code: 'UPDATE_IN_PROGRESS' });
  await assert.rejects(U.scan(a.ctx, a.instance()), { code: 'UPDATE_IN_PROGRESS' });
  await assert.rejects(U.reboot(a.ctx, a.instance()), { code: 'UPDATE_IN_PROGRESS' });
  found(b);
  await U.scan(b.ctx, b.instance());
  release();
  await assert.rejects(first, { code: 'AUTH' });
  assert.equal(U.runningOf(a.id), null);
});

test('redémarrage : fonction dédiée, sans paramètre ; refus de Windows signalé', async () => {
  const t = setup();
  t.w.fn['Restart-OlogicComputer'] = { text: JSON.stringify({ scheduled: true, delaySec: 15 }) };
  assert.deepEqual(await U.reboot(t.ctx, t.instance()), { scheduled: true, delaySec: 15 });
  assert.deepEqual(t.w.calls[0].pipelines, [[{ name: 'Restart-OlogicComputer', params: {} }]]);
  t.w.fn['Restart-OlogicComputer'] = { errors: ['OlogicRebootFailed'] };
  await assert.rejects(U.reboot(t.ctx, t.instance()), { code: 'REBOOT_FAILED' });
});

test('transport SSH : fonction définie sur une ligne ; section sans marqueur = erreur', async () => {
  for (const name of Object.keys(FUNCTIONS)) {
    const line = defineLine(name);
    assert.ok(!line.includes('\n'));
    assert.equal(Buffer.from(/FromBase64String\('([^']+)'\)/.exec(line)[1], 'base64').toString(), `function ${name} {${FUNCTIONS[name]}}`);
  }
  let stdin; let stdout = '@@ologicos:fn:\n{"scheduled":true,"delaySec":15}\n@@ologicos:end:\n';
  const ctx = { connectors: { ssh: { exec: async (_t, _c, opts) => { stdin = opts.stdin; return { stdout, truncated: false }; } } } };
  const inst = { id: 'win-ssh-upd', config: { host: '10.0.0.9', username: 'ops', transport: 'ssh', authType: 'privateKey', privateKey: 'k' } };
  assert.equal((await U.reboot(ctx, inst)).scheduled, true);
  assert.ok(stdin.split('\n').includes(defineLine('Restart-OlogicComputer')));
  assert.match(stdin, /@\(Restart-OlogicComputer\)/);
  stdout = '@@ologicos:end:\n';
  await assert.rejects(U.reboot(ctx, inst), { code: 'REBOOT_FAILED' });
});

test('job : recherche en arrière-plan, espacée, désactivable avec 0', async () => {
  const off = setup();
  await updatesJob(off.instance({ updatesCheckIntervalHours: 0 }), off.ctx);
  assert.equal(off.w.calls.length, 0);
  const t = setup();
  let release;
  t.w.fn['Get-OlogicWindowsUpdates'] = { gate: new Promise((r) => { release = r; }) };
  await updatesJob(t.instance(), t.ctx); // rend la main alors que la recherche n'est pas finie
  assert.equal(U.runningOf(t.id)?.kind, 'scan');
  release();
  await settle(t.id);
  await updatesJob(t.instance(), t.ctx);
  assert.equal(t.w.calls.length, 1);
  assert.equal(U.isDue({ attemptAt: NOW }, 6 * 3_600_000, NOW + 5 * 3_600_000), false);
  assert.equal(U.isDue({ attemptAt: NOW }, 6 * 3_600_000, NOW + 6 * 3_600_000), true);
  assert.equal(U.isDue({ attemptAt: NOW, stale: true }, 6 * 3_600_000, NOW + 11 * 60_000), true);
});

test('MCP : installation et redémarrage réservés au rôle admin, avant tout appel à l\'hôte', async () => {
  const t = setup();
  for (const principal of [{ role: 'operator' }, { role: null }, undefined]) {
    await assert.rejects(M.installUpdates({}, asAdmin(t, { principal })), { message: 'FORBIDDEN' });
    await assert.rejects(M.rebootHost({}, asAdmin(t, { principal })), { message: 'FORBIDDEN' });
  }
  assert.equal(t.w.calls.length, 0);
  t.w.fn['Restart-OlogicComputer'] = { text: JSON.stringify({ scheduled: true, delaySec: 15 }) };
  assert.equal((await M.rebootHost({}, asAdmin(t))).scheduled, true);
});

test('MCP : une installation plus longue que le délai répond running et va au bout', async () => {
  const t = setup();
  let release;
  t.w.fn['Install-OlogicWindowsUpdates'] = { gate: new Promise((r) => { release = r; }), text: JSON.stringify({ installed: 2, resultCode: 2, rebootRequired: true }) };
  assert.equal((await M.installUpdates({}, asAdmin(t, { mcpWaitMs: 20 }))).status, 'running');
  release();
  await settle(t.id);
  assert.equal((await U.view(t.ctx, t.id)).lastInstall.installed, 2);
  assert.ok(t.events.some((e) => e.type === 'windows.action' && e.payload.action === 'updates.install' && e.payload.result === 'ok'));
});
