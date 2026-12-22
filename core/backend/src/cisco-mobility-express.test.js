// Module cisco-mobility-express : validation, parseurs CLI (fixtures AireOS), session interactive, collecte,
// actions et MCP face à un faux contrôleur. Les sorties CLI sont synthétiques : non validées sur matériel réel.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import * as V from '../../../modules-pro/cisco-mobility-express/backend/validate.js';
import * as P from '../../../modules-pro/cisco-mobility-express/backend/parsers.js';
import { modelInfo, modelKey } from '../../../modules-pro/cisco-mobility-express/backend/models.js';
import { collect } from '../../../modules-pro/cisco-mobility-express/backend/collect.js';
import * as A from '../../../modules-pro/cisco-mobility-express/backend/actions.js';
import { openAireos } from '../../../modules-pro/cisco-mobility-express/backend/session.js';
import { stateOf } from '../../../modules-pro/cisco-mobility-express/backend/state.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });
const rejects = (p) => p.then(() => 'no-error', (e) => e.code ?? e.message);

// ── Fixtures AireOS (synthétiques) ──────────────────────────────────────────────────────────
const kv = (o) => Object.entries(o).map(([k, v]) => `${k}${'.'.repeat(Math.max(2, 46 - k.length))} ${v}`).join('\r\n');
const table = (cols, rows) => {
  const pad = (s, w) => String(s).padEnd(w);
  return [cols.map(([h, w]) => pad(h, w)).join('  '), cols.map(([, w]) => '-'.repeat(w)).join('  '), ...rows.map((r) => r.map((c, i) => pad(c, cols[i][1])).join('  '))].join('\r\n');
};
const SYSINFO = (o = {}) => kv({ 'Manufacturer\'s Name': 'Cisco Systems Inc.', 'Product Name': 'Cisco Controller', 'Product Version': '8.10.185.0', 'System Name': 'Mobility-Express-Home', 'IP Address': '192.168.1.10', 'System Up Time': '12 days 3 hrs 22 mins 5 secs', 'Number of WLANs': 2, 'Number of Active Clients': 3, 'Configured Country': 'FR - France', 'Master AP Name': 'AP-Salon', ...o });
const APS = [['AP-Salon', 'AIR-AP3802I-E-K9', '00:aa:bb:cc:dd:01', '192.168.1.21', 4], ['AP-Chambre', 'AIR-AP2802I-E-K9', '00:aa:bb:cc:dd:02', '192.168.1.22', 1], ['AP-Bureau', 'AIR-AP2802I-E-K9', '00:aa:bb:cc:dd:03', '192.168.1.23', 0]];
const AP_SUMMARY = (list = APS) => `Number of APs.................................... ${list.length}\r\n\r\nGlobal AP User Name.............................. admin\r\n\r\n${table([['AP Name', 18], ['Slots', 5], ['AP Model', 20], ['Ethernet MAC', 17], ['Location', 16], ['Country', 7], ['IP Address', 15], ['Clients', 7]], list.map(([n, m, mac, ip, c]) => [n, 2, m, mac, 'default location', 'FR', ip, c]))}`;
const WLAN_SUMMARY = (en2 = 'Enabled') => `Number of WLANs.................................. 2\r\n\r\n${table([['WLAN ID', 7], ['WLAN Profile Name / SSID', 40], ['Status', 8], ['Interface Name', 20]], [[1, 'Home / Home', 'Enabled', 'management'], [2, 'Guest / Invites', en2, 'vlan30']])}`;
const WLAN_DETAIL = (wpa = 'WPA2') => kv({ 'WLAN Identifier': 1, 'Interface': 'management', 'Security': '', '802.11 Authentication:': 'Open System', 'Static WEP Keys': 'Disabled', '802.1X': 'Disabled', 'Wi-Fi Protected Access (WPA/WPA2/WPA3)': 'Enabled', 'WPA (SSN IE)': 'Disabled', 'WPA2 (RSN IE)': wpa === 'WPA2' ? 'Enabled' : 'Disabled', 'WPA3 (RSN IE)': wpa === 'WPA3' ? 'Enabled' : 'Disabled', '802.1x ': 'Disabled', 'PSK': 'Enabled' });
const CLIENTS = [['aa:bb:cc:dd:ee:01', 'AP-Salon', 1, 1, '802.11ac'], ['aa:bb:cc:dd:ee:02', 'AP-Salon', 0, 2, '802.11n'], ['aa:bb:cc:dd:ee:03', 'AP-Chambre', 1, 1, '802.11ac']];
const CLIENT_SUMMARY = (list = CLIENTS) => `Number of Clients................................ ${list.length}\r\n\r\n${table([['MAC Address', 17], ['AP Name', 16], ['Slot', 4], ['Status', 10], ['WLAN', 4], ['Auth', 4], ['Protocol', 9], ['Port', 4]], list.map(([mac, ap, slot, wlan, proto]) => [mac, ap, slot, 'Associated', wlan, 'Yes', proto, 1]))}`;
const DETAILS = {
  'aa:bb:cc:dd:ee:01': { ip: '192.168.1.50', host: 'iphone-de-marie', ap: 'AP-Salon', slot: 1, wlan: 1, ssid: 'Home', radio: '802.11ac', ch: 36, rssi: -57, snr: 38, state: 'RUN', secs: 3520 },
  'aa:bb:cc:dd:ee:02': { ip: '192.168.1.51', host: 'thermostat', ap: 'AP-Salon', slot: 0, wlan: 2, ssid: 'Invites', radio: '802.11n', ch: 6, rssi: -78, snr: 17, state: 'RUN', secs: 90000 },
  'aa:bb:cc:dd:ee:03': { ip: '', host: '', ap: 'AP-Chambre', slot: 1, wlan: 1, ssid: 'Home', radio: '802.11ac', ch: 100, rssi: -66, snr: 28, state: 'WEBAUTH_REQD', secs: 12 },
};
const CLIENT_DETAIL = (mac) => { const d = DETAILS[mac]; return kv({ 'Client MAC Address': mac, 'Client Username': 'N/A', 'Client Hostname': d.host, 'AP Name': d.ap, 'AP radio slot Id': d.slot, 'Client State': 'Associated', 'Wireless LAN Id': d.wlan, 'Wireless LAN Network Name (SSID)': d.ssid, 'IP Address': d.ip || 'Unknown', 'Connected For': `${d.secs} secs`, 'Policy Manager State': d.state, 'Radio Type': d.radio, 'Channel': d.ch, 'Radio Signal Strength Indicator': `${d.rssi} dBm`, 'Signal to Noise Ratio': `${d.snr} dB` }); };
const ADV_A = (names = ['AP-Salon', 'AP-Chambre', 'AP-Bureau']) => table([['AP Name', 32], ['Channel', 12], ['TxPower', 14]], names.map((n, i) => [n, i ? '*100' : '*36', i ? '*2/8 (20 dBm)' : '*1/8 (23 dBm)']));
const ADV_B = (names = ['AP-Salon', 'AP-Chambre', 'AP-Bureau']) => table([['AP Name', 32], ['Channel', 12], ['TxPower', 14]], names.map((n, i) => [n, i ? '1' : '*6', '*3/5 (14 dBm)']));
const AP_GENERAL = (name) => kv({ 'Cisco AP Name': name, 'MAC Address': APS.find((a) => a[0] === name)?.[2] ?? '00:00:00:00:00:00', 'IP Address': APS.find((a) => a[0] === name)?.[3] ?? '', 'AP Model': APS.find((a) => a[0] === name)?.[1] ?? '', 'AP Up Time': '12 days, 03 h 22 m 10 s' });

// ── Faux contrôleur ─────────────────────────────────────────────────────────────────────────
function world(o = {}) {
  return {
    pass: 'pw', interactive: false, pager: false, log: [], closed: 0, answers: [], master: 'AP-Salon', aps: APS, clients: CLIENTS, wlan2: 'Enabled', saveOut: 'Configuration Saved!', rejectOnce: null, shellDown: false,
    ...o,
    outputs(cmd) {
      const w = this;
      if (cmd === 'show sysinfo') return SYSINFO({ 'Master AP Name': w.master });
      if (cmd === 'show ap summary') return AP_SUMMARY(w.aps);
      if (cmd === 'show wlan summary') return WLAN_SUMMARY(w.wlan2);
      if (cmd === 'show client summary') return CLIENT_SUMMARY(w.clients);
      if (cmd === 'show advanced 802.11a summary') return ADV_A(w.aps.map((a) => a[0]));
      if (cmd === 'show advanced 802.11b summary') return ADV_B(w.aps.map((a) => a[0]));
      if (cmd === 'show cpu') return 'Current CPU(s) usage: 14%';
      if (cmd === 'show memory statistics') return 'Total System Memory...... 1000\r\nFree System Memory...... 400';
      if (/^show wlan \d+$/.test(cmd)) return WLAN_DETAIL(cmd.endsWith('2') ? 'WPA3' : 'WPA2');
      let m = /^show client detail (\S+)$/.exec(cmd); if (m && DETAILS[m[1]]) return CLIENT_DETAIL(m[1]);
      m = /^show ap config general (\S+)$/.exec(cmd); if (m) return AP_GENERAL(m[1]);
      if (cmd === 'show run-config summary') return 'snmp community public\r\nusername admin password SuperSecret123\r\nwlan Home 1 Home';
      return null;
    },
  };
}
function fakeShell(w) {
  return async (target) => {
    if (w.shellDown) throw Object.assign(new Error('x'), { code: 'CONNECT' });
    let state = w.interactive ? 'user' : 'prompt'; let buf = w.interactive ? '\r\nUser:' : '\r\n(Cisco Controller) >'; let waiter = null; let rest = ''; let after = '';
    const PROMPT = '\r\n\r\n(Cisco Controller) >';
    const check = () => {
      if (!waiter) return;
      const m = waiter.re.exec(buf);
      if (m) { const end = m.index + m[0].length; const output = buf.slice(0, end); buf = buf.slice(end); const x = waiter; waiter = null; x.resolve({ output, before: output.slice(0, output.length - m[0].length), match: m[0] }); }
    };
    const out = (s) => { buf += s; check(); };
    return {
      write: (s) => { w.log.push(`<write:${JSON.stringify(s)}>`); if (state === 'pager') { state = 'prompt'; out(rest + PROMPT); } },
      writeln: (c) => {
        w.answers.push(c);
        if (state === 'user') { state = 'pass'; return out('\r\nPassword:'); }
        if (state === 'pass') { if (c === w.pass) { state = 'prompt'; return out('\r\n\r\n(Cisco Controller) >'); } state = 'user'; return out('\r\nAuthentication failed\r\n\r\nUser:'); }
        if (state === 'confirm') {
          if (c !== 'y') return out(`${c}\r\nCancelled${PROMPT}`);
          state = 'prompt'; return out(`y\r\n${after}${PROMPT}`);
        }
        w.log.push(c);
        if (c === 'config paging disable') return out(`${c}${PROMPT}`);
        if (/^config ap reset /.test(c)) { state = 'confirm'; after = 'AP is restarting'; return out(`${c}\r\nAre you sure you want to restart the AP? (y/n)`); }
        if (c === 'save config') { state = 'confirm'; after = w.saveOut; return out(`${c}\r\n\r\nAre you sure you want to save? (y/n)`); }
        if (/^config /.test(c)) {
          if (w.rejectOnce && w.rejectOnce.test(c)) { w.rejectOnce = null; return out(`${c}\r\nRequest failed: radio must be disabled${PROMPT}`); }
          if (/ghost/.test(c)) return out(`${c}\r\nError: AP ghost does not exist${PROMPT}`);
          return out(`${c}${PROMPT}`);
        }
        const body = w.outputs(c);
        if (body === null) return out(`${c}\r\n\r\nIncorrect input! Use '?' to see the available commands.${PROMPT}`);
        if (w.pager && c === 'show ap summary') { const cut = body.indexOf('\r\n', Math.floor(body.length / 2)) + 2; rest = body.slice(cut); state = 'pager'; return out(`${c}\r\n${body.slice(0, cut)}\r\n--More-- or (q)uit`); }
        out(`${c}\r\n${body}${PROMPT}`);
      },
      expect: (re) => new Promise((resolve) => { waiter = { re, resolve }; check(); }),
      close: () => { w.closed++; },
    };
  };
}
function inMemoryDb() {
  const cols = new Map();
  const get = (n) => { if (!cols.has(n)) cols.set(n, []); return cols.get(n); };
  const match = (d, f = {}) => Object.entries(f).every(([k, v]) => (v && typeof v === 'object' && !(v instanceof Date) ? true : d[k] === v));
  const col = (name, scope = {}) => ({
    find: (f) => ({ toArray: async () => get(name).filter((d) => match(d, { ...f, ...scope })).map((d) => ({ ...d })) }),
    findOne: async (f) => { const d = get(name).find((x) => match(x, { ...f, ...scope })); return d ? { ...d } : null; },
    insertOne: async (doc) => { get(name).push({ ...doc, ...scope }); },
    updateOne: async (f, u, o) => { const d = get(name).find((x) => match(x, { ...f, ...scope })); if (d) Object.assign(d, u.$set); else if (o?.upsert) get(name).push({ ...f, ...u.$set, ...scope }); },
    deleteMany: async () => {},
  });
  return { forInstance: (id) => ({ collection: (n) => col(`mod_${n}`, { instanceId: String(id) }) }) };
}
let seq = 0;
function setup(wo = {}) {
  const w = world(wo); const events = []; const db = inMemoryDb();
  const ctx = {
    moduleId: 'cisco-mobility-express', db, logger: { warn() {}, info() {} },
    events: { emit: (type, payload, o) => events.push({ type, payload, ...o }) },
    connectors: { ssh: { shell: fakeShell(w) }, snmp: { get: async (_t, oids) => oids.map((o) => ({ oid: o, value: o.endsWith('5.1.0') ? 21 : o.endsWith('5.2.0') ? 1000 : o.endsWith('5.3.0') ? 500 : 8_640_000 })) } },
  };
  const instance = (cfg = {}) => ({ id: `cme${++seq}`, name: 'ME', enabled: true, config: { host: '192.168.1.10', username: 'admin', password: 'pw', pollingIntervalSec: 10, ...cfg } });
  return { w, ctx, events, instance };
}
const types = (events) => events.map((e) => e.type.replace('cisco-mobility-express.', ''));

// ── Validation ──────────────────────────────────────────────────────────────────────────────
test('normConfig : défauts, bornes, secrets obligatoires, SNMP incomplet désactivé', () => {
  const c = V.normConfig({ host: '10.0.0.1', username: 'admin', password: 'x' });
  assert.equal(c.sshPort, 22); assert.equal(c.pollSec, 30); assert.equal(c.snmpEnabled, false);
  assert.equal(V.normConfig({ host: '10.0.0.1', username: 'a', password: 'x', pollingIntervalSec: 1 }).pollSec, 10);
  assert.equal(V.normConfig({ host: '10.0.0.1', username: 'a', password: 'x', pollingIntervalSec: 99999 }).pollSec, 3600);
  assert.equal(V.normConfig({ host: '10.0.0.1', username: 'a', password: 'x', snmpEnabled: true }).snmpEnabled, false);
  assert.equal(V.normConfig({ host: '10.0.0.1', username: 'a', password: 'x', snmpEnabled: true, snmpCommunity: 'c' }).snmpEnabled, true);
  assert.throws(() => V.normConfig({ host: 'a b', username: 'a', password: 'x' }), { code: 'invalid_target' });
  assert.throws(() => V.normConfig({ host: '10.0.0.1', username: 'a;b', password: 'x' }), { code: 'invalid_target' });
  assert.throws(() => V.normConfig({ host: '10.0.0.1', username: 'a' }), { code: 'invalid_target' });
});

test('entrées validées : AP, WLAN, MAC, radio — aucune injection', () => {
  for (const bad of ['AP; reload', 'ap name', 'ap\nreset', '', 'x'.repeat(40), '-a', 'a|b', '$(id)']) assert.throws(() => V.checkApName(bad), { code: 'invalid_input' }, bad);
  assert.equal(V.checkApName('AP-Salon.1'), 'AP-Salon.1');
  assert.equal(V.checkWlanId('12'), 12); for (const b of [0, 513, 1.5, 'a', '1;2', null]) assert.throws(() => V.checkWlanId(b));
  assert.equal(V.checkMac('AA-BB-CC-DD-EE-01'), 'aa:bb:cc:dd:ee:01'); assert.equal(V.checkMac('aabb.ccdd.ee01'), 'aa:bb:cc:dd:ee:01');
  for (const b of ['aa:bb', 'zz:bb:cc:dd:ee:01', 'aa:bb:cc:dd:ee:01;x', 5]) assert.throws(() => V.checkMac(b));
  assert.equal(V.checkChannel(36, 'a'), 36); assert.equal(V.checkChannel('auto', 'b'), 'auto');
  assert.throws(() => V.checkChannel(14, 'b')); assert.throws(() => V.checkChannel(37, 'a')); assert.throws(() => V.checkChannel(6, 'a'));
  assert.equal(V.checkTxLevel(3), 3); assert.throws(() => V.checkTxLevel(9)); assert.throws(() => V.checkTxLevel('3;x'));
  assert.throws(() => V.checkSlot(2));
});

test('redactConfig masque secrets, communautés et mots de passe', () => {
  const r = V.redactConfig('snmp community public\nusername admin password SuperSecret123\nwlan psk abc\nhostname x');
  assert.ok(!/public|SuperSecret123|abc/.test(r)); assert.match(r, /hostname x/); assert.match(r, /\*{8}/);
});

test('registre matériel : SKU → modèle, inconnu sans erreur', () => {
  assert.equal(modelKey('AIR-AP3802I-A-K9'), 'AIR-AP3802I'); assert.equal(modelKey('air-ap2802e-e-k9'), 'AIR-AP2802E');
  assert.equal(modelKey('C9120AXI-E'), null); assert.equal(modelKey(null), null);
  const m = modelInfo('AIR-AP3802I-E-K9'); assert.equal(m.fra, true); assert.equal(m.poe, '802.3at'); assert.equal(m.mimo, '4x4:3');
  assert.equal(modelInfo('AIR-AP1832I-E-K9').fra, false);
});

// ── Parseurs ────────────────────────────────────────────────────────────────────────────────
test('parseUptime : formats AireOS', () => {
  assert.equal(P.parseUptime('12 days 3 hrs 22 mins 5 secs'), 12 * 86400 + 3 * 3600 + 22 * 60 + 5);
  assert.equal(P.parseUptime('12 days, 03 h 22 m 10 s'), 12 * 86400 + 3 * 3600 + 22 * 60 + 10);
  assert.equal(P.parseUptime('3520 secs'), 3520); assert.equal(P.parseUptime('N/A'), null); assert.equal(P.parseUptime(undefined), null);
});

test('parseSysinfo / parseApSummary / parseWlanSummary / parseClientSummary', () => {
  const s = P.parseSysinfo(SYSINFO());
  assert.deepEqual({ v: s.aireosVersion, n: s.name, ip: s.ip, c: s.clients, w: s.wlans, m: s.masterAp }, { v: '8.10.185.0', n: 'Mobility-Express-Home', ip: '192.168.1.10', c: 3, w: 2, m: 'AP-Salon' });
  assert.equal(s.uptimeSec, 12 * 86400 + 3 * 3600 + 22 * 60 + 5);
  const a = P.parseApSummary(AP_SUMMARY());
  assert.equal(a.count, 3); assert.equal(a.aps.length, 3);
  assert.deepEqual(a.aps[0], { name: 'AP-Salon', slots: 2, model: 'AIR-AP3802I-E-K9', mac: '00:aa:bb:cc:dd:01', ip: '192.168.1.21', clients: 4, status: 'Registered' });
  const w = P.parseWlanSummary(WLAN_SUMMARY('Disabled'));
  assert.deepEqual(w.map((x) => [x.id, x.profile, x.ssid, x.enabled, x.iface]), [[1, 'Home', 'Home', true, 'management'], [2, 'Guest', 'Invites', false, 'vlan30']]);
  const c = P.parseClientSummary(CLIENT_SUMMARY());
  assert.equal(c.count, 3); assert.deepEqual([c.clients[0].mac, c.clients[0].ap, c.clients[0].slot, c.clients[0].wlanId, c.clients[0].protocol], ['aa:bb:cc:dd:ee:01', 'AP-Salon', 1, 1, '802.11ac']);
});

test('parseClientDetail : RSSI/SNR/état/IP ; IP inconnue = null', () => {
  const d = P.parseClientDetail(CLIENT_DETAIL('aa:bb:cc:dd:ee:01'));
  assert.deepEqual([d.ip, d.hostname, d.ap, d.slot, d.ssid, d.protocol, d.channel, d.rssi, d.snr, d.state, d.durationSec], ['192.168.1.50', 'iphone-de-marie', 'AP-Salon', 1, 'Home', '802.11ac', 36, -57, 38, 'RUN', 3520]);
  const web = P.parseClientDetail(CLIENT_DETAIL('aa:bb:cc:dd:ee:03'));
  assert.equal(web.ip, null); assert.equal(web.state, 'WEBAUTH_REQD');
});

test('parseWlanDetail : sécurité WPA2-PSK / WPA3 ; VLAN depuis l\'interface', () => {
  assert.equal(P.parseWlanDetail(WLAN_DETAIL('WPA2')).security, 'WPA2-PSK');
  assert.equal(P.parseWlanDetail(WLAN_DETAIL('WPA3')).security, 'WPA3-PSK');
  assert.equal(P.parseWlanDetail('Interface........ vlan30\r\nWPA2 (RSN IE)......... Disabled').vlan, 30);
  assert.equal(P.parseWlanDetail('foo').security, 'Open');
});

test('parseAdvancedSummary / parseApConfigGeneral / cpu / mémoire', () => {
  const r = P.parseAdvancedSummary(ADV_A());
  assert.deepEqual(r[0], { ap: 'AP-Salon', channel: 36, channelAuto: true, txLevel: 1, txDbm: 23, txAuto: true });
  assert.equal(P.parseAdvancedSummary(ADV_B())[1].channelAuto, false);
  const g = P.parseApConfigGeneral(`${AP_GENERAL('AP-Salon')}\r\nMobility Express Role............................ Primary`);
  assert.equal(g.model, 'AIR-AP3802I-E-K9'); assert.equal(g.masterHint, true); assert.equal(g.uptimeSec, 12 * 86400 + 3 * 3600 + 22 * 60 + 10);
  assert.equal(P.parseApConfigGeneral(AP_GENERAL('AP-Chambre')).masterHint, null);
  assert.equal(P.parseCpu('Current CPU(s) usage: 14%'), 14); assert.equal(P.parseCpu('nothing'), null);
  assert.equal(P.parseMemory('Total System Memory...... 1000\r\nFree System Memory...... 400'), 60); assert.equal(P.parseMemory('x'), null);
  assert.deepEqual(P.parseApSummary('garbage'), { count: null, aps: [] });
});

// ── Session interactive ─────────────────────────────────────────────────────────────────────
test('session : login User:/Password:, pagination désactivée, pager et confirmations (y/n)', async () => {
  const { w, ctx } = setup({ interactive: true, pager: true });
  const cfg = V.normConfig({ host: '10.0.0.1', username: 'admin', password: 'pw' });
  const s = await openAireos(cfg, ctx);
  assert.deepEqual(w.answers.slice(0, 2), ['admin', 'pw']); assert.ok(w.log.includes('config paging disable'));
  const out = await s.run('show ap summary');
  assert.ok(w.log.includes('<write:" ">') && /AP-Salon/.test(out) && /AP-Bureau/.test(out) && !/--More--/.test(out));
  assert.equal(await rejects(s.run('show bogus')), 'CLI_ERROR');
  assert.equal(await rejects(s.run('show ap summary', { confirm: true })), 'invalid_input'); // confirm refusé hors liste blanche
  assert.equal(await rejects(s.run('show sysinfo\nconfig ap reset X')), 'invalid_input'); // pas d'injection de ligne
  s.close(); assert.ok(w.closed >= 1);
});

test('session : mauvais mot de passe = AUTH, canal fermé ; hôte injoignable = code', async () => {
  const bad = setup({ interactive: true });
  const cfg = V.normConfig({ host: '10.0.0.1', username: 'admin', password: 'nope' });
  assert.equal(await rejects(openAireos(cfg, bad.ctx)), 'AUTH'); assert.equal(bad.w.closed, 1);
  const down = setup({ shellDown: true });
  assert.equal(await rejects(openAireos(cfg, down.ctx)), 'CONNECT');
  const direct = setup({ pass: 'x' }); // SSH authentifie, pas de prompt User:
  assert.ok((await openAireos(cfg, direct.ctx)).run);
});

// ── Collecte ────────────────────────────────────────────────────────────────────────────────
test('collecte : contrôleur, APs, radios, WLANs, clients (RSSI/SNR/bande), totaux', async () => {
  const { ctx, events, instance } = setup();
  const inst = instance();
  assert.equal((await collect(inst, ctx, { force: true })).status, 'ok');
  const s = stateOf(inst.id).snapshot;
  assert.equal(s.controller.aireosVersion, '8.10.185.0'); assert.equal(s.controller.masterAp, 'AP-Salon');
  assert.deepEqual([s.controller.apsRegistered, s.controller.apsConfigured, s.controller.clientsTotal, s.controller.cpuPct, s.controller.memPct], [3, 3, 3, 14, 60]);
  const salon = s.aps.find((a) => a.name === 'AP-Salon');
  assert.equal(salon.role, 'Master'); assert.equal(s.aps.find((a) => a.name === 'AP-Bureau').role, 'Subordinate');
  assert.equal(salon.modelInfo.key, 'AIR-AP3802I'); assert.equal(salon.uptimeSec, 12 * 86400 + 3 * 3600 + 22 * 60 + 10); assert.equal(salon.clients, 4);
  assert.deepEqual(salon.radios.map((r) => [r.slot, r.band, r.channel, r.txDbm]), [[0, '2.4', 6, 14], [1, '5', 36, 23]]);
  assert.deepEqual(s.wlans.map((x) => [x.id, x.ssid, x.enabled, x.vlan, x.security, x.clients]), [[1, 'Home', true, null, 'WPA2-PSK', 2], [2, 'Invites', true, 30, 'WPA3-PSK', 1]]);
  const c1 = s.clients.find((c) => c.mac === 'aa:bb:cc:dd:ee:01');
  assert.deepEqual([c1.ip, c1.hostname, c1.ap, c1.ssid, c1.band, c1.protocol, c1.rssi, c1.snr, c1.state], ['192.168.1.50', 'iphone-de-marie', 'AP-Salon', 'Home', '5', '802.11ac', -57, 38, 'RUN']);
  assert.equal(s.clients.find((c) => c.mac === 'aa:bb:cc:dd:ee:02').band, '2.4'); assert.equal(s.clients.find((c) => c.mac === 'aa:bb:cc:dd:ee:03').state, 'WEBAUTH_REQD');
  assert.deepEqual(s.clientsByBand, { '2.4': 1, '5': 2 });
  assert.ok(types(events).includes('metrics')); assert.ok(!types(events).includes('ap-disjoined'));
  assert.ok(!JSON.stringify(events).includes('"pw"'));
});

test('collecte : AP disjoint → alerte/événement, retour → ap-recovered, bascule du maître → master-failover', async () => {
  const { w, ctx, events, instance } = setup();
  const inst = instance();
  await collect(inst, ctx, { force: true });
  w.aps = APS.filter((a) => a[0] !== 'AP-Chambre'); w.clients = CLIENTS.filter((c) => c[1] !== 'AP-Chambre');
  const r = await collect(inst, ctx, { force: true });
  assert.equal(r.status, 'degraded');
  const s = stateOf(inst.id).snapshot;
  assert.deepEqual([s.controller.apsRegistered, s.controller.apsConfigured], [2, 3]);
  assert.equal(s.aps.find((a) => a.name === 'AP-Chambre').status, 'Disjoined'); assert.deepEqual(s.alerts, [{ kind: 'ap-disjoined', id: 'AP-Chambre', severity: 'warning' }]);
  const ev = events.find((e) => e.type === 'cisco-mobility-express.ap-disjoined');
  assert.deepEqual([ev.payload.ap, ev.severity, ev.persist], ['AP-Chambre', 'warning', true]);
  await collect(inst, ctx, { force: true }); // pas de doublon d'événement
  assert.equal(types(events).filter((t) => t === 'ap-disjoined').length, 1);
  w.aps = APS; w.clients = CLIENTS;
  assert.equal((await collect(inst, ctx, { force: true })).status, 'ok');
  assert.equal(types(events).filter((t) => t === 'ap-recovered').length, 1);
  w.master = 'AP-Bureau';
  await collect(inst, ctx, { force: true });
  const f = events.find((e) => e.type === 'cisco-mobility-express.master-failover');
  assert.deepEqual([f.payload, f.severity, f.persist], [{ from: 'AP-Salon', to: 'AP-Bureau' }, 'critical', true]);
  assert.equal(stateOf(inst.id).snapshot.aps.find((a) => a.name === 'AP-Bureau').role, 'Master');
});

test('collecte : résumé AP illisible ≠ flotte disjointe ; WLAN basculé hors module = wlan-changed', async () => {
  const { w, ctx, events, instance } = setup();
  const inst = instance();
  await collect(inst, ctx, { force: true });
  const orig = w.outputs.bind(w);
  w.outputs = (c) => (c === 'show ap summary' ? 'Number of APs.... 3\r\n\r\nrubbish' : orig(c));
  const r = await collect(inst, ctx, { force: true });
  assert.equal(r.status, 'degraded');
  const s = stateOf(inst.id).snapshot;
  assert.ok(s.aps.every((a) => a.status === 'Registered')); assert.ok(s.unavailable.some((u) => u.section === 'cli:apSummary'));
  assert.ok(!types(events).includes('ap-disjoined'));
  w.outputs = orig; w.wlan2 = 'Disabled';
  await collect(inst, ctx, { force: true });
  assert.equal(events.filter((e) => e.type === 'cisco-mobility-express.wlan-changed').at(-1).payload.enabled, false);
});

test('collecte : SNMP (CPU/RAM) prioritaire ; échec SNMP = section indisponible ; contrôleur injoignable = down après 2 échecs', async () => {
  const a = setup(); const i1 = a.instance({ snmpEnabled: true, snmpCommunity: 'pub' });
  await collect(i1, a.ctx, { force: true });
  const s = stateOf(i1.id).snapshot;
  assert.deepEqual([s.controller.cpuPct, s.controller.memPct, s.transports.snmp], [21, 50, true]);
  const b = setup(); b.ctx.connectors.snmp.get = async () => { throw Object.assign(new Error('x'), { code: 'TIMEOUT' }); };
  const i2 = b.instance({ snmpEnabled: true, snmpCommunity: 'pub' });
  assert.equal((await collect(i2, b.ctx, { force: true })).status, 'ok');
  assert.ok(stateOf(i2.id).snapshot.unavailable.some((u) => u.section === 'snmp'));
  const c = setup({ shellDown: true }); const i3 = c.instance();
  assert.equal((await collect(i3, c.ctx, { force: true })).status, 'degraded');
  assert.equal((await collect(i3, c.ctx, { force: true })).status, 'down');
  assert.equal(types(c.events).filter((t) => t === 'down').length, 1);
  c.w.shellDown = false;
  assert.equal((await collect(i3, c.ctx, { force: true })).status, 'ok'); assert.ok(types(c.events).includes('recovered'));
  const d = setup({ pass: 'other', interactive: true }); assert.equal((await collect(d.instance(), d.ctx, { force: true })).status, 'degraded');
});

// ── Actions ─────────────────────────────────────────────────────────────────────────────────
test('actions : WLAN, LED, reboot (confirmation y/n, AP maître protégé), radio, deauth', async () => {
  const { w, ctx, instance } = setup();
  const inst = instance();
  await A.setWlan(inst, ctx, { wlanId: 2, enabled: false });
  assert.ok(w.log.includes('config wlan disable 2'));
  await A.setWlan(inst, ctx, { wlanId: 1, enabled: true }); assert.ok(w.log.includes('config wlan enable 1'));
  assert.equal(await rejects(A.setWlan(inst, ctx, { wlanId: 9, enabled: true })), 'NOT_FOUND');
  assert.equal(await rejects(A.setWlan(inst, ctx, { wlanId: '1;reload', enabled: true })), 'invalid_input');
  assert.equal(stateOf(inst.id).dirty, true);

  await A.flashLed(inst, ctx, { name: 'AP-Chambre' }); assert.ok(w.log.includes('config ap led-state flash 60 AP-Chambre'));
  assert.equal(await rejects(A.flashLed(inst, ctx, { name: 'ghost' })), 'NOT_FOUND');
  assert.equal(await rejects(A.flashLed(inst, ctx, { name: 'AP-Salon; reload' })), 'invalid_input');

  const before = w.answers.length;
  await A.rebootAp(inst, ctx, { name: 'AP-Chambre' });
  assert.ok(w.log.includes('config ap reset AP-Chambre')); assert.deepEqual(w.answers.slice(before).filter((x) => x === 'y'), ['y']);
  assert.equal(await rejects(A.rebootAp(inst, ctx, { name: 'AP-Salon' })), 'MASTER_CONFIRM'); assert.ok(!w.log.includes('config ap reset AP-Salon'));
  assert.equal((await A.rebootAp(inst, ctx, { name: 'AP-Salon', confirmMaster: true })).master, true);

  await A.setRadio(inst, ctx, { name: 'AP-Salon', slot: 1, txPowerLevel: 3, channel: 44 });
  assert.ok(w.log.includes('config 802.11a txPower ap 3 AP-Salon') && w.log.includes('config 802.11a channel ap AP-Salon 44'));
  await A.setRadio(inst, ctx, { name: 'AP-Salon', slot: 0, channel: 'auto' }); assert.ok(w.log.includes('config 802.11b channel ap AP-Salon global'));
  for (const bad of [{ slot: 1, channel: 14 }, { slot: 0, channel: 44 }, { slot: 1, txPowerLevel: 9 }, { slot: 2, channel: 1 }, { slot: 1 }]) assert.equal(await rejects(A.setRadio(inst, ctx, { name: 'AP-Salon', ...bad })), 'invalid_input', JSON.stringify(bad));
  w.rejectOnce = /channel ap AP-Salon 48/; // radio à désactiver : repli désactive/applique/réactive
  await A.setRadio(inst, ctx, { name: 'AP-Salon', slot: 1, channel: 48 });
  const i = w.log.lastIndexOf('config 802.11a disable AP-Salon'); assert.ok(i > 0 && w.log[i + 1] === 'config 802.11a channel ap AP-Salon 48' && w.log[i + 2] === 'config 802.11a enable AP-Salon');

  await A.deauthClient(inst, ctx, { mac: 'AA-BB-CC-DD-EE-01' }); assert.ok(w.log.includes('config client deauthenticate aa:bb:cc:dd:ee:01'));
  assert.equal(await rejects(A.deauthClient(inst, ctx, { mac: 'aa:bb:cc:dd:ee:99' })), 'NOT_FOUND');
  assert.equal(await rejects(A.deauthClient(inst, ctx, { mac: 'x' })), 'invalid_input');
});

test('actions : save config (confirmation, indicateur, événement) et échec de sauvegarde', async () => {
  const { w, ctx, events, instance } = setup();
  const inst = instance();
  await A.setWlan(inst, ctx, { wlanId: 1, enabled: true });
  assert.equal(stateOf(inst.id).dirty, true);
  assert.equal((await A.saveConfig(inst, ctx)).saved, true);
  assert.equal(stateOf(inst.id).dirty, false); assert.ok(w.log.includes('save config')); assert.ok(types(events).includes('config-saved'));
  w.saveOut = 'Something went wrong';
  assert.equal(await rejects(A.saveConfig(inst, ctx)), 'SAVE_FAILED');
  assert.equal(await rejects(A.rebootAp(inst, ctx, { name: 'AP-Chambre' }).then(() => A.setWlan({ ...inst, config: { ...inst.config, password: undefined } }, ctx, { wlanId: 1, enabled: true }))), 'invalid_target');
});

test('console (secrets masqués) et probe (version, AP maître, nb d\'APs ; codes seulement)', async () => {
  const { ctx, instance } = setup();
  const c = await A.consoleInfo(instance(), ctx);
  assert.match(c.sysinfo, /8\.10\.185\.0/); assert.ok(!/SuperSecret123|community public/.test(c.runConfig)); assert.match(c.runConfig, /\*{8}/);
  const p = await A.probe({ host: '192.168.1.10', username: 'admin', password: 'pw' }, ctx);
  assert.deepEqual([p.ok, p.aireosVersion, p.masterAp, p.apCount], [true, '8.10.185.0', 'AP-Salon', 3]);
  assert.equal(await rejects(A.probe({ host: '192.168.1.10', username: 'admin', password: 'bad' }, setup({ interactive: true }).ctx)), 'AUTH');
});

// ── Loader réel, routes, MCP ────────────────────────────────────────────────────────────────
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

test('loader réel : manifeste valide, 5 outils MCP cisco_mobility_express_*, secrets masqués, RBAC des routes', async () => {
  const { app, admin, viewer, url } = await setupServer();
  const m = (await app.inject({ url: '/api/modules', headers: admin })).json().find((x) => x.id === 'cisco-mobility-express');
  assert.equal(m?.status, 'loaded', m?.error);
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  const names = (await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('cisco_mobility_express_')).sort();
  assert.deepEqual(names, ['cisco_mobility_express_ap_action', 'cisco_mobility_express_find_client', 'cisco_mobility_express_get_controller_status', 'cisco_mobility_express_get_topology_facts', 'cisco_mobility_express_list_clients', 'cisco_mobility_express_toggle_wlan']);
  const mk = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'cisco-mobility-express', name: 'ME-Home', config: { instanceName: 'ME-Home', host: '10.0.0.9', username: 'admin', password: 'SECRET-PW-1', snmpEnabled: true, snmpCommunity: 'SECRET-COMM-2' } } });
  assert.equal(mk.statusCode, 201, mk.body);
  const body = JSON.stringify((await app.inject({ url: '/api/instances', headers: admin })).json());
  for (const s of ['SECRET-PW-1', 'SECRET-COMM-2']) assert.ok(!body.includes(s), `${s} fuité`);
  assert.match(body, /\*{8}/);
  const id = mk.json().id ?? mk.json()._id;
  const base = `/api/modules/cisco-mobility-express`;
  assert.equal((await app.inject({ url: `${base}/instances/${id}/latest`, headers: viewer })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: `${base}/instances/${id}/save`, headers: viewer, payload: {} })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: `${base}/test-connection`, headers: viewer, payload: { host: '10.0.0.9' } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: `${base}/instances/${id}/aps/AP%3Breload/reboot`, headers: admin, payload: {} })).statusCode, 400);
  assert.equal((await app.inject({ url: `${base}/instances/inconnue/latest`, headers: admin })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/modules/cisco-mobility-express/instances/x/latest' })).statusCode, 401);
});

test('MCP : outils d\'action masqués aux clés en lecture seule', async () => {
  const { app, admin, url } = await setupServer();
  const key = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ro' } })).json();
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key.key ?? key.token ?? key.secret}` } } }));
  cleanups.push(() => c.close());
  const names = (await c.listTools()).tools.map((t) => t.name);
  for (const n of ['get_controller_status', 'list_clients', 'find_client']) assert.ok(names.includes(`cisco_mobility_express_${n}`), n);
  assert.ok(!names.includes('cisco_mobility_express_toggle_wlan') && !names.includes('cisco_mobility_express_ap_action'));
});

test('handlers MCP : statut, filtres clients, recherche, actions auditées (instance résolue)', async () => {
  const M = await import('../../../modules-pro/cisco-mobility-express/backend/mcp.js');
  const { w, ctx, events, instance } = setup();
  const mctx = { ...ctx, instance: instance() };
  const st = await M.getControllerStatus({}, mctx);
  assert.equal(st.controller.masterAp, 'AP-Salon'); assert.equal(st.aps.length, 3); assert.equal(st.clientsByBand['5'], 2);
  assert.ok(!JSON.stringify(st).includes('pw"'));
  assert.equal((await M.listClients({}, mctx)).total, 3);
  assert.equal((await M.listClients({ apName: 'AP-Salon' }, mctx)).total, 2);
  assert.equal((await M.listClients({ band: '2.4' }, mctx)).clients[0].hostname, 'thermostat');
  assert.equal((await M.listClients({ ssid: 'Invites', band: '5' }, mctx)).total, 0);
  const f = await M.findClient({ query: 'iphone' }, mctx); assert.deepEqual([f.found, f.clients[0].ap, f.clients[0].band], [1, 'AP-Salon', '5']);
  assert.equal((await M.findClient({ query: '192.168.1.51' }, mctx)).clients[0].hostname, 'thermostat');
  assert.equal((await M.findClient({ query: 'aa:bb:cc:dd:ee:03' }, mctx)).clients[0].ap, 'AP-Chambre');
  assert.equal((await M.findClient({ query: 'zzzz' }, mctx)).found, 0);
  await M.toggleWlan({ wlanId: 2, enabled: false }, mctx); assert.ok(w.log.includes('config wlan disable 2'));
  await M.apAction({ apName: 'AP-Chambre', action: 'flash_led' }, mctx); assert.ok(w.log.includes('config ap led-state flash 60 AP-Chambre'));
  await M.apAction({ apName: 'AP-Chambre', action: 'reboot' }, mctx); assert.ok(w.log.includes('config ap reset AP-Chambre'));
  await assert.rejects(M.apAction({ apName: 'AP-Salon', action: 'reboot' }, mctx), { message: 'MASTER_CONFIRM' });
  assert.ok(events.filter((e) => e.type === 'cisco-mobility-express.action').length >= 3);
  await assert.rejects(M.toggleWlan({ wlanId: 99, enabled: true }, mctx), { message: 'NOT_FOUND' });
});
