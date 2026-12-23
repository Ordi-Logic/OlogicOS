// Module server-oob : chargé par le loader réel, face à un faux BMC Redfish HTTPS et à un faux `ipmitool`.
import { test, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import * as V from '../backend/validate.js';
import * as R from '../backend/redfish.js';
import * as I from '../backend/ipmi.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const PASS = 'BMC-SECRET-pass-123';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

const tmp = mkdtempSync(join(tmpdir(), 'oob-'));
const IPMI_LOG = join(tmp, 'ipmi.log');
const IPMI_WORLD = join(tmp, 'world.json');
let creds;
before(() => {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tmp, 'k.pem'), '-out', join(tmp, 'c.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  creds = { key: readFileSync(join(tmp, 'k.pem')), cert: readFileSync(join(tmp, 'c.pem')) };
  // Faux ipmitool : journalise argv + IPMI_PASSWORD, répond selon world.json.
  const bin = join(tmp, 'ipmitool');
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
const cmd = argv.slice(argv.indexOf('-E') + 1);
fs.appendFileSync(${JSON.stringify(IPMI_LOG)}, JSON.stringify({ cmd, host: argv[argv.indexOf('-H') + 1], pw: process.env.IPMI_PASSWORD, argvHasPw: argv.join(' ').includes(process.env.IPMI_PASSWORD) }) + '\\n');
const w = JSON.parse(fs.readFileSync(${JSON.stringify(IPMI_WORLD)}, 'utf8'));
if (w.down) { console.error('Error: Unable to establish IPMI v2 / RMCP+ session'); process.exit(1); }
if (cmd[0] === 'raw') { if (w.failRaw) { console.error('Unable to send RAW command'); process.exit(1); } console.log(''); }
else if (cmd[0] === 'sdr') console.log(w.sdr);
else if (cmd[0] === 'chassis' && cmd[1] === 'power' && cmd[2] === 'status') console.log('Chassis Power is ' + (w.power || 'on'));
else if (cmd[0] === 'sel' && cmd[1] === 'elist') console.log(w.sel || '');
else if (cmd[0] === 'mc') console.log('Firmware Revision         : 3.46');
else if (cmd[0] === 'fru') console.log(' Product Name          : SuperServer X11\\n Product Serial        : TAG9999');
else console.log('ok');
`);
  chmodSync(bin, 0o755);
  process.env.IPMITOOL_BIN = bin;
});

const SDR = (inlet = 22, cpu = 40) => `Inlet Temp | 04h | ok | 7.1 | ${inlet} degrees C
CPU1 Temp | 0Eh | ok | 3.1 | ${cpu} degrees C
Fan1A RPM | 30h | ok | 7.1 | 4440 RPM
Pwr Consumption | 77h | ok | 7.1 | 154 Watts
PS1 Status | 5h | ok | 10.1 | Presence detected`;
const ipmiWorld = (w = {}) => writeFileSync(IPMI_WORLD, JSON.stringify({ sdr: SDR(), power: 'on', ...w }));
const ipmiCalls = () => (existsSync(IPMI_LOG) ? readFileSync(IPMI_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const rawCalls = () => ipmiCalls().filter((c) => c.cmd[0] === 'raw').map((c) => c.cmd.slice(1));

const freshWorld = () => ({
  user: 'root', pass: PASS, power: 'On', health: 'OK', led: false, inlet: 22, exhaust: 35, cpu1: 45, cpu2: 47, watts: 154, psu2Health: 'OK',
  sel: [
    { Id: '1', Created: '2024-03-10T10:00:00+00:00', Severity: 'OK', Message: 'Log cleared.', EntryType: 'SEL' },
    { Id: '2', Created: '2024-03-12T09:00:00+00:00', Severity: 'Critical', Message: 'The power supply 2 is lost.', EntryType: 'SEL' },
    { Id: '3', Created: '2024-03-11T09:00:00+00:00', Severity: 'Warning', Message: 'Fan redundancy degraded.', EntryType: 'SEL' },
  ],
});

/** Faux BMC Redfish (style Dell) : `world` mutable pour simuler les transitions. */
async function fakeBmc({ world = freshWorld() } = {}) {
  const calls = [];
  const S = '/redfish/v1/Systems/System.Embedded.1';
  const M = '/redfish/v1/Managers/iDRAC.Embedded.1';
  const C = '/redfish/v1/Chassis/System.Embedded.1';
  const srv = https.createServer(creds, (req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'https://x');
      const path = url.pathname;
      calls.push({ method: req.method, path, body: body ? JSON.parse(body) : null, query: url.search, auth: req.headers.authorization });
      const send = (code, data) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(data ?? {})); };
      const expect = `Basic ${Buffer.from(`${world.user}:${world.pass}`).toString('base64')}`;
      if (world.offline) return res.destroy();
      if (req.headers.authorization !== expect) return send(401, { error: 'auth' });
      const entries = () => {
        const skip = Number(url.searchParams.get('$skip') ?? 0); const top = Number(url.searchParams.get('$top') ?? 1000);
        return { 'Members@odata.count': world.sel.length, Members: world.sel.slice(skip, skip + top) };
      };
      const GET = {
        '/redfish/v1/Systems': { Members: [{ '@odata.id': S }] },
        '/redfish/v1/Managers': { Members: [{ '@odata.id': M }] },
        '/redfish/v1/Chassis': { Members: [{ '@odata.id': C }] },
        [S]: { Model: 'PowerEdge R730xd', SKU: 'SVC1234', SerialNumber: 'CN123', BiosVersion: '2.19.0', PowerState: world.power, Status: { HealthRollup: world.health, Health: world.health }, LocationIndicatorActive: world.led, LogServices: {} },
        [M]: { FirmwareVersion: '2.86.86.86', LogServices: { '@odata.id': `${M}/LogServices` } },
        [`${M}/LogServices`]: { Members: [{ '@odata.id': `${M}/LogServices/Sel` }] },
        [`${M}/LogServices/Sel`]: { Id: 'Sel', Name: 'System Event Log', Entries: { '@odata.id': `${M}/LogServices/Sel/Entries` }, Actions: { '#LogService.ClearLog': { target: `${M}/LogServices/Sel/Actions/LogService.ClearLog` } } },
        [`${M}/LogServices/Sel/Entries`]: entries(),
        [`${C}/Thermal`]: {
          Temperatures: [
            { Name: 'System Board Inlet Temp', ReadingCelsius: world.inlet, Status: { Health: 'OK' } },
            { Name: 'System Board Exhaust Temp', ReadingCelsius: world.exhaust, Status: { Health: 'OK' } },
            { Name: 'CPU1 Temp', ReadingCelsius: world.cpu1, Status: { Health: 'OK' } },
            { Name: 'CPU2 Temp', ReadingCelsius: world.cpu2, Status: { Health: 'OK' } },
          ],
          Fans: [
            { FanName: 'System Board Fan1A', Reading: 4440, ReadingUnits: 'RPM', MaxReadingRange: 17640, Status: { Health: 'OK', State: 'Enabled' } },
            { FanName: 'System Board Fan2A', Reading: 4560, ReadingUnits: 'RPM', MaxReadingRange: 17640, Status: { Health: 'OK', State: 'Enabled' } },
          ],
        },
        [`${C}/Power`]: {
          PowerControl: [{ PowerConsumedWatts: world.watts }],
          PowerSupplies: [
            { Name: 'PS1 Status', LineInputVoltage: 230, PowerCapacityWatts: 750, Status: { Health: 'OK', State: 'Enabled' } },
            { Name: 'PS2 Status', LineInputVoltage: 230, PowerCapacityWatts: 750, Status: { Health: world.psu2Health, State: 'Enabled' } },
          ],
        },
        [`${S}/Storage`]: { Members: [{ '@odata.id': `${S}/Storage/RAID.Slot.1-1` }] },
        [`${S}/Storage/RAID.Slot.1-1`]: { Name: 'PERC H730 Mini', Status: { Health: 'OK', State: 'Enabled' }, StorageControllers: [{ Model: 'PERC H730' }], Drives: [{ '@odata.id': `${S}/Drives/Disk.0` }] },
        [`${S}/Drives/Disk.0`]: { Name: 'Physical Disk 0:1:0', Model: 'ST4000', CapacityBytes: 4e12, MediaType: 'HDD', Status: { Health: 'OK', State: 'Enabled' } },
        [`${S}/Memory`]: { Members: [{ '@odata.id': `${S}/Memory/DIMM.A1` }] },
        [`${S}/Memory/DIMM.A1`]: { Name: 'DIMM A1', CapacityMiB: 16384, OperatingSpeedMhz: 2400, Status: { Health: 'OK', State: 'Enabled' }, Metrics: { '@odata.id': `${S}/Memory/DIMM.A1/Metrics` } },
        [`${S}/Memory/DIMM.A1/Metrics`]: { LifeTime: { CorrectableECCErrorCount: 3, UncorrectableECCErrorCount: 0 } },
      };
      if (req.method === 'GET' && path in GET) return send(200, GET[path]);
      if (req.method === 'POST' && path === `${S}/Actions/ComputerSystem.Reset`) { world.lastReset = JSON.parse(body).ResetType; return send(204); }
      if (req.method === 'PATCH' && path === S) { world.led = JSON.parse(body).LocationIndicatorActive; return send(200); }
      if (req.method === 'POST' && path === `${M}/LogServices/Sel/Actions/LogService.ClearLog`) { world.sel = []; return send(204); }
      send(404, {});
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }));
  return { port: srv.address().port, calls, world };
}

async function setup() {
  ipmiWorld();
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io'); const viewer = await login('viewer@x.io');
  const mk = async (name, bmc, extra = {}) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'server-oob', name, config: { instanceName: name, vendor: 'dell-idrac', protocol: 'hybrid', host: '127.0.0.1', httpsPort: bmc?.port ?? 1, username: 'root', password: PASS, ignoreSslErrors: true, pollingIntervalSec: 5, maxTempThresholdC: 75, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/server-oob/instances/${inst.id}${path}`, headers, payload });
  return { app, repos, admin, viewer, mk, client, call };
}

const out = (r) => JSON.parse(r.content[0].text);
const types = (repos) => repos.events._all.map((e) => e.type);

test('validation : configuration, pourcentages, actions d\'alimentation', () => {
  assert.throws(() => V.normConfig({ host: 'a/b', username: 'root', password: 'x' }), { code: 'invalid_target' });
  assert.throws(() => V.normConfig({ host: 'bmc', username: '-oProxy', password: 'x' }), { code: 'invalid_target' });
  assert.throws(() => V.normConfig({ host: 'bmc', username: 'root', password: '' }), { code: 'AUTH' });
  assert.throws(() => V.normConfig({ host: 'bmc', username: 'root', password: 'x', vendor: 'hp' }), { code: 'invalid_target' });
  const c = V.normConfig({ host: 'bmc', username: 'root', password: 'x', vendor: 'generic-ipmi', protocol: 'redfish' });
  assert.deepEqual([c.protocol, c.useRedfish, c.useIpmi, c.maxTempC, c.manualEnabled, c.insecure], ['ipmi', false, true, 75, false, true]);
  assert.equal(V.hexByte(40), '0x28');
  for (const bad of [14, 101, 1.5, 'x', null, '40; reboot']) assert.throws(() => V.checkPercent(bad), { code: 'invalid_input' });
  assert.throws(() => V.checkPower('ForceOff', V.MCP_POWER_ACTIONS), { code: 'invalid_input' });
  assert.throws(() => V.checkPower('Format'), { code: 'invalid_input' });
});

test('normalisation Redfish et SDR/SEL IPMI', () => {
  const t = R.normThermal({ Temperatures: [{ Name: 'System Board Inlet Temp', ReadingCelsius: 21 }, { Name: 'CPU2 Temp', ReadingCelsius: 50.04 }, { Name: 'x', ReadingCelsius: null }], Fans: [{ Name: 'Fan1', Reading: 5000, ReadingUnits: 'RPM', MaxReadingRange: 10000 }, { Name: 'Fan2', Reading: 40, ReadingUnits: 'Percent' }] });
  assert.deepEqual(t.temps.map((x) => [x.kind, x.celsius]), [['inlet', 21], ['cpu', 50]]);
  assert.deepEqual(t.fans.map((f) => [f.rpm, f.pct]), [[5000, 50], [null, 40]]);
  const sel = R.normSel([{ Id: '1', Created: '2024-01-01T00:00:00Z', Severity: 'OK', Message: 'a' }, { Id: '2', Created: '2024-02-01T00:00:00Z', Severity: 'Critical', Message: 'b' }], 1);
  assert.deepEqual(sel.map((e) => [e.id, e.severity]), [['2', 'critical']]);
  const sdr = I.parseSdr(SDR(30, 60));
  assert.equal(sdr.watts, 154); assert.equal(sdr.temps[1].kind, 'cpu'); assert.equal(sdr.fans[0].rpm, 4440); assert.equal(sdr.psus.length, 1);
  const log = I.parseSel('   1 | 03/12/2024 | 10:12:45 | Temperature #0x01 | Upper Critical going high | Asserted\n   2 | 03/13/2024 | 11:00:00 | Fan #0x30 | Upper Non-critical going high | Asserted\n   3 | 03/13/2024 | 12:00:00 | Fan #0x30 | Upper Non-critical going high | Deasserted');
  assert.deepEqual(log.map((e) => [e.id, e.severity]), [['3', 'info'], ['2', 'warning'], ['1', 'critical']]);
  assert.equal(log[2].created, '2024-03-12T10:12:45');
});

test('manifeste valide, 4 outils MCP ; une clé lecture seule ne voit que les outils readOnly', async () => {
  const { app, admin, client } = await setup();
  const m = (await app.inject({ url: '/api/modules', headers: admin })).json().find((x) => x.id === 'server-oob');
  assert.equal(m?.status, 'loaded', m?.error);
  const names = (await (await client()).listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('server_oob_')).sort();
  assert.deepEqual(names, ['server_oob_get_telemetry', 'server_oob_get_topology_facts', 'server_oob_power_action', 'server_oob_read_sel_logs', 'server_oob_set_fan_speed']);
  const ro = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ro' } })).json().key;
  const roNames = (await (await client(ro)).listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('server_oob_')).sort();
  assert.deepEqual(roNames, ['server_oob_get_telemetry', 'server_oob_get_topology_facts', 'server_oob_read_sel_logs']);
});

test('test-connection : modèle, service tag, firmware ; mauvais mot de passe ; secrets masqués réutilisés ; aucune fuite', async () => {
  const { app, admin, viewer, mk } = await setup();
  const bmc = await fakeBmc();
  const post = (payload, headers = admin) => app.inject({ method: 'POST', url: '/api/modules/server-oob/test-connection', headers, payload });
  const ok = (await post({ host: '127.0.0.1', httpsPort: bmc.port, username: 'root', password: PASS, vendor: 'dell-idrac', protocol: 'redfish' })).json();
  assert.deepEqual([ok.ok, ok.model, ok.serviceTag, ok.bmcFirmware, ok.biosVersion, ok.powerState], [true, 'PowerEdge R730xd', 'SVC1234', '2.86.86.86', '2.19.0', 'On']);
  const bad = (await post({ host: '127.0.0.1', httpsPort: bmc.port, username: 'root', password: 'wrong-pass', protocol: 'redfish' })).json();
  assert.deepEqual([bad.ok, bad.error], [false, 'AUTH']);
  const inst = await mk('r730', bmc);
  const reuse = (await post({ instanceId: inst.id, host: '127.0.0.1', httpsPort: bmc.port, username: 'root', password: '********', protocol: 'redfish' })).json();
  assert.equal(reuse.ok, true);
  assert.equal((await post({ host: '127.0.0.1' }, viewer)).statusCode, 403);
  assert.ok(!JSON.stringify([ok, bad, reuse]).includes(PASS));
  const got = (await app.inject({ url: `/api/instances/${inst.id}`, headers: admin })).json();
  assert.ok(!JSON.stringify(got).includes(PASS));
});

test('collecte hybride : snapshot complet, SEL, aucun secret dans les événements, historique', async () => {
  const { repos, viewer, mk, call } = await setup();
  const bmc = await fakeBmc();
  const inst = await mk('r730', bmc);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const s = (await call(inst, 'GET', '/latest')).json().snapshot;
  assert.deepEqual([s.identity.model, s.identity.serviceTag, s.identity.bmcFirmware, s.powerState, s.health], ['PowerEdge R730xd', 'SVC1234', '2.86.86.86', 'On', 'OK']);
  assert.deepEqual([s.totals.watts, s.totals.inletC, s.totals.exhaustC, s.totals.maxCpuC, s.totals.avgRpm], [154, 22, 35, 47, 4500]);
  assert.deepEqual(s.fans.map((f) => [f.rpm, f.pct]), [[4440, 25], [4560, 26]]);
  assert.equal(s.power.psus.length, 2);
  assert.equal(s.storage.drives[0].capacityGB, 4000); assert.equal(s.memory[0].eccCorrectable, 3);
  assert.deepEqual(s.sel.map((e) => e.id), ['2', '3', '1']); // plus récent d'abord
  assert.equal(s.fanControl.mode, 'auto');
  assert.equal(ipmiCalls().length, 0, 'hybride : IPMI inutile tant que Redfish répond');
  assert.equal((await call(inst, 'POST', '/refresh', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/latest', viewer)).statusCode, 200);
  assert.equal((await call(inst, 'GET', '/history')).json().samples.length, 1);
  assert.ok(!JSON.stringify([s, repos.events._all]).includes(PASS));
  assert.ok(bmc.calls.every((c) => c.auth.startsWith('Basic ')));
});

test('transitions : santé, alimentation, bloc d\'alimentation, seuil thermique ; down puis recovered', async () => {
  const { repos, mk, call } = await setup();
  const bmc = await fakeBmc();
  const inst = await mk('r730', bmc);
  await call(inst, 'POST', '/refresh');
  Object.assign(bmc.world, { health: 'Critical', power: 'Off', psu2Health: 'Critical', cpu1: 80 });
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  for (const t of ['server-oob.health-changed', 'server-oob.power-changed', 'server-oob.psu-fault', 'server-oob.thermal-warning']) assert.ok(types(repos).includes(t), t);
  bmc.world.offline = true; ipmiWorld({ down: true });
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'down');
  assert.equal(types(repos).filter((t) => t === 'server-oob.down').length, 1);
  bmc.world.offline = false; ipmiWorld();
  await call(inst, 'POST', '/refresh');
  assert.ok(types(repos).includes('server-oob.recovered'));
});

test('actions : alimentation (liste fermée), LED, purge SEL ; rôles, audit, secrets', async () => {
  const { repos, mk, call, viewer } = await setup();
  const bmc = await fakeBmc();
  const inst = await mk('r730', bmc);
  assert.equal((await call(inst, 'POST', '/power', admin(), { action: 'PowerCycle' })).statusCode, 200);
  assert.equal(bmc.world.lastReset, 'PowerCycle');
  assert.equal((await call(inst, 'POST', '/power', admin(), { action: 'ForceOff' })).statusCode, 200);
  assert.equal(bmc.world.lastReset, 'ForceOff');
  assert.equal((await call(inst, 'POST', '/power', admin(), { action: 'rm -rf' })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/power', viewer, { action: 'On' })).statusCode, 403);
  assert.equal((await call(inst, 'POST', '/led', admin(), { on: true })).statusCode, 200);
  assert.equal(bmc.world.led, true);
  assert.equal((await call(inst, 'GET', '/sel')).json().entries.length, 3);
  assert.equal((await call(inst, 'POST', '/sel/clear', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'POST', '/sel/clear')).statusCode, 200);
  assert.equal(bmc.world.sel.length, 0);
  assert.ok(types(repos).filter((t) => t === 'server-oob.action').length >= 4);
  assert.ok(!JSON.stringify(repos.events._all).includes(PASS));
  function admin() { return undefined; }
});

test('alimentation : repli IPMI en hybride quand Redfish est injoignable ; mot de passe jamais dans argv', async () => {
  const { mk, call } = await setup();
  const bmc = await fakeBmc();
  bmc.world.offline = true;
  const inst = await mk('r730', bmc);
  assert.equal((await call(inst, 'POST', '/power', undefined, { action: 'GracefulShutdown' })).statusCode, 200);
  const last = ipmiCalls().at(-1);
  assert.deepEqual(last.cmd, ['chassis', 'power', 'soft']);
  assert.equal(last.pw, PASS); assert.equal(last.argvHasPw, false);
});

test('contrôle des ventilateurs : refus si désactivé, plage, commandes raw Dell, retour auto', async () => {
  const { mk, call, viewer } = await setup();
  const bmc = await fakeBmc();
  const off = await mk('off', bmc);
  await call(off, 'POST', '/refresh');
  assert.equal((await call(off, 'POST', '/fans', undefined, { mode: 'manual', percent: 40 })).statusCode, 403);
  const inst = await mk('on', bmc, { enableManualFanControl: true });
  assert.equal((await call(inst, 'POST', '/fans', undefined, { mode: 'manual', percent: 40 })).statusCode, 409, 'sans mesure : pas de manuel');
  await call(inst, 'POST', '/refresh');
  const before = rawCalls().length;
  assert.equal((await call(inst, 'POST', '/fans', undefined, { mode: 'manual', percent: 14 })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/fans', viewer, { mode: 'manual', percent: 40 })).statusCode, 403);
  assert.equal(rawCalls().length, before);
  const r = await call(inst, 'POST', '/fans', undefined, { mode: 'manual', percent: 40 });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(rawCalls().slice(before), [['0x30', '0x30', '0x01', '0x00'], ['0x30', '0x30', '0x02', '0xff', '0x28']]);
  assert.equal((await call(inst, 'POST', '/refresh')).json().snapshot.fanControl.mode, 'manual');
  assert.equal((await call(inst, 'POST', '/fans', undefined, { mode: 'auto' })).statusCode, 200);
  assert.deepEqual(rawCalls().at(-1), ['0x30', '0x30', '0x01', '0x01']);
});

test('fail-safe : seuil dépassé → auto BMC immédiat, événement critique, verrou puis réarmement explicite', async () => {
  const { repos, mk, call } = await setup();
  const bmc = await fakeBmc();
  const inst = await mk('r730', bmc, { enableManualFanControl: true, maxTempThresholdC: 70 });
  await call(inst, 'POST', '/refresh');
  assert.equal((await call(inst, 'POST', '/fans', undefined, { mode: 'manual', percent: 30 })).statusCode, 200);
  const n = rawCalls().length;
  bmc.world.cpu1 = 71; // dépasse le seuil
  const snap = (await call(inst, 'POST', '/refresh')).json().snapshot;
  assert.deepEqual(rawCalls().slice(n), [['0x30', '0x30', '0x01', '0x01']], 'une seule commande : retour en automatique');
  assert.equal(snap.fanControl.mode, 'auto'); assert.equal(snap.fanControl.latched, true);
  const ev = repos.events._all.find((e) => e.type === 'server-oob.failsafe-triggered');
  assert.ok(ev, 'événement fail-safe'); assert.equal(ev.severity, 'critical'); assert.equal(ev.payload.reason, 'overtemp'); assert.equal(ev.payload.restored, true);
  // Verrouillé tant que la température n'est pas repassée sous seuil − 5 °C.
  bmc.world.cpu1 = 68;
  await call(inst, 'POST', '/refresh');
  assert.equal((await call(inst, 'POST', '/fans', undefined, { mode: 'manual', percent: 30 })).json().message, 'FAILSAFE_LATCHED');
  bmc.world.cpu1 = 60;
  await call(inst, 'POST', '/refresh');
  assert.equal((await call(inst, 'POST', '/fans', undefined, { mode: 'manual', percent: 30 })).statusCode, 200);
});

test('fail-safe : refus de passer en manuel au-dessus du seuil ; contrôle désactivé à chaud → retour auto', async () => {
  const { app, admin, mk, call } = await setup();
  const bmc = await fakeBmc();
  bmc.world.inlet = 76;
  const inst = await mk('r730', bmc, { enableManualFanControl: true });
  await call(inst, 'POST', '/refresh');
  const r = await call(inst, 'POST', '/fans', undefined, { mode: 'manual', percent: 30 });
  assert.deepEqual([r.statusCode, r.json().message], [409, 'OVER_TEMPERATURE']);
  bmc.world.inlet = 22;
  await call(inst, 'POST', '/refresh');
  assert.equal((await call(inst, 'POST', '/fans', undefined, { mode: 'manual', percent: 30 })).statusCode, 200);
  const n = rawCalls().length;
  const upd = await app.inject({ method: 'PATCH', url: `/api/instances/${inst.id}`, headers: admin, payload: { config: { enableManualFanControl: false } } });
  assert.ok(upd.statusCode < 300, upd.body);
  await call(inst, 'POST', '/refresh');
  assert.deepEqual(rawCalls().slice(n).at(-1), ['0x30', '0x30', '0x01', '0x01']);
});

test('fail-safe : télémétrie aveugle en mode manuel, puis échec de la commande auto réessayé à chaque tick', async () => {
  const { repos, mk, call } = await setup();
  const bmc = await fakeBmc();
  const inst = await mk('r730', bmc, { enableManualFanControl: true });
  await call(inst, 'POST', '/refresh');
  await call(inst, 'POST', '/fans', undefined, { mode: 'manual', percent: 30 });
  const n = rawCalls().length;
  bmc.world.offline = true; ipmiWorld({ down: true });
  await call(inst, 'POST', '/refresh'); // 1er tick aveugle : on attend
  assert.equal(rawCalls().length, n);
  await call(inst, 'POST', '/refresh'); // 2e : commande tentée, mais le BMC est injoignable
  const ev = repos.events._all.filter((e) => e.type === 'server-oob.failsafe-triggered');
  assert.deepEqual([ev.length, ev[0].payload.reason, ev[0].payload.restored], [1, 'blind', false]);
  const snap = (await call(inst, 'GET', '/latest')).json().snapshot;
  assert.equal(snap.fanControl.pending, true);
  bmc.world.offline = false; ipmiWorld();
  await call(inst, 'POST', '/refresh'); // retour du BMC : retry réussi
  assert.deepEqual(rawCalls().at(-1), ['0x30', '0x30', '0x01', '0x01']);
  const snap2 = (await call(inst, 'GET', '/latest')).json().snapshot;
  assert.deepEqual([snap2.fanControl.mode, snap2.fanControl.pending], ['auto', false]);
});

test('Supermicro / IPMI seul : SDR, identité FRU, commandes raw par zone ; generic-ipmi sans contrôle des ventilateurs', async () => {
  const { mk, call } = await setup();
  const inst = await mk('smc', null, { vendor: 'supermicro-ipmi', protocol: 'ipmi', enableManualFanControl: true });
  const s = (await call(inst, 'POST', '/refresh')).json().snapshot;
  assert.deepEqual([s.identity.model, s.identity.serviceTag, s.identity.bmcFirmware, s.powerState, s.totals.watts, s.totals.inletC], ['SuperServer X11', 'TAG9999', '3.46', 'On', 154, 22]);
  const n = rawCalls().length;
  assert.equal((await call(inst, 'POST', '/fans', undefined, { mode: 'manual', percent: 100 })).statusCode, 200);
  assert.deepEqual(rawCalls().slice(n), [['0x30', '0x45', '0x01', '0x01'], ['0x30', '0x70', '0x66', '0x01', '0x00', '0x64'], ['0x30', '0x70', '0x66', '0x01', '0x01', '0x64']]);
  await call(inst, 'POST', '/fans', undefined, { mode: 'auto' });
  assert.deepEqual(rawCalls().at(-1), ['0x30', '0x45', '0x01', '0x00']);
  const gen = await mk('gen', null, { vendor: 'generic-ipmi', enableManualFanControl: true });
  await call(gen, 'POST', '/refresh');
  assert.equal((await call(gen, 'POST', '/fans', undefined, { mode: 'manual', percent: 50 })).statusCode, 409);
});

test('MCP : télémétrie, SEL filtré, ventilateurs et alimentation audités ; arguments invalides refusés', async () => {
  const { repos, mk, client } = await setup();
  const bmc = await fakeBmc();
  const inst = await mk('r730', bmc, { enableManualFanControl: true });
  const c = await client();
  const tel = out(await c.callTool({ name: 'server_oob_get_telemetry', arguments: { instanceId: inst.id } }));
  assert.deepEqual([tel.powerState, tel.totals.watts, tel.totals.inletC, tel.fans.length], ['On', 154, 22, 2]);
  assert.ok(!JSON.stringify(tel).includes(PASS));
  const sel = out(await c.callTool({ name: 'server_oob_read_sel_logs', arguments: { instanceId: inst.id, minSeverity: 'warning' } }));
  assert.deepEqual(sel.entries.map((e) => e.severity), ['critical', 'warning']);
  const fan = out(await c.callTool({ name: 'server_oob_set_fan_speed', arguments: { instanceId: inst.id, percent: 45 } }));
  assert.equal(fan.fanControl.mode, 'manual');
  assert.equal(out(await c.callTool({ name: 'server_oob_set_fan_speed', arguments: { instanceId: inst.id, auto: true } })).fanControl.mode, 'auto');
  assert.equal((await c.callTool({ name: 'server_oob_set_fan_speed', arguments: { instanceId: inst.id, percent: 5 } })).isError, true);
  assert.equal((await c.callTool({ name: 'server_oob_power_action', arguments: { instanceId: inst.id, action: 'ForceOff' } })).isError, true);
  assert.equal(out(await c.callTool({ name: 'server_oob_power_action', arguments: { instanceId: inst.id, action: 'PowerCycle' } })).ok, true);
  assert.equal(bmc.world.lastReset, 'PowerCycle');
  assert.ok(types(repos).includes('core.mcp.audit'));
  assert.ok(types(repos).includes('server-oob.action'));
  assert.ok(!JSON.stringify(repos.events._all).includes(PASS));
});
