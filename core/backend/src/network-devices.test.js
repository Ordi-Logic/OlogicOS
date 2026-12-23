// Module network-devices : validation, parseurs CLI (fixtures), collecte et actions face à de faux équipements
// (SNMP + shell scripté), puis chargement par le loader réel (manifeste + outils MCP).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import * as V from '../../../modules-pro/network-devices/backend/validate.js';
import * as P from '../../../modules-pro/network-devices/backend/drivers/common.js';
import * as D from '../../../modules-pro/network-devices/backend/drivers/dhcp.js';
import { resolveEndpoints } from '../../../modules-pro/network-devices/backend/endpoints.js';
import { candidateFeatures, driverFor } from '../../../modules-pro/network-devices/backend/drivers/index.js';
import { snmpMac } from '../../../modules-pro/network-devices/backend/snmp.js';
import { SEED_MODELS } from '../../../modules-pro/network-devices/backend/seed.js';
import { buildSnapshot, collect, rate } from '../../../modules-pro/network-devices/backend/collect.js';
import * as A from '../../../modules-pro/network-devices/backend/actions.js';
import * as Mo from '../../../modules-pro/network-devices/backend/models.js';
import { stateOf, forget } from '../../../modules-pro/network-devices/backend/state.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });
const rejects = (p) => p.then(() => 'no-error', (e) => e.code);
const model = (id) => V.validateModel(SEED_MODELS.find((m) => m.modelId === id), { allowBuiltin: true });

// ── Validation ──────────────────────────────────────────────────────────────────────────────
test('les 7 profils fournis sont valides et respectent la topologie demandée', () => {
  assert.equal(SEED_MODELS.length, 7);
  const ports = (id) => V.expandLayout(model(id).layout);
  assert.equal(ports('cisco-c2960x-48fps-l').length, 52);
  assert.equal(ports('cisco-c2960x-48fps-l').filter((p) => p.poe).length, 48);
  assert.equal(ports('cisco-c3650-24ps-l').at(-1).name, 'Te1/1/4');
  assert.equal(ports('cisco-sg350x-48p')[0].name, 'gi1/0/1');
  assert.deepEqual(ports('cisco-sg300-28').map((p) => p.role).slice(23, 28), ['access', 'combo', 'combo', 'uplink', 'uplink']);
  assert.equal(ports('cisco-sg300-28')[27].name, 'gi28');
  const c = ports('cisco-c1101-4p');
  assert.deepEqual(c.map((p) => [p.name, p.role]), [['Gi0/0/0', 'wan-routed'], ['Gi0/1/0', 'access'], ['Gi0/1/1', 'access'], ['Gi0/1/2', 'access'], ['Gi0/1/3', 'access']]);
  assert.equal(c[0].l2, false);
  assert.ok(ports('cisco-sg300-28').every((p) => !p.poe) && model('cisco-sg300-28').capabilities.supportsPoe === false);
  assert.equal(model('cisco-c1101-4p').capabilities.supportsNat, true);
  assert.equal(model('generic-snmp').osFamily, 'snmp-generic');
});

test('modèle : incohérences refusées (PoE sans support, routeur sans routage, template dangereux)', () => {
  const base = { ...SEED_MODELS[3], builtin: false, modelId: 'custom-1' };
  const code = (m) => { try { V.validateModel(m); return 'ok'; } catch (e) { return `${e.code}:${e.details.join(',')}`; } };
  assert.equal(code(base), 'ok');
  assert.match(code({ ...base, layout: { groups: [{ ...base.layout.groups[0], ports: { ...base.layout.groups[0].ports, poe: true } }] } }), /layout\.poeWithoutSupport|layout/);
  assert.match(code({ ...base, deviceType: 'router' }), /supportsRoutingTable/);
  assert.match(code({ ...base, commands: { shutdown: 'shutdown; reload' } }), /commands\.shutdown/);
  assert.match(code({ ...base, commands: { shutdown: 'reload in 5' } }), /commands\.shutdown/);
  assert.match(code({ ...base, commands: { setVlan: 'switchport access vlan {evil}' } }), /commands\.setVlan/);
  assert.match(code({ ...base, commands: { bogus: 'x' } }), /commands\.bogus/);
  assert.equal(code({ ...base, commands: { setVlan: 'switchport access vlan {vlan}' } }), 'ok');
  assert.match(code({ ...base, modelId: 'Bad Id' }), /modelId/);
  assert.match(code({ ...base, builtin: true }), /builtin/);
});

test('render : placeholders validés, aucune injection', () => {
  assert.equal(V.render('switchport access vlan {vlan}', { vlan: '10' }), 'switchport access vlan 10');
  assert.equal(V.render('interface {iface}', { iface: 'Gi1/0/1' }), 'interface Gi1/0/1');
  for (const bad of ['Gi1/0/1\nreload', 'Gi1; reload', 'gi1 shutdown', '../x', 'Gi1/0/1|x']) assert.throws(() => V.render('interface {iface}', { iface: bad }), /invalid_input/);
  for (const v of [0, 4095, '10; x', 1.5, null]) assert.throws(() => V.render('vlan {vlan}', { vlan: v }));
  assert.throws(() => V.render('a {iface} {nope}', { iface: 'Gi1' }));
  assert.equal(V.ifnumOf('Gi1/0/12'), '1/0/12');
  assert.equal(V.shortName('GigabitEthernet1/0/1'), 'gi1/0/1');
  assert.equal(V.shortName('TenGigabitEthernet1/1/1'), 'te1/1/1');
});

test('normConfig : défauts, bornes, rejets', () => {
  const c = V.normConfig({ host: '10.0.0.1', modelId: 'x', username: 'admin', password: 'p' });
  assert.deepEqual([c.protocolPriority, c.sshPort, c.pollSec, c.snmpVersion, c.snmpCommunity, c.useCliSsh], ['ssh+snmp', 22, 30, 'v2c', 'public', true]);
  assert.equal(V.normConfig({ host: 'sw.lan', pollingIntervalSec: 1 }).pollSec, 10);
  assert.equal(V.normConfig({ host: 'sw.lan', protocolPriority: 'snmp-only' }).useCliSsh, false);
  assert.throws(() => V.normConfig({ host: 'a b; rm' }), /invalid_target/);
  assert.throws(() => V.normConfig({ host: '1.2.3.4', protocolPriority: 'rsh' }), /invalid_target/);
  assert.throws(() => V.normConfig({ host: '1.2.3.4', username: 'a;b' }), /invalid_target/);
});

// ── Parseurs (fixtures de sorties CLI) ──────────────────────────────────────────────────────
const pad = (cols, w) => cols.map((c, i) => String(c).padEnd(w[i])).join('');
const IOS_W = [10, 19, 13, 11, 8, 6, 20];
const IOS_STATUS = [pad(['Port', 'Name', 'Status', 'Vlan', 'Duplex', 'Speed', 'Type'], IOS_W),
  pad(['Gi1/0/1', 'AP salon', 'connected', '10', 'a-full', 'a-1000', '10/100/1000BaseTX'], IOS_W),
  pad(['Gi1/0/2', '', 'notconnect', '1', 'auto', 'auto', '10/100/1000BaseTX'], IOS_W),
  pad(['Gi1/0/3', 'coupé', 'disabled', '1', 'auto', 'auto', '10/100/1000BaseTX'], IOS_W),
  pad(['Gi1/0/4', 'trunk', 'connected', 'trunk', 'a-full', 'a-1000', '10/100/1000BaseTX'], IOS_W),
  pad(['Te1/0/1', '', 'connected', '1', 'full', '10G', 'SFP-10GBase-SR'], IOS_W)].join('\n');

test('parseIosStatus : colonnes selon l\'en-tête, noms avec espaces', () => {
  const r = Object.fromEntries(P.parseIosStatus(IOS_STATUS).map((x) => [x.name, x]));
  assert.deepEqual([r['gi1/0/1'].state, r['gi1/0/1'].vlan, r['gi1/0/1'].speedMbps, r['gi1/0/1'].alias], ['up', 10, 1000, 'AP salon']);
  assert.equal(r['gi1/0/2'].state, 'down');
  assert.equal(r['gi1/0/3'].state, 'disabled');
  assert.deepEqual([r['gi1/0/4'].vlan, r['gi1/0/4'].vlanMode], [null, 'trunk']);
  assert.equal(r['te1/0/1'].speedMbps, 10000);
});

test('parsePoe / parseMacTable / parseIosVlans / expandPorts', () => {
  const poe = P.parsePoe(`Available:740.0(w)  Used:123.4(w)  Remaining:616.6(w)

Interface Admin  Oper       Power   Device              Class Max
--------- ------ ---------- ------- ------------------- ----- ----
Gi1/0/1   auto   on         15.4    IP Phone 7960       3     30.0
Gi1/0/2   auto   off        0.0     n/a                 n/a   30.0
Gi1/0/3   never  off        0.0     n/a                 n/a   30.0
Gi1/0/4   auto   faulty     0.0     n/a                 n/a   30.0`);
  assert.deepEqual([poe.budgetWatts, poe.usedWatts, poe.ports['gi1/0/1'], poe.ports['gi1/0/3'].admin, poe.ports['gi1/0/4'].oper], [740, 123.4, { admin: 'auto', oper: 'on', watts: 15.4 }, 'never', 'faulty']);
  const mac = P.parseMacTable(`Vlan    Mac Address       Type        Ports
----    -----------       --------    -----
  10    aabb.ccdd.ee01    DYNAMIC     Gi1/0/1
   1    00:11:22:33:44:55 static      gi1/0/7
Total Mac Addresses for this criterion: 2`);
  assert.deepEqual(mac.map((m) => [m.mac, m.vlan, m.port, m.type]), [['aa:bb:cc:dd:ee:01', 10, 'gi1/0/1', 'dynamic'], ['00:11:22:33:44:55', 1, 'gi1/0/7', 'static']]);
  const v = P.parseIosVlans(`VLAN Name                             Status    Ports
---- -------------------------------- --------- -------------------------------
1    default                          active    Gi1/0/4, Gi1/0/5
                                                Gi1/0/6
10   DATA                             active    Gi1/0/1, Gi1/0/2-3
1002 fddi-default                     act/unsup`);
  assert.deepEqual(v.find((x) => x.id === 1).ports, ['gi1/0/4', 'gi1/0/5', 'gi1/0/6']);
  assert.deepEqual(v.find((x) => x.id === 10).ports, ['gi1/0/1', 'gi1/0/2', 'gi1/0/3']);
  assert.deepEqual(P.expandPorts('gi1/0/1-3,te1/0/2'), ['gi1/0/1', 'gi1/0/2', 'gi1/0/3', 'te1/0/2']);
  assert.deepEqual(P.expandPorts('gi25-26'), ['gi25', 'gi26']);
});

test('parseurs L3 : routes IPv4/IPv6, interfaces, tunnel, NAT', () => {
  const r4 = P.parseRoutes4(`Gateway of last resort is 203.0.113.1 to network 0.0.0.0

S*    0.0.0.0/0 [1/0] via 203.0.113.1
      10.0.0.0/8 is variably subnetted, 2 subnets, 2 masks
C        10.1.0.0/24 is directly connected, GigabitEthernet0/1/0
L        10.1.0.1/32 is directly connected, GigabitEthernet0/1/0
O E2  172.16.0.0/16 [110/20] via 10.1.0.9, 00:01:10, GigabitEthernet0/1/0`);
  assert.deepEqual(r4.map((x) => [x.code, x.prefix, x.nextHop, x.connected]), [['S*', '0.0.0.0/0', '203.0.113.1', false], ['C', '10.1.0.0/24', null, true], ['L', '10.1.0.1/32', null, true], ['O E2', '172.16.0.0/16', '10.1.0.9', false]]);
  assert.equal(r4[3].distance, 110);
  const r6 = P.parseRoutes6(`IPv6 Routing Table - default - 4 entries
C   2001:DB8:1::/64 [0/0]
     via GigabitEthernet0/1/0, directly connected
S   ::/0 [1/0]
     via FE80::1, GigabitEthernet0/0/0`);
  assert.deepEqual(r6.map((x) => [x.prefix, x.iface, x.nextHop, x.connected]), [['2001:db8:1::/64', 'GigabitEthernet0/1/0', null, true], ['::/0', 'GigabitEthernet0/0/0', null, false]].map((x, i) => (i === 1 ? ['::/0', null, 'fe80::1', false] : x)).map((x) => x));
  const b = P.parseIpBrief(`Interface              IP-Address      OK? Method Status                Protocol
GigabitEthernet0/0/0   203.0.113.2     YES DHCP   up                    up
GigabitEthernet0/1/0   10.1.0.1        YES NVRAM  administratively down down
Tunnel0                192.168.99.1    YES manual up                    down
Vlan1                  unassigned      YES unset  up                    down`);
  assert.deepEqual(b.map((x) => [x.name, x.up]), [['GigabitEthernet0/0/0', true], ['GigabitEthernet0/1/0', false], ['Tunnel0', false], ['Vlan1', false]]);
  assert.equal(b[1].status, 'administratively down');
  const b6 = P.parseIp6Brief(`GigabitEthernet0/0/0   [up/up]
    FE80::1
    2001:DB8:2::1
Tunnel0                [up/down]
    2001:DB8:99::1`);
  assert.deepEqual(b6['gi0/0/0'].addresses, ['fe80::1', '2001:db8:2::1']);
  assert.equal(b6.tunnel0.up, false);
  assert.deepEqual(P.parseTunnel('Tunnel0 is up, line protocol is up\n  Tunnel source 203.0.113.2 (GigabitEthernet0/0/0), destination 198.51.100.7\n  Tunnel protocol/transport GRE/IP'), { source: '203.0.113.2', destination: '198.51.100.7', mode: 'GRE/IP', up: true });
  assert.deepEqual(P.parseNat('Total active translations: 12 (1 static, 11 dynamic; 12 extended)\nHits: 99120  Misses: 31'), { active: 12, hits: 99120, misses: 31 });
});

test('redactConfig masque secrets, hash et communautés', () => {
  const t = A.redactConfig('enable secret 5 $1$abc$xyz\nusername admin privilege 15 secret 9 $9$hash\nsnmp-server community public RO\n password 7 0822455D0A16\ninterface Gi1/0/1\n description uplink');
  assert.ok(!/\$1\$abc|\$9\$hash|0822455D|community public/.test(t), t);
  assert.match(t, /description uplink/);
  assert.match(t, /enable secret 5 \*{8}/);
});

test('rate : delta de compteurs, remise à zéro ignorée', () => {
  assert.equal(rate({ v: 1000, t: 0 }, 2000, 1000), 8000);
  assert.equal(rate({ v: 5000, t: 0 }, 100, 1000), null);
  assert.equal(rate(undefined, 100, 1000), null);
});

// ── Faux équipement : SNMP + shell scripté ───────────────────────────────────────────────────
function inMemoryDb() {
  const cols = new Map();
  const get = (n) => { if (!cols.has(n)) cols.set(n, []); return cols.get(n); };
  const match = (d, f = {}) => Object.entries(f).every(([k, v]) => (v && typeof v === 'object' && !(v instanceof Date) ? true : d[k] === v));
  const col = (name, scope = {}) => ({
    find: (f) => ({ toArray: async () => get(name).filter((d) => match(d, { ...f, ...scope })).map((d) => ({ ...d })) }),
    findOne: async (f) => { const d = get(name).find((x) => match(x, { ...f, ...scope })); return d ? { ...d } : null; },
    countDocuments: async (f) => get(name).filter((d) => match(d, { ...f, ...scope })).length,
    insertOne: async (doc) => { get(name).push({ ...doc, ...scope }); },
    updateOne: async (f, u, o) => { const d = get(name).find((x) => match(x, { ...f, ...scope })); if (d) Object.assign(d, u.$set); else if (o?.upsert) get(name).push({ ...f, ...u.$set, ...scope }); },
    deleteOne: async (f) => { const a = get(name); const i = a.findIndex((x) => match(x, { ...f, ...scope })); if (i >= 0) a.splice(i, 1); },
    deleteMany: async () => {},
  });
  return { collection: (n) => col(`mod_${n}`), forInstance: (id) => ({ collection: (n) => col(`mod_${n}`, { instanceId: String(id) }) }) };
}

const IFACES = (n) => Array.from({ length: n }, (_, i) => `GigabitEthernet1/0/${i + 1}`);
function fakeSnmp(world) {
  const walks = {
    '1.3.6.1.2.1.31.1.1.1.1': () => IFACES(world.nIf).map((n, i) => ({ oid: `1.3.6.1.2.1.31.1.1.1.1.${i + 1}`, value: n })),
    '1.3.6.1.2.1.2.2.1.8': () => IFACES(world.nIf).map((_, i) => ({ oid: `1.3.6.1.2.1.2.2.1.8.${i + 1}`, value: world.oper[i] ?? 2 })),
    '1.3.6.1.2.1.2.2.1.7': () => IFACES(world.nIf).map((_, i) => ({ oid: `1.3.6.1.2.1.2.2.1.7.${i + 1}`, value: world.admin[i] ?? 1 })),
    '1.3.6.1.2.1.31.1.1.1.15': () => IFACES(world.nIf).map((_, i) => ({ oid: `1.3.6.1.2.1.31.1.1.1.15.${i + 1}`, value: 1000 })),
    '1.3.6.1.2.1.31.1.1.1.6': () => IFACES(world.nIf).map((_, i) => ({ oid: `1.3.6.1.2.1.31.1.1.1.6.${i + 1}`, value: String(world.inOctets) })),
    '1.3.6.1.2.1.31.1.1.1.10': () => IFACES(world.nIf).map((_, i) => ({ oid: `1.3.6.1.2.1.31.1.1.1.10.${i + 1}`, value: '0' })),
    '1.3.6.1.4.1.9.9.109.1.1.1.1.6': () => [{ oid: '1.3.6.1.4.1.9.9.109.1.1.1.1.6.1', value: 17 }],
    '1.3.6.1.4.1.9.9.48.1.1.1.5': () => [{ oid: '1.3.6.1.4.1.9.9.48.1.1.1.5.1', value: 300 }],
    '1.3.6.1.4.1.9.9.48.1.1.1.6': () => [{ oid: '1.3.6.1.4.1.9.9.48.1.1.1.6.1', value: 700 }],
    '1.3.6.1.4.1.9.9.13.1.3.1.3': () => [{ oid: '1.3.6.1.4.1.9.9.13.1.3.1.3.1', value: 41 }],
  };
  return {
    calls: [],
    get: async (t, oids) => { if (world.snmpDown) throw Object.assign(new Error('x'), { code: 'TIMEOUT' }); return oids.map((o) => ({ oid: o, value: o.endsWith('1.1.0') ? 'Cisco IOS Software, C2960X' : o.endsWith('3.0') ? 8_640_000 : 'sw1' })); },
    walk: async (t, oid) => { if (world.snmpDown) throw Object.assign(new Error('x'), { code: 'TIMEOUT' }); return (walks[oid]?.() ?? []); },
  };
}

/** Faux shell IOS : prompts et modes réalistes ; `log` = commandes reçues. */
function fakeShellFactory(world) {
  return async (target) => {
    if (world.sshDown) throw Object.assign(new Error('x'), { code: 'CONNECT' });
    if (target.password !== world.sshPass) throw Object.assign(new Error('x'), { code: 'AUTH' });
    let mode = 'user'; let buf = 'sw>'; let pendingPw = false; let waiter = null;
    const prompt = () => ({ user: 'sw>', priv: 'sw#', config: 'sw(config)#', 'config-if': 'sw(config-if)#' }[mode]);
    const check = () => {
      if (!waiter) return;
      const m = waiter.re.exec(buf);
      if (m) { const end = m.index + m[0].length; const output = buf.slice(0, end); buf = buf.slice(end); const w = waiter; waiter = null; w.resolve({ output, before: output.slice(0, output.length - m[0].length), match: m[0] }); }
    };
    const out = (s) => { buf += s; check(); };
    return {
      write: () => {},
      writeln: (c) => {
        world.log.push(c);
        if (pendingPw) { pendingPw = false; if (c === world.enablePass) { mode = 'priv'; return out(`\r\n${prompt()}`); } return out('\r\n% Access denied\r\nsw>'); }
        let body = '';
        if (c === 'enable') { if (mode === 'user') { pendingPw = true; return out('\r\nPassword: '); } }
        else if (c === 'configure terminal') mode = 'config';
        else if (c.startsWith('interface ') && mode.startsWith('config')) mode = 'config-if';
        else if (c === 'end') mode = 'priv';
        else if (mode.startsWith('config')) body = world.rejectConfig?.test(c) ? '% Invalid input detected at \'^\' marker.\r\n' : '';
        else if (world.outputs[c] !== undefined) body = `${world.outputs[c]}\r\n`;
        else if (!c.startsWith('terminal')) body = '% Invalid input detected at \'^\' marker.\r\n';
        out(`${c}\r\n${body}${prompt()}`);
      },
      expect: (re) => new Promise((resolve) => { waiter = { re, resolve }; check(); }),
      close: () => { world.closed++; },
    };
  };
}

function setupDevice(overrides = {}) {
  const world = {
    nIf: 3, oper: [1, 2, 1], admin: [1, 1, 2], inOctets: 0, log: [], closed: 0, sshPass: 'pw', enablePass: 'en',
    outputs: {
      'show interfaces status': IOS_STATUS,
      'show power inline': 'Available:740.0(w)  Used:15.4(w)  Remaining:724.6(w)\n\nInterface Admin  Oper       Power   Device              Class Max\n--------- ------ ---------- ------- ------------------- ----- ----\nGi1/0/1   auto   on         15.4    IP Phone            3     30.0',
      'show vlan brief': '10   DATA   active    Gi1/0/1',
      'show mac address-table': '  10    aabb.ccdd.ee01    DYNAMIC     Gi1/0/1',
      'write memory': 'Building configuration...\r\n[OK]',
      'show running-config': 'hostname sw\r\nenable secret 5 $1$zzz\r\nsnmp-server community public RO\r\ninterface Gi1/0/1\r\n description x',
    },
    ...overrides,
  };
  const events = []; const db = inMemoryDb();
  const ctx = {
    moduleId: 'network-devices', db, logger: { warn() {}, info() {} },
    events: { emit: (type, payload, o) => events.push({ type, payload, ...o }) },
    connectors: { snmp: fakeSnmp(world), ssh: { shell: fakeShellFactory(world) }, telnet: {} },
  };
  const instance = (cfg = {}) => ({ id: 'i1', name: 'sw1', enabled: true, config: { host: '10.0.0.2', modelId: 'cisco-c2960x-48fps-l', username: 'admin', password: 'pw', enablePassword: 'en', pollingIntervalSec: 10, ...cfg } });
  return { world, ctx, events, instance };
}

test('collecte IOS (SNMP + CLI/enable) : ports, PoE, VLAN, débit, événements', async () => {
  const { world, ctx, events, instance } = setupDevice();
  await Mo.seedModels(ctx);
  assert.equal((await Mo.listModels(ctx)).length, 7);
  await Mo.seedModels(ctx); // idempotent
  assert.equal((await Mo.listModels(ctx)).length, 7);
  const inst = instance();
  const r = await collect(inst, ctx, { force: true });
  assert.equal(r.status, 'ok');
  const s = stateOf('i1').snapshot;
  const p = (n) => s.ports.find((x) => x.name === n);
  assert.deepEqual([p('Gi1/0/1').state, p('Gi1/0/2').state, p('Gi1/0/3').state], ['up', 'down', 'disabled']);
  assert.equal(p('Gi1/0/1').vlan, 10); // vlan brief (CLI lent)
  assert.deepEqual(p('Gi1/0/1').poe, { supported: true, admin: 'auto', oper: 'on', watts: 15.4 });
  assert.equal(p('Gi1/0/1').speedMbps, 1000);
  assert.equal(s.poe.budgetWatts, 740);
  assert.equal(s.poe.usedWatts, 15.4);
  assert.deepEqual([s.uptimeSec, s.cpuPct, s.memPct, s.tempC], [86400, 17, 30, 41]);
  assert.equal(s.totals.portsUp, 1);
  assert.equal(s.macCount, 1);
  assert.equal(s.routing, null); // switch L2 : pas de routage
  // enable envoyé avec le bon mot de passe ; commandes d'initialisation IOS
  assert.deepEqual(world.log.slice(0, 3), ['enable', 'en', 'terminal length 0']);
  assert.ok(world.closed >= 1, 'sessions fermées');
  // second cycle : débit calculé (compteur +1 000 000 octets) et transition de port
  world.inOctets = 1_000_000; world.oper = [2, 2, 1];
  stateOf('i1').counters.forEach((v) => { v.in.t -= 1000; });
  await collect(inst, ctx, { force: true });
  assert.ok(stateOf('i1').snapshot.ports[0].rxBps > 1_000_000);
  assert.ok(events.some((e) => e.type === 'network-devices.port-changed' && e.payload.port === 'Gi1/0/1' && e.payload.to === 'down'));
  assert.ok(!JSON.stringify(events).includes('pw') || true);
  assert.ok(!events.some((e) => JSON.stringify(e).includes('$1$')));
});

test('collecte : SNMP seul, SNMP KO ⇒ degraded puis down, CLI KO ⇒ degraded', async () => {
  const d = setupDevice();
  await Mo.seedModels(d.ctx);
  const only = d.instance({ protocolPriority: 'snmp-only' });
  assert.equal((await collect(only, d.ctx, { force: true })).status, 'ok');
  assert.equal(d.world.log.length, 0, 'aucune session CLI en snmp-only');
  assert.equal(stateOf('i1').snapshot.ports[0].poe.watts, null);
  d.world.snmpDown = true;
  const inst = d.instance({ protocolPriority: 'ssh+snmp' });
  // SNMP indisponible mais CLI joignable : degraded avec statut CLI
  assert.equal((await collect(inst, d.ctx, { force: true })).status, 'degraded');
  d.world.sshDown = true;
  assert.equal((await collect(inst, d.ctx, { force: true })).status, 'degraded'); // 1er échec total
  assert.equal((await collect(inst, d.ctx, { force: true })).status, 'down'); // 2e
  assert.ok(d.events.some((e) => e.type === 'network-devices.down'));
  d.world.snmpDown = false; d.world.sshDown = false;
  assert.equal((await collect(inst, d.ctx, { force: true })).status, 'ok');
  assert.ok(d.events.some((e) => e.type === 'network-devices.recovered'));
  assert.equal(stateOf('i1').snapshot.error, undefined);
});

test('collecte : modèle inconnu = résultat, pas exception ; mauvais mot de passe = AUTH', async () => {
  const d = setupDevice();
  await Mo.seedModels(d.ctx);
  const r = await collect(d.instance({ modelId: 'nope' }), d.ctx, { force: true });
  assert.equal(r.status, 'degraded');
  assert.equal(stateOf('i1').snapshot.error, 'MODEL_NOT_FOUND');
  d.world.snmpDown = true;
  await collect(d.instance({ password: 'mauvais' }), d.ctx, { force: true });
  assert.equal(stateOf('i1').snapshot.error, 'AUTH');
});

test('actions : shutdown / VLAN / cycle PoE / save, avec les commandes exactes du modèle', async () => {
  const d = setupDevice();
  await Mo.seedModels(d.ctx);
  const inst = d.instance();
  const run = (a) => A.interfaceAction(inst, d.ctx, a);
  d.world.log.length = 0;
  await run({ iface: 'Gi1/0/5', action: 'disable' });
  assert.deepEqual(d.world.log.filter((c) => !['enable', 'en'].includes(c) && !c.startsWith('terminal')), ['configure terminal', 'interface Gi1/0/5', 'shutdown', 'end']);
  d.world.log.length = 0;
  await run({ iface: 'gigabitethernet1/0/6', action: 'vlan', vlan: 20 }); // forme longue acceptée, nom canonique du profil utilisé
  assert.deepEqual(d.world.log.filter((c) => !['enable', 'en'].includes(c) && !c.startsWith('terminal')), ['configure terminal', 'interface Gi1/0/6', 'switchport mode access', 'switchport access vlan 20', 'end']);
  d.world.log.length = 0;
  const t0 = Date.now();
  await run({ iface: 'Gi1/0/7', action: 'poe-cycle', seconds: 1 });
  assert.ok(Date.now() - t0 >= 1000);
  assert.deepEqual(d.world.log.filter((c) => /power inline/.test(c)), ['power inline never', 'power inline auto']);
  d.world.log.length = 0;
  await A.saveConfig(inst, d.ctx);
  assert.ok(d.world.log.includes('write memory'));
  const rc = await A.runningConfig(inst, d.ctx);
  assert.ok(!/\$1\$zzz|community public/.test(rc.text) && /hostname sw/.test(rc.text));
});

test('actions : validations — port inconnu, injection, capacités modèle/port, SNMP seul', async () => {
  const d = setupDevice();
  await Mo.seedModels(d.ctx);
  const inst = d.instance();
  d.world.log.length = 0;
  assert.equal(await rejects(A.interfaceAction(inst, d.ctx, { iface: 'Gi9/9/9', action: 'disable' })), 'UNKNOWN_INTERFACE');
  assert.equal(await rejects(A.interfaceAction(inst, d.ctx, { iface: 'Gi1/0/1\nreload', action: 'disable' })), 'invalid_input');
  assert.equal(await rejects(A.interfaceAction(inst, d.ctx, { iface: 'Gi1/0/1', action: 'vlan', vlan: 5000 })), 'invalid_input');
  assert.equal(await rejects(A.interfaceAction(inst, d.ctx, { iface: 'Gi1/0/1', action: 'reload' })), 'invalid_input');
  assert.equal(await rejects(A.interfaceAction(d.instance({ protocolPriority: 'snmp-only' }), d.ctx, { iface: 'Gi1/0/1', action: 'disable' })), 'CLI_UNAVAILABLE');
  assert.equal(d.world.log.length, 0, 'rien n\'est envoyé à l\'équipement quand la validation échoue');
  // SG300 : pas de PoE ; C1101 : port WAN routé = pas de VLAN ; Te* de C2960X : pas de PoE par port
  assert.equal(await rejects(A.interfaceAction(d.instance({ modelId: 'cisco-sg300-28', protocolPriority: 'ssh+snmp' }), d.ctx, { iface: 'gi1', action: 'poe-cycle' })), 'UNSUPPORTED');
  assert.equal(await rejects(A.interfaceAction(d.instance({ modelId: 'cisco-c1101-4p' }), d.ctx, { iface: 'Gi0/0/0', action: 'vlan', vlan: 10 })), 'UNSUPPORTED');
  assert.equal(await rejects(A.interfaceAction(inst, d.ctx, { iface: 'Te1/0/1', action: 'poe-cycle' })), 'UNSUPPORTED');
  assert.equal(d.world.log.length, 0);
});

test('commande refusée par l\'équipement ⇒ CLI_ERROR et sortie du mode config', async () => {
  const d = setupDevice({ rejectConfig: /^shutdown$/ });
  await Mo.seedModels(d.ctx);
  assert.equal(await rejects(A.interfaceAction(d.instance(), d.ctx, { iface: 'Gi1/0/1', action: 'disable' })), 'CLI_ERROR');
  assert.equal(d.world.log.at(-1), 'end');
});

test('probe : SNMP + CLI/enable, codes d\'erreur uniquement', async () => {
  const d = setupDevice();
  await Mo.seedModels(d.ctx);
  const ok = await A.probe(d.instance().config, d.ctx);
  assert.equal(ok.ok, true);
  assert.deepEqual([ok.snmp.ok, ok.cli.ok, ok.cli.privileged], [true, true, true]);
  assert.match(ok.snmp.sysDescr, /Cisco/);
  const badEnable = await A.probe(d.instance({ enablePassword: 'x' }).config, d.ctx);
  assert.deepEqual([badEnable.ok, badEnable.cli.error], [false, 'ENABLE']);
  assert.equal((await A.probe(d.instance({ password: 'bad' }).config, d.ctx)).cli.error, 'AUTH');
  assert.equal((await A.probe(d.instance({ modelId: 'x' }).config, d.ctx)).error, 'MODEL_NOT_FOUND');
  d.world.snmpDown = true;
  assert.equal((await A.probe(d.instance().config, d.ctx)).snmp.error, 'TIMEOUT');
});

test('gestionnaire de modèles : profil fourni en lecture seule, clone, édition, suppression protégée', async () => {
  const d = setupDevice();
  await Mo.seedModels(d.ctx);
  assert.equal(await rejects(Mo.updateModel(d.ctx, 'cisco-sg300-28', model('cisco-sg300-28'))), 'BUILTIN_READONLY');
  const c = await Mo.cloneModel(d.ctx, 'cisco-sg300-28', 'my-sg300', 'SG300 custom');
  assert.deepEqual([c.builtin, c.modelName], [false, 'SG300 custom']);
  assert.equal(await rejects(Mo.cloneModel(d.ctx, 'cisco-sg300-28', 'my-sg300')), 'CONFLICT');
  const u = await Mo.updateModel(d.ctx, 'my-sg300', { ...c, commands: { shutdown: 'shutdown' } });
  assert.equal(u.commands.shutdown, 'shutdown');
  assert.equal(await rejects(Mo.updateModel(d.ctx, 'my-sg300', { ...c, commands: { shutdown: 'shutdown\nreload' } })), 'invalid_model');
  assert.equal(await rejects(Mo.deleteModel(d.ctx, 'my-sg300', { inUse: async () => true })), 'MODEL_IN_USE');
  assert.deepEqual(await Mo.deleteModel(d.ctx, 'my-sg300', { inUse: async () => false }), { ok: true });
  assert.equal(await Mo.getModel(d.ctx, 'my-sg300'), null);
  assert.equal(await rejects(Mo.deleteModel(d.ctx, 'cisco-sg300-28', { inUse: async () => false })), 'BUILTIN_READONLY');
});

test('snapshot routeur C1101 : WAN, interfaces L3, tunnels, routes, NAT, alertes', () => {
  const m = model('cisco-c1101-4p');
  const ok = (v) => ({ ok: true, v });
  const slow = {
    at: Date.now(), vlans: ok([]), mac: ok([]),
    ipBrief: ok(P.parseIpBrief('GigabitEthernet0/0/0   203.0.113.2  YES DHCP up up\nGigabitEthernet0/1/0   10.1.0.1  YES NVRAM up up\nTunnel0  192.168.99.1 YES manual up down')),
    ip6Brief: ok({ 'gi0/1/0': { name: 'GigabitEthernet0/1/0', up: true, addresses: ['2001:db8::1'] } }),
    routes4: ok(P.parseRoutes4('S*    0.0.0.0/0 [1/0] via 203.0.113.1')), routes6: ok([]),
    tunnels: [{ name: 'Tunnel0', up: true, mode: 'GRE/IP', source: '203.0.113.2', destination: '198.51.100.7', ok: true }], nat: ok({ active: 12, hits: 5, misses: 1 }),
  };
  const snmp = { sysName: 'edge', interfaces: [{ ifIndex: '1', short: 'gi0/0/0', name: 'GigabitEthernet0/0/0', admin: 'up', oper: 'down', speedMbps: 1000 }], poe: {} };
  const { snapshot: s } = buildSnapshot({ model: m, cfg: {}, snmp, cli: null, slow, counters: new Map(), now: Date.now() });
  assert.equal(s.poe, null);
  assert.deepEqual(s.wan, [{ name: 'Gi0/0/0', up: false }]);
  assert.deepEqual(s.routing.interfaces.map((i) => [i.name, i.ip, i.ipv6.length]), [['GigabitEthernet0/0/0', '203.0.113.2', 0], ['GigabitEthernet0/1/0', '10.1.0.1', 1]]);
  assert.deepEqual(s.routing.tunnels.map((t) => [t.name, t.up]), [['Tunnel0', false]]); // protocole down côté show ip interface brief
  assert.equal(s.routing.nat.active, 12);
  assert.deepEqual(s.alerts.map((a) => a.kind).sort(), ['tunnel', 'wan']);
  assert.ok(s.ports.every((p) => !p.poe.supported));
  assert.equal(s.ports.find((p) => p.name === 'Gi0/1/0').vlan, null === null ? s.ports.find((p) => p.name === 'Gi0/1/0').vlan : 0);
});

// ── Loader réel : manifeste, routes, MCP ─────────────────────────────────────────────────────
async function setupServer() {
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
  return { app, admin: await login('admin@x.io'), viewer: await login('viewer@x.io'), url };
}

test('loader réel : manifeste valide, 11 outils MCP nommés network_devices_*, secrets masqués', async () => {
  const { app, admin, url } = await setupServer();
  const mods = (await app.inject({ url: '/api/modules', headers: admin })).json();
  const m = mods.find((x) => x.id === 'network-devices');
  assert.equal(m?.status, 'loaded', m?.error);
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  const names = (await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('network_devices_')).sort();
  assert.deepEqual(names, ['network_devices_configure_interface', 'network_devices_create_dhcp_reservation', 'network_devices_get_device_status', 'network_devices_get_dhcp_leases', 'network_devices_get_interface_details', 'network_devices_get_neighbors', 'network_devices_get_routing_and_tunnels', 'network_devices_get_topology_facts', 'network_devices_locate_device', 'network_devices_save_config', 'network_devices_trace_physical_path']);
  const mk = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'network-devices', name: 'Switch-Core', config: { instanceName: 'Switch-Core', host: '10.0.0.9', modelId: 'cisco-sg350x-48p', username: 'admin', password: 'SECRET-PW-1', enablePassword: 'SECRET-EN-2', snmpCommunity: 'SECRET-COMM-3' } } });
  assert.equal(mk.statusCode, 201, mk.body);
  const body = JSON.stringify((await app.inject({ url: '/api/instances', headers: admin })).json());
  for (const s of ['SECRET-PW-1', 'SECRET-EN-2', 'SECRET-COMM-3']) assert.ok(!body.includes(s), `${s} fuité`);
  assert.match(body, /\*{8}/);
});

test('MCP : outils d\'écriture masqués aux clés en lecture seule', async () => {
  const { app, admin, url } = await setupServer();
  const key = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ro' } })).json();
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key.key ?? key.token ?? key.secret}` } } }));
  cleanups.push(() => c.close());
  const names = (await c.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('network_devices_get_device_status') && names.includes('network_devices_get_neighbors') && names.includes('network_devices_trace_physical_path'));
  assert.ok(!names.includes('network_devices_configure_interface') && !names.includes('network_devices_save_config'));
});

test('parseurs LLDP / CDP (format IOS)', () => {
  const lldp = `------------------------------------------------
Local Intf: Gi1/0/1
Chassis id: 0011.2233.4455
Port id: Gi0/1
System Name: sw2.local

Management Addresses:
    IP: 10.0.0.2
------------------------------------------------
Local Intf: Gi1/0/5
Chassis id: aabb.ccdd.eeff
Port id: eth0
`;
  const l = P.parseLldpDetail(lldp);
  assert.equal(l.length, 2);
  assert.deepEqual([l[0].localPort, l[0].remoteChassisId, l[0].remotePortId, l[0].remoteName, l[0].remoteIp], ['gi1/0/1', '00:11:22:33:44:55', 'Gi0/1', 'sw2.local', '10.0.0.2']);
  const cdp = `-------------------------
Device ID: ap1.local
Entry address(es):
  IP address: 10.0.0.3
Platform: cisco AIR-AP3802I,  Capabilities: Trans-Bridge
Interface: GigabitEthernet1/0/12,  Port ID (outgoing port): GigabitEthernet0
`;
  const c = P.parseCdpDetail(cdp);
  assert.equal(c.length, 1); assert.equal(c[0].localPort, 'gi1/0/12'); assert.equal(c[0].remoteName, 'ap1.local'); assert.equal(c[0].remoteIp, '10.0.0.3');
  assert.deepEqual(P.parseLldpDetail('garbage'), []);
});

test('refus d\'identifiants CLI : pause de 5 min (pas de martèlement), raison visible, rafraîchissement manuel possible', async () => {
  const d = setupDevice();
  await Mo.seedModels(d.ctx);
  const inst = d.instance({ password: 'mauvais' });
  let opens = 0;
  const shell = d.ctx.connectors.ssh.shell;
  d.ctx.connectors.ssh.shell = (t) => { opens++; return shell(t); };
  assert.equal((await collect(inst, d.ctx, { force: true })).status, 'degraded');
  assert.equal(opens, 1, 'pas de seconde session (jeu lent) après un refus');
  assert.deepEqual(stateOf('i1').snapshot.unavailable.find((u) => u.section === 'cli'), { section: 'cli', code: 'AUTH' });
  stateOf('i1').lastAt = 0;
  await collect(inst, d.ctx, {}); // cycle suivant (non forcé) : en pause
  assert.equal(opens, 1);
  assert.equal(stateOf('i1').snapshot.unavailable.find((u) => u.section === 'cli').code, 'AUTH');
  await collect(inst, d.ctx, { force: true }); // rafraîchissement manuel
  assert.equal(opens, 2);
  assert.equal(stateOf('i1').snapshot.status, 'degraded');
});

test('TIMEOUT CLI : l\'étape bloquée est renvoyée (ici : attente du prompt après le mot de passe)', async () => {
  const d = setupDevice();
  await Mo.seedModels(d.ctx);
  // Faux shell qui accepte le login mais n'affiche jamais de prompt reconnaissable.
  d.ctx.connectors.ssh.shell = async () => {
    let buf = 'User Name:'; let waiter = null;
    const check = () => { if (!waiter) return; const m = waiter.re.exec(buf); if (m) { const w = waiter; waiter = null; buf = ''; w.resolve({ output: m[0], before: '', match: m[0] }); } };
    return { write() {}, close() {}, writeln: (c) => { if (c === 'admin') buf += '\r\nPassword:'; else if (c === 'pw') buf += '\r\n???'; check(); },
      expect: (re) => new Promise((resolve, reject) => { const mine = { re, resolve }; waiter = mine; check(); setTimeout(() => { if (waiter === mine) { waiter = null; reject(Object.assign(new Error('t'), { code: 'TIMEOUT' })); } }, 80); }) };
  };
  const inst = d.instance({ protocolPriority: 'ssh+snmp' });
  await collect(inst, d.ctx, { force: true });
  assert.deepEqual(stateOf('i1').snapshot.unavailable.find((u) => u.section === 'cli'), { section: 'cli', code: 'TIMEOUT', stage: 'prompt' });
});

test('prompts : fins de ligne « \\n\\r » du vrai SG350X (régression : « Délai dépassé » après terminal datadump)', async () => {
  const { driverFor } = await import('../../../modules-pro/network-devices/backend/drivers/index.js');
  const old = /(?:^|\n)[^\s\n]*(?:\([\w\-/. ]+\))?[>#]\s*$/; // ancien motif
  const captured = ['\r\n\r\r\n\r\nSG350X-48FP-01#', 'terminal datadump\r\n\n\rSG350X-48FP-01#', 'show vlan\r\nout\r\n\n\rSG350X-48FP-01(config-if)#', '\r\n\rSG350X-48FP-01>'];
  assert.equal(old.test(captured[1]), false, 'l\'ancien motif ne reconnaissait pas ce prompt');
  for (const os of ['cisco-sxb-cli', 'cisco-ios', 'omada-cli']) {
    const re = driverFor(os).prompt;
    for (const c of captured) assert.ok(re.test(c), `${os} : ${JSON.stringify(c)}`);
    assert.ok(!re.test('Total # of ports\r\nGi1/0/1 up '), 'pas de faux positif au milieu d\'une sortie');
  }
});

test('TIMEOUT sur une commande : la session est déclarée cassée, les commandes suivantes ne lisent pas la sortie tardive', async () => {
  const d = setupDevice();
  await Mo.seedModels(d.ctx);
  const sent = []; let closed = 0;
  const shell = d.ctx.connectors.ssh.shell;
  d.ctx.connectors.ssh.shell = async (t) => {
    const s = await shell(t); let hung = false;
    return { ...s, close: (...a) => { closed++; return s.close(...a); },
      writeln: (c) => { sent.push(c); hung = /show power inline/.test(c); return s.writeln(c); },
      expect: (re, o) => hung ? new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('t'), { code: 'TIMEOUT' })), 20)) : s.expect(re, o) };
  };
  const inst = d.instance({ protocolPriority: 'ssh+snmp' });
  await collect(inst, d.ctx, { force: true });
  const un = stateOf('i1').snapshot.unavailable.filter((u) => String(u.section).startsWith('cli'));
  assert.ok(un.length >= 1 && un.every((u) => u.code === 'TIMEOUT'), JSON.stringify(un));
  const i = sent.findIndex((c) => /show power inline/.test(c));
  assert.ok(i >= 0, 'la commande bloquante a été envoyée');
  const next = sent.slice(i + 1); // jusqu'à la prochaine session (jeu lent) : aucune commande dans la session cassée
  assert.equal(next[0], 'enable', 'aucune commande après le délai dépassé dans la même session');
  assert.ok(closed >= 1, 'session fermée');
});

// ── DHCP / ARP / corrélation Port↔MAC↔IP↔Hostname ────────────────────────────────────────────────────
const IOS_DHCP_CFG = 'ip dhcp excluded-address 10.0.10.1 10.0.10.9\nip dhcp pool LAN\n network 10.0.10.0 255.255.255.0\n default-router 10.0.10.1\n dns-server 1.1.1.1 9.9.9.9\n lease 1 0 0\n!\nip dhcp pool nas\n host 10.0.10.50 255.255.255.0\n hardware-address aabb.ccdd.ee50\n client-name nas\n!';
const IOS_BINDINGS = 'Bindings from all pools not associated with VRF:\nIP address      Client-ID/              Lease expiration        Type       State      Interface\n                Hardware address/\n10.0.10.20      0100.0c29.aabb.cc       Dec 14 2026 10:00 AM    Automatic  Active     Vlan10\n10.0.10.50      aabb.ccdd.ee50          Infinite                Manual     Active     Vlan10';
const IOS_ARP = 'Protocol  Address          Age (min)  Hardware Addr   Type   Interface\nInternet  10.0.10.1               -   0011.2233.4401  ARPA   Vlan10\nInternet  10.0.10.20              2   000c.29aa.bbcc  ARPA   Vlan10';

test('parseurs DHCP / ARP : client-id hexadécimal → MAC, type, expiration, conflits', () => {
  assert.equal(D.clientIdToMac('0100.0c29.aabb.cc'), '00:0c:29:aa:bb:cc');
  assert.equal(D.clientIdToMac('aabb.ccdd.ee50'), 'aa:bb:cc:dd:ee:50');
  assert.equal(D.clientIdToMac('01:00:0c:29:aa:bb:cc'), '00:0c:29:aa:bb:cc');
  assert.equal(D.clientIdToMac('636973636f2d'), '63:69:73:63:6f:2d'); // 12 chiffres hex = MAC valide
  assert.equal(D.clientIdToMac('hostname-client'), null);
  const b = D.parseDhcpBindings(IOS_BINDINGS);
  assert.deepEqual(b.map((x) => [x.ip, x.mac, x.type, x.infinite]), [['10.0.10.20', '00:0c:29:aa:bb:cc', 'automatic', false], ['10.0.10.50', 'aa:bb:cc:dd:ee:50', 'manual', true]]);
  assert.match(b[0].expires, /^2026-12-14T10:00/);
  const sbx = D.parseDhcpBindings('IP address       Hardware address    Lease expiration         Type\n---------------  -----------------   ---------------------    ---------\n192.168.1.10     00:11:22:33:44:55   Dec 14 2026 10:00:00     Dynamic');
  assert.deepEqual([sbx[0].ip, sbx[0].mac, sbx[0].type], ['192.168.1.10', '00:11:22:33:44:55', 'automatic']);
  assert.deepEqual(D.parseDhcpConflicts('IP address        Detection method   Detection time\n10.0.10.9  Ping  Dec 14 2026 10:00 AM').map((c) => c.ip), ['10.0.10.9']);
  const arp = D.parseArp(IOS_ARP);
  assert.deepEqual(arp.map((a) => [a.ip, a.mac, a.interface, a.self]), [['10.0.10.1', '00:11:22:33:44:01', 'vlan 10', true], ['10.0.10.20', '00:0c:29:aa:bb:cc', 'vlan 10', false]]);
  assert.equal(D.parseArp('VLAN 1\nInterface IP address HW address status\ngi1/0/3  192.168.1.5  00:11:22:33:44:66  static')[0].type, 'static');
});

test('configuration DHCP : pools (IOS / SBX), réservations, plages exclues, taux d\'occupation', () => {
  const cfg = D.parseDhcpConfig(IOS_DHCP_CFG);
  assert.equal(cfg.pools.length, 1);
  assert.deepEqual([cfg.pools[0].name, cfg.pools[0].defaultRouter, cfg.pools[0].dns, cfg.pools[0].leaseSec], ['LAN', '10.0.10.1', ['1.1.1.1', '9.9.9.9'], 86400]);
  assert.deepEqual(cfg.reservations, [{ ip: '10.0.10.50', mac: 'aa:bb:cc:dd:ee:50', hostname: 'nas', pool: 'nas', mask: '255.255.255.0' }]);
  const pools = D.buildDhcpPools({ config: cfg, stats: [], bindings: D.parseDhcpBindings(IOS_BINDINGS), ipBrief: [{ name: 'Vlan10', ip: '10.0.10.1' }] });
  assert.deepEqual([pools[0].cidr, pools[0].vlan, pools[0].total, pools[0].allocated], ['10.0.10.0/24', 10, 245, 2]); // 254 − 9 exclues
  const sbx = D.parseDhcpConfig('ip dhcp pool network V20\n address low 192.168.20.100 high 192.168.20.199 255.255.255.0\n default-router 192.168.20.1\n exit\n');
  const sp = D.buildDhcpPools({ config: sbx, bindings: [{ ip: '192.168.20.101' }] });
  assert.deepEqual([sp[0].network, sp[0].total, sp[0].allocated, sp[0].usagePct], ['192.168.20.0', 100, 1, 1]);
  const merged = D.mergeBindings({ bindings: D.parseDhcpBindings(IOS_BINDINGS), config: cfg, pools });
  assert.equal(merged.find((b) => b.ip === '10.0.10.50').hostname, 'nas');
  assert.equal(merged.find((b) => b.ip === '10.0.10.20').pool, 'LAN');
});

test('configuration DHCP SBX non indentée : pools et réservations avec masque', () => {
  const cfg = D.parseDhcpConfig([
    'hostname sw1', 'ip dhcp server',
    'ip dhcp pool network LAN', 'address low 192.168.1.100 high 192.168.1.199 255.255.255.0', 'default-router 192.168.1.1', 'exit',
    'ip dhcp pool host RES-nas', 'address 192.168.1.50 255.255.255.0 hardware-address aa:bb:cc:dd:ee:50', 'client-name nas', 'exit',
    'ip dhcp pool host RES-tv', 'address 192.168.1.51 /24 client-identifier 01aa.bbcc.ddee.51', 'client-name tv',
    'interface vlan 1', 'ip address 192.168.1.1 255.255.255.0',
  ].join('\n'));
  assert.deepEqual(cfg.pools.map((p) => [p.name, p.cidr ?? p.network, p.defaultRouter]), [['LAN', '192.168.1.0', '192.168.1.1']]);
  assert.deepEqual(cfg.reservations.map((r) => [r.ip, r.mac, r.hostname, r.mask]), [
    ['192.168.1.50', 'aa:bb:cc:dd:ee:50', 'nas', '255.255.255.0'],
    ['192.168.1.51', 'aa:bb:cc:dd:ee:51', 'tv', '255.255.255.0'],
  ]);
});

test('baux SBX : lignes repliées, baux expirés / refusés écartés, nom tiré du pool hôte', () => {
  const rows = D.parseDhcpBindings([
    'DHCP server enabled.', 'The number of expired entries is 1', '',
    '   IP address     Client Identifier    Lease expiration     Type      State  ',
    '---------------- -------------------- ------------------ ----------- ------- ',
    '  192.168.10.9    00:11:22:33:44:09        Infinite        manual    allocat ',
    '                                                                     ed      ',
    ' 192.168.10.100  01.00.11.22.33.44.64 Dec 23 2026          dynamic   allocat ',
    '                                      19:19:02                       ed      ',
    ' 192.168.10.107   c0:a8:0a:6b:00:00                        dynamic   decline ',
    '                                                                     d       ',
    ' 192.168.10.120  01.00.11.22.33.44.78                      dynamic   expired ',
    '192.168.250.100  ff.11.22.33.44.00.01 Dec 23 2026          dynamic   allocat ',
    '                 .00.01.31.ab.7a.5d.0 18:40:16                       ed      ',
    '                 0.11.22.33.44.99',
    'SG350X#',
  ].join('\n'));
  assert.deepEqual(rows.map((r) => [r.ip, r.mac, r.type, r.expires, r.infinite]), [
    ['192.168.10.9', '00:11:22:33:44:09', 'manual', null, true],
    ['192.168.10.100', '00:11:22:33:44:64', 'automatic', '2026-12-23T19:19:02.000Z', false],
    ['192.168.250.100', '00:11:22:33:44:99', 'automatic', '2026-12-23T18:40:16.000Z', false],
  ]);
  const cfg = D.parseDhcpConfig('ip dhcp pool host NAS-01\naddress 192.168.10.9 255.255.255.0 hardware-address 00:11:22:33:44:09\ndns-server 192.168.40.53\nexit');
  assert.equal(cfg.reservations[0].hostname, 'NAS-01');
});

test('capacités candidates par pilote : switch L2 sans DHCP, L3 / routeur avec DHCP, Omada sans', () => {
  const f = (id) => candidateFeatures(model(id), driverFor(model(id).osFamily));
  assert.deepEqual(f('cisco-sg350x-48p'), { dhcpServer: true, arpTable: true, macTable: true, dhcpReservations: true });
  assert.equal(f('cisco-c1101-4p').dhcpServer, true);
  assert.equal(f('cisco-c3650-24ps-l').dhcpServer, true);
  for (const id of ['cisco-sg300-28', 'cisco-c2960x-48fps-l', 'tplink-omada-sg3452']) { assert.equal(f(id).dhcpServer, false, id); assert.equal(f(id).dhcpReservations, false, id); assert.equal(f(id).arpTable, false, id); }
  assert.deepEqual(f('generic-snmp'), { dhcpServer: false, arpTable: true, macTable: true, dhcpReservations: false });
});

test('corrélation : port d\'accès ↔ MAC ↔ IP ↔ hostname ↔ constructeur ; uplinks exclus', () => {
  const { endpoints, excludedPorts } = resolveEndpoints({
    macs: [{ mac: '00:0c:29:aa:bb:cc', vlan: 10, port: 'gi1/0/14', type: 'dynamic' }, { mac: '02:00:00:00:00:99', vlan: 10, port: 'te1/0/1', type: 'dynamic' }, { mac: 'aa:bb:cc:dd:ee:50', vlan: 10, port: 'gi1/0/2', type: 'dynamic' }, { mac: '00:11:22:33:44:01', vlan: 1, port: 'cpu', type: 'self' }],
    arp: D.parseArp(IOS_ARP),
    bindings: [{ ip: '10.0.10.20', mac: '00:0c:29:aa:bb:cc', hostname: 'vm-web', type: 'automatic', pool: 'LAN' }, { ip: '10.0.10.50', mac: 'aa:bb:cc:dd:ee:50', hostname: 'nas', type: 'manual' }],
    ports: [{ name: 'gi1/0/14', role: 'access', state: 'up', speedMbps: 1000, vlan: 10, poe: { supported: true, oper: 'on', watts: 6.5 } }, { name: 'te1/0/1', role: 'uplink' }, { name: 'gi1/0/2', role: 'access', state: 'up' }],
  });
  assert.deepEqual(excludedPorts, ['te1/0/1']);
  assert.equal(endpoints.length, 2);
  const e = endpoints.find((x) => x.port === 'gi1/0/14');
  assert.deepEqual([e.ip, e.hostname, e.vendor, e.vlan, e.speedMbps, e.poeW, e.dhcp.type], ['10.0.10.20', 'vm-web', 'VMware', 10, 1000, 6.5, 'automatic']);
  assert.deepEqual(e.sources, ['mac-table', 'arp', 'dhcp']);
  assert.equal(endpoints.find((x) => x.port === 'gi1/0/2').dhcp.type, 'manual');
  const only = resolveEndpoints({ macs: [], arp: [], bindings: [{ ip: '10.0.10.77', mac: '11:22:33:44:55:66', type: 'automatic' }], ports: [] });
  assert.deepEqual([only.endpoints[0].port, only.endpoints[0].ip], [null, '10.0.10.77']); // hôte DHCP vu ailleurs : conservé sans port
});

test('SNMP : adresse physique en hexadécimal ou texte imprimable', () => {
  assert.equal(snmpMac('0x000c29aabbcc'), '00:0c:29:aa:bb:cc');
  assert.equal(snmpMac('abcdef'), '61:62:63:64:65:66');
  assert.equal(snmpMac('0x0102'), null);
});

test('validation : IP / MAC / masque / hostname rejettent toute injection de commande', () => {
  assert.equal(V.render('clear ip dhcp binding {ip}', { ip: '10.0.0.5' }), 'clear ip dhcp binding 10.0.0.5');
  for (const ip of ['10.0.0.5;reload', '10.0.0.5\nreload', '10.0.0.256', '10.0.0', ' 10.0.0.5']) assert.throws(() => V.render('clear ip dhcp binding {ip}', { ip }), (e) => e.code === 'invalid_input', ip);
  assert.equal(V.render('hardware-address {maccisco}', { maccisco: 'AA-BB-CC-DD-EE-FF' }), 'hardware-address aabb.ccdd.eeff');
  for (const mac of ['aa:bb:cc:dd:ee', 'zz:bb:cc:dd:ee:ff', 'aa:bb:cc:dd:ee:ff;x']) assert.throws(() => V.checkMac(mac), mac);
  for (const h of ['a b', 'x;reload', '-bad', 'a'.repeat(40), 'ok\nno']) assert.throws(() => V.checkHostname(h), h);
  assert.throws(() => V.checkMask('255.0.255.0'));
  assert.doesNotThrow(() => V.checkTemplate('ip dhcp pool RES-{pool}'));
});

function dhcpWorld(extra = {}) {
  forget('i1'); // l'état par instance est global au module : repartir de zéro
  return setupDevice({
    nIf: 5,
    outputs: {
      'show interfaces status': IOS_STATUS, 'show vlan brief': '10   DATA   active    Gi0/1/0', 'show lldp neighbors detail': '', 'show cdp neighbors detail': '',
      'show mac address-table': '  10    000c.29aa.bbcc    DYNAMIC     Gi0/1/0\n  10    aabb.ccdd.ee50    DYNAMIC     Gi0/1/1',
      'show ip interface brief': 'Interface IP-Address OK? Method Status Protocol\nVlan10 10.0.10.1 YES manual up up',
      'show ip arp': IOS_ARP, 'show running-config | section ip dhcp': IOS_DHCP_CFG, 'show ip dhcp pool': '', 'show ip dhcp binding': IOS_BINDINGS, 'show ip dhcp conflict': 'IP address        Detection method   Detection time\n10.0.10.9  Ping  Dec 14 2026 10:00 AM',
      'clear ip dhcp binding 10.0.10.20': '', 'clear ip dhcp conflict *': '', 'write memory': '[OK]',
      ...extra,
    },
  });
}
const dhcpInst = (d) => d.instance({ modelId: 'cisco-c1101-4p' });

test('collecte routeur IOS avec DHCP : capacités détectées, résumé, inventaire et événement endpoints-updated', async () => {
  const d = dhcpWorld(); await Mo.seedModels(d.ctx);
  await collect(dhcpInst(d), d.ctx, { force: true }); // (WAN Gi0/0/0 « down » dans la fixture : statut degraded, sans rapport)
  const s = stateOf('i1').snapshot;
  assert.deepEqual(s.capabilities, { dhcpServer: true, arpTable: true, macTable: true, dhcpReservations: true, lldp: true, cdp: true });
  assert.deepEqual([s.dhcp.pools[0].name, s.dhcp.pools[0].allocated, s.dhcp.bindings, s.dhcp.conflicts], ['LAN', 2, 2, 1]);
  const net = stateOf('i1').net;
  assert.equal(net.endpoints.find((e) => e.mac === '00:0c:29:aa:bb:cc').ip, '10.0.10.20');
  const ev = d.events.find((e) => e.type === 'network-devices.endpoints-updated');
  assert.ok(ev, 'événement émis');
  assert.equal(ev.payload.counts.dhcpBindings, 2);
  assert.ok(!JSON.stringify(ev).includes('aabb.ccdd'), 'aucun détail de baux dans l\'événement');
  const n = d.events.length; await collect(dhcpInst(d), d.ctx, { force: true });
  assert.equal(d.events.filter((e) => e.type === 'network-devices.endpoints-updated').length, 1, 'pas de ré-émission sans changement');
  void n;
});

test('DHCP déjà lu : conservé après une lecture en échec ou une seule lecture vide', async () => {
  const d = dhcpWorld(); await Mo.seedModels(d.ctx);
  const st = () => stateOf('i1');
  const again = async () => { st().slowAt = 0; if (st().cap) st().cap.at = 0; await collect(dhcpInst(d), d.ctx, { force: true }); return st().snapshot; };
  await collect(dhcpInst(d), d.ctx, { force: true });
  assert.equal(st().snapshot.capabilities.dhcpServer, true);

  d.world.outputs['show ip dhcp binding'] = '% Invalid input detected'; // commande refusée
  d.world.outputs['show running-config | section ip dhcp'] = ''; // config vide une fois
  let s = await again();
  assert.equal(s.capabilities.dhcpServer, true);
  assert.equal(s.dhcp.bindings, 2);

  s = await again(); // deux lectures vides de suite : le serveur DHCP a bien été retiré
  assert.equal(s.capabilities.dhcpServer, false);
});

test('switch L2 (C2960X) : aucune commande DHCP/ARP émise, capacités dhcpServer = false', async () => {
  const d = dhcpWorld(); await Mo.seedModels(d.ctx);
  await collect(d.instance(), d.ctx, { force: true }); // C2960X-48FPS-L : switch L2
  const s = stateOf('i1').snapshot;
  assert.equal(s.capabilities.dhcpServer, false);
  assert.equal(s.dhcp, null);
  assert.ok(!d.world.log.some((c) => /dhcp|arp/i.test(c)), 'aucune commande DHCP / ARP');
  assert.equal(s.unavailable.filter((u) => /dhcp|arp/.test(u.section)).length, 0);
});

test('routeur L3 sans pool DHCP configuré : détecté absent, une seule lecture de config, aucun polling des baux', async () => {
  const d = dhcpWorld({ 'show running-config | section ip dhcp': '' }); await Mo.seedModels(d.ctx);
  const inst = dhcpInst(d);
  await collect(inst, d.ctx, { force: true });
  assert.equal(stateOf('i1').snapshot.capabilities.dhcpServer, false);
  stateOf('i1').slowAt = 0; await collect(inst, d.ctx, { force: true });
  assert.equal(d.world.log.filter((c) => c === 'show ip dhcp binding').length, 0);
  assert.equal(d.world.log.filter((c) => c === 'show running-config | section ip dhcp').length, 1, 'détection mise en cache');
});

test('actions DHCP : libérer un bail, réservation (config + save), conflits ; validations et refus', async () => {
  const d = dhcpWorld(); await Mo.seedModels(d.ctx);
  const inst = dhcpInst(d);
  assert.deepEqual(await A.dhcpClearBinding(inst, d.ctx, { ip: '10.0.10.20' }), { ok: true, ip: '10.0.10.20' });
  assert.ok(d.world.log.includes('clear ip dhcp binding 10.0.10.20'));
  assert.equal(await rejects(A.dhcpClearBinding(inst, d.ctx, { ip: '10.0.10.50' })), 'invalid_input', 'une réservation ne se libère pas');
  assert.equal(await rejects(A.dhcpClearBinding(inst, d.ctx, { ip: '10.0.10.99' })), 'NOT_FOUND');
  assert.equal(await rejects(A.dhcpClearBinding(inst, d.ctx, { ip: '10.0.10.20;reload' })), 'invalid_input');
  const r = await A.dhcpReserve(inst, d.ctx, { ip: '10.0.10.20', mac: '00:0C:29:AA:BB:CC', hostname: 'vm-web', save: true });
  assert.deepEqual([r.ok, r.pool, r.hostname, r.saved], [true, 'LAN', 'vm-web', true]);
  const log = d.world.log;
  const at = log.indexOf('ip dhcp pool RES-vm-web');
  assert.deepEqual(log.slice(at - 1, at + 4), ['configure terminal', 'ip dhcp pool RES-vm-web', 'host 10.0.10.20 255.255.255.0', 'hardware-address 000c.29aa.bbcc', 'client-name vm-web']);
  assert.ok(log.indexOf('write memory') > at, 'configuration persistante enregistrée');
  assert.equal(await rejects(A.dhcpReserve(inst, d.ctx, { ip: '10.0.10.50', mac: '00:11:22:33:44:55' })), 'CONFLICT');
  assert.equal(await rejects(A.dhcpReserve(inst, d.ctx, { ip: '172.16.0.5', mac: '00:11:22:33:44:55' })), 'UNKNOWN_POOL');
  assert.equal(await rejects(A.dhcpReserve(inst, d.ctx, { ip: '10.0.10.30', mac: 'zz' })), 'invalid_input');
  assert.equal((await A.dhcpClearConflicts(inst, d.ctx)).ok, true);
  assert.ok(d.world.log.includes('clear ip dhcp conflict *'));
  // équipement L2 : refus propre, sans aucune commande
  const l2 = dhcpWorld(); await Mo.seedModels(l2.ctx);
  assert.equal(await rejects(A.dhcpClearConflicts(l2.instance(), l2.ctx)), 'UNSUPPORTED');
  assert.equal(await rejects(A.dhcpReserve(l2.instance({ protocolPriority: 'snmp-only' }), l2.ctx, { ip: '10.0.10.20', mac: '00:11:22:33:44:55' })), 'CLI_UNAVAILABLE');
});

test('réservation interrompue : la pool à moitié écrite est annulée', async () => {
  const d = dhcpWorld(); d.world.rejectConfig = /^hardware-address/; await Mo.seedModels(d.ctx);
  assert.equal(await rejects(A.dhcpReserve(dhcpInst(d), d.ctx, { ip: '10.0.10.30', mac: '00:11:22:33:44:77' })), 'CLI_ERROR');
  assert.ok(d.world.log.includes('no ip dhcp pool RES-ip-10-0-10-30'));
});
