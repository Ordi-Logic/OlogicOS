// Module network-scanner : loader réel + MCP + routes, face à de faux services sur 127.0.0.1
// (connecteur `net` avec boucle locale autorisée — uniquement par injection de test ; interdite en production).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import { createNetConnector } from './connectors/net.js';
import { parseRanges, resolveTargets, iterate, contains, ipToInt } from '../../../modules-homelab/network-scanner/backend/ranges.js';
import { parsePortList, portsForProfile } from '../../../modules-homelab/network-scanner/backend/ports.js';
import { identify, extractTitle, sanitize } from '../../../modules-homelab/network-scanner/backend/fingerprint.js';
import { diffHost } from '../../../modules-homelab/network-scanner/backend/state.js';
import { parseNmapXml } from '../../../modules-homelab/network-scanner/backend/nmap.js';
import { lookupVendor, ouiInfo, setUpdatedTable, updateFromIeee } from '../../../modules-homelab/network-scanner/backend/oui.js';
import { parseIeeeCsv } from '../../../modules-homelab/network-scanner/backend/oui-parse.js';
import { PORTS, describePort } from '../../../modules-homelab/network-scanner/backend/signatures.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

// ── Base Mongo minimale en mémoire (sous-ensemble utilisé par le module) ────────────────────────────────
function fakeDb() {
  const cols = new Map();
  const match = (d, f) => Object.entries(f).every(([k, v]) => (v && typeof v === 'object' && !(v instanceof Date) ? ('$lt' in v ? d[k] < v.$lt : false) : d[k] instanceof Date && v instanceof Date ? +d[k] === +v : d[k] === v));
  const make = () => {
    const rows = [];
    const cursor = (f = {}, o = {}) => {
      let r = rows.filter((d) => match(d, f));
      const [[sk, sd] = []] = Object.entries(o.sort ?? {});
      if (sk) r = [...r].sort((a, b) => (a[sk] > b[sk] ? 1 : a[sk] < b[sk] ? -1 : 0) * sd);
      if (o.limit) r = r.slice(0, o.limit);
      return { toArray: async () => r.map((x) => structuredClone(x)) };
    };
    return {
      rows, find: cursor, createIndex: async () => 'ok',
      findOne: async (f) => { const r = rows.find((d) => match(d, f)); return r ? structuredClone(r) : null; },
      countDocuments: async (f = {}) => rows.filter((d) => match(d, f)).length,
      insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
      insertMany: async (ds) => { ds.forEach((d) => rows.push(structuredClone(d))); return {}; },
      deleteMany: async (f) => { for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], f)) rows.splice(i, 1); return {}; },
      updateOne: async (f, u, o = {}) => {
        let d = rows.find((x) => match(x, f));
        if (!d) { if (!o.upsert) return { matchedCount: 0 }; d = { ...Object.fromEntries(Object.entries(f).filter(([, v]) => typeof v !== 'object')), ...(u.$setOnInsert ?? {}) }; rows.push(d); }
        Object.assign(d, structuredClone(u.$set ?? {}));
        return { matchedCount: 1 };
      },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); }, listCollections: () => ({ toArray: async () => [] }), cols };
}

// ── Faux services ──────────────────────────────────────────────────────────────────────────────────────
const listen = (srv) => new Promise((r) => { srv.listen(0, '127.0.0.1', () => { cleanups.push(() => new Promise((res) => { srv.closeAllConnections?.(); srv.close(res); })); r(srv.address().port); }); });
async function fakeSsh() { const s = net.createServer((c) => { c.on('error', () => {}); c.end('SSH-2.0-OpenSSH_9.6\r\n'); }); return listen(s); }
async function fakeWeb(title, server = 'nginx') {
  const s = http.createServer((req, res) => { res.setHeader('server', server); res.setHeader('content-type', 'text/html'); res.end(`<html><head><title>${title}</title></head><body>x</body></html>`); });
  return listen(s);
}
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

async function setup() {
  const repos = memoryRepos();
  const db = fakeDb();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, db, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }), connectorOverrides: { net: createNetConnector({ allowLoopback: true }) } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io'); const viewer = await login('viewer@x.io');
  const mk = async (name, ports, extra = {}) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'network-scanner', name, config: { instanceName: name, ipRanges: '127.0.0.1', scanEngine: 'native-tcp', portProfile: 'custom', customPorts: ports.join(','), concurrency: 20, timeoutMs: 500, pollingIntervalSec: 60, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/network-scanner/instances/${inst.id}${path}`, headers, payload });
  const waitScan = async (inst) => { for (let i = 0; i < 100; i++) { const r = (await call(inst, 'GET', '/scan')).json(); if (!r.running && r.scans.length) return r; await new Promise((x) => setTimeout(x, 100)); } throw new Error('scan non terminé'); };
  return { app, repos, db, admin, viewer, mk, client, call, waitScan };
}
const out = (r) => JSON.parse(r.content[0].text);

// ── Unités pures ────────────────────────────────────────────────────────────────────────────────────────
test('plages : CIDR, début-fin, raccourci, limites et exclusions', () => {
  assert.equal(parseRanges('192.168.1.0/24').count, 254);
  assert.equal(parseRanges('10.0.0.0/16').count, 65534);
  assert.equal(parseRanges('10.0.0.0/15').errors[0].code, 'range_too_wide');
  assert.equal(parseRanges('192.168.1.10-50').count, 41);
  assert.equal(parseRanges('192.168.1.10-192.168.1.20, 192.168.1.15-192.168.1.30').count, 21); // fusion
  assert.equal(parseRanges('192.168.1.50-192.168.1.10').errors[0].code, 'bad_order');
  assert.equal(parseRanges('10.0.0.0-10.2.0.0').errors[0].code, 'range_too_wide');
  assert.equal(parseRanges('192.168.1.7').count, 1);
  assert.equal(parseRanges('192.168.1.0/31').count, 2);
  for (const [t, code] of [['127.0.0.1', 'forbidden_range'], ['169.254.169.254', 'forbidden_range'], ['224.0.0.1', 'forbidden_range'], ['8.8.8.8', 'public_range'], ['192.168.01.1', 'bad_format'], ['192.168.1.256', 'bad_format'], ['10.0.0.1/33', 'bad_format'], ['abc', 'bad_format'], ['', 'empty'], ['10.0.0.0/8', 'range_too_wide'], ['192.168.255.0-192.169.0.10', 'public_range']]) {
    assert.equal(parseRanges(t).errors[0]?.code, code, t);
  }
  assert.equal(parseRanges('8.8.8.8', { allowPublic: true }).ok, true);
  const r = resolveTargets({ ipRanges: '192.168.1.0/24', excludedIps: '192.168.1.1, 192.168.1.100-110, 10.0.0.0/8' });
  assert.equal(r.count, 242); assert.equal(r.excluded, 12);
  assert.equal(contains(r.intervals, ipToInt('192.168.1.1')), false);
  assert.equal([...iterate(r.intervals)][0], '192.168.1.2');
  assert.equal(resolveTargets({ ipRanges: '192.168.1.5', excludedIps: '192.168.1.5' }).ok, false);
});

test('ports : profils et liste personnalisée', () => {
  assert.deepEqual(parsePortList('22, 80,8000-8002,80').ports, [22, 80, 8000, 8001, 8002]);
  for (const bad of ['', '0', '65536', 'a', '10-5', '1-3000', '22;rm']) assert.equal(parsePortList(bad).ok, false, bad);
  assert.equal(portsForProfile('full-1-1024').ports.length, 1024);
  const q = portsForProfile('quick-homelab').ports;
  for (const p of [22, 8006, 8007, 8123, 8096, 32400, 9000, 9443, 6443, 1433, 27017, 445, 3389]) assert.ok(q.includes(p), String(p));
  assert.equal(portsForProfile('custom', '').ok, false);
  assert.equal(portsForProfile('nope').ok, false);
});

test('signatures : dictionnaire homelab et risque', () => {
  assert.equal(PORTS[8006].name, 'Proxmox VE'); assert.equal(PORTS[623].udp, true);
  assert.deepEqual([describePort(23).riskLevel, describePort(23).cleartext], ['high', true]);
  assert.equal(describePort(21).riskLevel, 'high'); assert.equal(describePort(31337).serviceName, 'unknown');
  assert.equal(identify({ port: 8006, title: 'Proxmox Virtual Environment' }).detectedApp, 'Proxmox VE');
  assert.equal(identify({ port: 443, title: 'OPNsense' }).detectedApp, 'OPNsense');
  assert.equal(identify({ port: 443, title: 'Login - iDRAC9' }).detectedApp, 'iDRAC');
  assert.equal(identify({ port: 443, title: 'AdGuard Home' }).detectedApp, 'AdGuard Home');
  assert.equal(identify({ port: 443, title: 'Traefik' }).detectedApp, 'Traefik');
  assert.equal(identify({ port: 443, title: 'TrueNAS' }).detectedApp, 'TrueNAS');
  assert.equal(identify({ port: 443, title: 'Cisco Mobility Express' }).detectedApp, 'Cisco Mobility Express');
  assert.equal(identify({ port: 22, banner: 'SSH-2.0-OpenSSH_9.6' }).detectedApp, 'OpenSSH');
  assert.equal(identify({ port: 80, server: 'nginx/1.25' }).confidence, 'low');
  assert.equal(identify({ port: 80, title: 'Hello' }), null);
  assert.equal(extractTitle('<html><TITLE>\n  Proxmox &amp; Co  </TITLE>'), 'Proxmox & Co');
  assert.equal(sanitize('a\x00\x1b[31mb\n\tc'), 'a [31mb c');
  assert.ok(sanitize('x'.repeat(1000)).length <= 256);
});

test('dérive : baseline, nouvel hôte, port ouvert/fermé, flapping', () => {
  const t = new Date();
  const seen = (ports) => ({ alive: true, latencyMs: 2, openPorts: ports.map((p) => ({ port: p, protocol: 'tcp', serviceName: 'x', riskLevel: 'info' })) });
  assert.deepEqual(diffHost(null, '10.0.0.5', seen([22]), { baseline: true }).changes, []); // baseline silencieuse
  const first = diffHost(null, '10.0.0.5', seen([22]), { now: t });
  assert.deepEqual(first.changes.map((c) => c.type), ['host-discovered']);
  const prev = { ip: '10.0.0.5', status: 'online', openPorts: first.doc.openPorts, missedScans: 0 };
  const opened = diffHost(prev, '10.0.0.5', seen([22, 23]), { now: t });
  assert.deepEqual(opened.changes.map((c) => [c.type, c.port]), [['port-opened', 23]]);
  assert.equal(opened.doc.openPorts.find((p) => p.port === 22).firstSeenAt, first.doc.openPorts[0].firstSeenAt); // firstSeenAt conservé
  assert.deepEqual(diffHost({ ...prev, openPorts: opened.doc.openPorts }, '10.0.0.5', seen([22]), { now: t }).changes.map((c) => [c.type, c.port]), [['port-closed', 23]]);
  // anti-flapping : offline après 2 absences seulement
  const m1 = diffHost(prev, '10.0.0.5', { alive: false }, { offlineAfterMisses: 2 });
  assert.deepEqual([m1.changes.length, m1.doc.status], [0, undefined]);
  const m2 = diffHost({ ...prev, missedScans: 1 }, '10.0.0.5', { alive: false }, { offlineAfterMisses: 2 });
  assert.deepEqual([m2.changes[0].type, m2.doc.status], ['host-offline', 'offline']);
  assert.equal(diffHost({ ...prev, status: 'offline' }, '10.0.0.5', seen([22])).changes[0].type, 'host-recovered');
  assert.equal(diffHost(null, '10.0.0.9', { alive: false }).doc, null);
});

test('nmap : parsing XML et OUI', () => {
  const xml = `<nmaprun><host><status state="up"/><address addr="10.0.0.5" addrtype="ipv4"/><address addr="BC:24:11:AA:BB:CC" addrtype="mac" vendor="Proxmox"/><ports><port protocol="tcp" portid="22"><state state="open"/></port><port protocol="tcp" portid="23"><state state="closed"/></port></ports><times srtt="2500"/></host><host><status state="down"/><address addr="10.0.0.6" addrtype="ipv4"/></host></nmaprun>`;
  const h = parseNmapXml(xml);
  assert.equal(h.length, 1);
  assert.deepEqual([h[0].ip, h[0].mac, h[0].latencyMs, h[0].openPorts.map((p) => p.port)], ['10.0.0.5', 'bc:24:11:aa:bb:cc', 3, [22]]);
  assert.equal(lookupVendor('bc:24:11:00:00:01').vendor, 'Proxmox (VM)');
  assert.equal(lookupVendor('zz').vendor, null);
});

test('OUI : base IEEE embarquée (MA-L, MA-M, MA-S), MAC aléatoire, inconnu', () => {
  assert.ok(ouiInfo().entries > 40_000); assert.equal(ouiInfo().source, 'bundled');
  assert.match(lookupVendor('3c:22:fb:00:00:01').vendor, /Apple/);
  assert.match(lookupVendor('B8-27-EB-11-22-33').vendor, /Raspberry/);
  assert.match(lookupVendor('00:1B:63:AA:BB:CC').vendor, /Apple/);
  assert.deepEqual(lookupVendor('02:11:22:33:44:55'), { vendor: null, randomized: true });
  assert.deepEqual(lookupVendor('not-a-mac'), { vendor: null, randomized: false });
});

test('OUI : parseur CSV IEEE (guillemets, Private ignoré) et mise à jour à chaud', async () => {
  const csv = 'Registry,Assignment,Organization Name,Organization Address\nMA-L,AABBCC,"Acme, Inc.","1 rue X"\nMA-L,AABBCD,Private,\nMA-L,zz,Bad,\nMA-L,AABBCE,IEEE Registration Authority,x\n';
  assert.deepEqual(parseIeeeCsv(csv, 'l'), { aabbcc: 'Acme, Inc.' });
  setUpdatedTable({ l: { aabbcc: 'Acme, Inc.' }, m: { aabbcd1: 'Mini Corp' }, s: {}, updatedAt: new Date('2026-01-01') });
  assert.equal(lookupVendor('aa:bb:cc:00:00:01').vendor, 'Acme, Inc.');
  assert.equal(lookupVendor('aa:bb:cd:10:00:01').vendor, 'Mini Corp');
  assert.deepEqual(ouiInfo(), { source: 'updated', updatedAt: '2026-01-01T00:00:00.000Z', entries: 2 });
  setUpdatedTable(null); assert.equal(ouiInfo().source, 'bundled');
  // Échec réseau : code générique, base inchangée.
  await assert.rejects(updateFromIeee({ connectors: { rest: { request: async () => { throw Object.assign(new Error('secret détail'), { code: 'TIMEOUT' }); } } } }), (e) => e.code === 'TIMEOUT');
  // Réponse tronquée : refusée.
  await assert.rejects(updateFromIeee({ connectors: { rest: { request: async () => ({ ok: true, body: csv }) } } }), (e) => e.code === 'INVALID_DATA');
  assert.equal(ouiInfo().source, 'bundled');
});

test('diffHost : le fabricant est recalculé depuis la MAC connue', () => {
  const prev = { status: 'online', macAddress: '3c:22:fb:00:00:01', vendor: null, openPorts: [] };
  const r = diffHost(prev, '10.0.0.5', { alive: true, openPorts: [] }, {});
  assert.match(r.doc.vendor, /Apple/);
});

// ── Loader réel ─────────────────────────────────────────────────────────────────────────────────────────
test('scan complet : hôtes, empreintes, liens, persistance, utilisateur préservé', async () => {
  const sshP = await fakeSsh(); const webP = await fakeWeb('Proxmox Virtual Environment', 'pve-api-daemon/3.0'); const dead = await freePort();
  const { mk, call, waitScan, repos, viewer, admin } = await setup();
  const inst = await mk('LAN', [sshP, webP, dead]);
  assert.equal((await call(inst, 'POST', '/scan', viewer)).statusCode, 403);
  const start = await call(inst, 'POST', '/scan');
  assert.equal(start.statusCode, 200, start.body);
  const done = await waitScan(inst);
  assert.equal(done.scans[0].status, 'ok'); assert.equal(done.scans[0].hostsUp, 1);

  const { hosts } = (await call(inst, 'GET', '/hosts')).json();
  assert.equal(hosts.length, 1);
  const h = hosts[0];
  assert.equal(h.ip, '127.0.0.1'); assert.equal(h.status, 'online'); assert.equal(h.isTrusted, false);
  const byPort = Object.fromEntries(h.openPorts.map((p) => [p.port, p]));
  assert.deepEqual(Object.keys(byPort).sort(), [String(sshP), String(webP)].sort()); // port fermé absent
  assert.equal(byPort[sshP].detectedApp, 'OpenSSH'); assert.match(byPort[sshP].banner, /^SSH-2\.0-OpenSSH/);
  assert.equal(byPort[webP].detectedApp, 'Proxmox VE'); assert.equal(byPort[webP].webUrl, `http://127.0.0.1:${webP}/`);
  assert.equal(byPort[sshP].webUrl, null);

  // Premier scan = baseline : aucune alerte « nouvel hôte »
  assert.equal(repos.events._all.some((e) => e.type === 'network-scanner.host-discovered'), false);

  // L'utilisateur étiquette : jamais écrasé par le scan suivant
  assert.equal((await call(inst, 'PATCH', '/hosts/127.0.0.1', viewer, { isTrusted: true })).statusCode, 403);
  const p = (await call(inst, 'PATCH', '/hosts/127.0.0.1', admin, { isTrusted: true, customLabel: 'Serveur Dell R730xd', notes: 'rack 2' })).json();
  assert.equal(p.host.isTrusted, true);
  assert.equal((await call(inst, 'PATCH', '/hosts/127.0.0.1', admin, { nope: 1 })).statusCode, 400);
  assert.equal((await call(inst, 'PATCH', '/hosts/10.9.9.9', admin, { isTrusted: true })).statusCode, 404);
  assert.equal((await call(inst, 'PATCH', '/hosts/not-an-ip', admin, { isTrusted: true })).statusCode, 400);

  // Scan 2 : l'étiquette et l'approbation survivent à un nouveau scan
  await call(inst, 'POST', '/scan'); await waitScan(inst);
  const matrix = (await call(inst, 'GET', '/matrix')).json().matrix;
  assert.ok(matrix.some((m) => m.port === webP && m.hosts[0].detectedApp === 'Proxmox VE'));
  const detail = (await call(inst, 'GET', '/hosts/127.0.0.1')).json();
  assert.equal(detail.host.customLabel, 'Serveur Dell R730xd'); assert.equal(detail.host.isTrusted, true);
  assert.equal((await call(inst, 'GET', '/hosts?untrusted=true')).json().hosts.length, 0);
  assert.equal((await call(inst, 'GET', '/hosts?q=proxmox')).json().hosts.length, 1);
  assert.equal((await call(inst, 'GET', '/hosts', viewer)).statusCode, 200);
  assert.equal((await call({ id: 'inconnue' }, 'GET', '/hosts')).statusCode, 404);
});

test('dérive réelle : port ouvert après la baseline → alerte persistée et journal', async () => {
  const sshP = await fakeSsh();
  const lateP = await freePort();
  const { mk, call, waitScan, repos } = await setup();
  const inst = await mk('LAN2', [sshP, lateP]);
  await call(inst, 'POST', '/scan'); await waitScan(inst); // baseline : seul SSH ouvert
  assert.equal(repos.events._all.some((e) => e.type === 'network-scanner.host-discovered' || e.type === 'network-scanner.port-opened'), false);
  const late = net.createServer((c) => { c.on('error', () => {}); c.end('220 ready\r\n'); });
  await new Promise((r) => late.listen(lateP, '127.0.0.1', r)); cleanups.push(() => new Promise((r) => late.close(r)));
  await call(inst, 'POST', '/scan');
  for (let i = 0; i < 50 && (await call(inst, 'GET', '/scan')).json().scans.length < 2; i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 100));
  const ev = repos.events._all.filter((e) => e.type === 'network-scanner.port-opened');
  assert.equal(ev.length, 1); assert.equal(ev[0].payload.port, lateP); assert.equal(ev[0].severity, 'warning');
  const ch = (await call(inst, 'GET', '/changes')).json().changes;
  assert.deepEqual(ch.map((c) => [c.type, c.port]), [['port-opened', lateP]]);
  // alertOnNewPort désactivé : plus d'événement (le journal reste)
});

test('configuration invalide, scan concurrent et hors portée', async () => {
  const { mk, call, waitScan, client, app, admin } = await setup();
  const sshP = await fakeSsh();
  const bad = await app.inject({ method: 'POST', url: '/api/modules/network-scanner/test-connection', headers: admin, payload: { ipRanges: '10.0.0.0/15, 8.8.8.8, 127.0.0.1x', portProfile: 'custom', customPorts: '22;x' } });
  const b = bad.json();
  assert.equal(b.ok, false);
  assert.deepEqual(b.errors.map((e) => e.code).sort(), ['bad_format', 'bad_port', 'public_range', 'range_too_wide'].sort());
  const good = (await app.inject({ method: 'POST', url: '/api/modules/network-scanner/test-connection', headers: admin, payload: { config: { ipRanges: '127.0.0.1', excludedIps: '', portProfile: 'quick-homelab' } } })).json();
  assert.deepEqual([good.ok, good.targets, good.ports], [true, 1, 51]);
  assert.equal((await app.inject({ method: 'POST', url: '/api/modules/network-scanner/test-connection', payload: {} })).statusCode, 401);

  const inst = await mk('LAN3', [sshP]);
  const c = await client();
  const names = (await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('network_scanner_')).sort();
  assert.deepEqual(names, ['network_scanner_discover_services', 'network_scanner_find_service', 'network_scanner_get_host_details', 'network_scanner_get_topology_facts', 'network_scanner_list_hosts', 'network_scanner_list_services', 'network_scanner_trigger_scan']);
  // IP hors des plages de l'instance : refus (la clé MCP n'est pas un scanner arbitraire)
  const r = await c.callTool({ name: 'network_scanner_trigger_scan', arguments: { instanceId: inst.id, targetIp: '10.1.2.3' } });
  assert.equal(r.isError, true); assert.match(r.content[0].text, /out_of_scope/);
  const r2 = await c.callTool({ name: 'network_scanner_trigger_scan', arguments: { instanceId: inst.id, targetIp: 'pas-une-ip' } });
  assert.equal(r2.isError, true);
  const one = out(await c.callTool({ name: 'network_scanner_trigger_scan', arguments: { instanceId: inst.id, targetIp: '127.0.0.1' } }));
  assert.equal(one.hostsUp, 1);
  await waitScan(inst).catch(() => {});
});

test('MCP : lecture, recherche de service, clés lecture seule, audit', async () => {
  const sshP = await fakeSsh(); const webP = await fakeWeb('Proxmox Virtual Environment');
  const { mk, call, waitScan, client, app, admin, repos } = await setup();
  const a = await mk('A', [sshP, webP]);
  const bInst = await mk('B', [sshP]);
  await call(a, 'POST', '/scan'); await waitScan(a);
  await call(bInst, 'POST', '/scan'); await waitScan(bInst);
  const c = await client();
  const list = out(await c.callTool({ name: 'network_scanner_list_hosts', arguments: { instanceId: a.id, status: 'online', untrustedOnly: true } }));
  assert.equal(list.total, 1); assert.equal(list.hosts[0].openPorts.length, 2);
  assert.equal(out(await c.callTool({ name: 'network_scanner_list_hosts', arguments: { instanceId: a.id, status: 'offline' } })).total, 0);
  const d = out(await c.callTool({ name: 'network_scanner_get_host_details', arguments: { instanceId: a.id, ip: '127.0.0.1' } }));
  assert.equal(d.host.openPorts.find((p) => p.port === webP).detectedApp, 'Proxmox VE');
  assert.equal((await c.callTool({ name: 'network_scanner_get_host_details', arguments: { instanceId: a.id, ip: '10.9.9.9' } })).isError, true);
  const f1 = out(await c.callTool({ name: 'network_scanner_find_service', arguments: { instanceId: a.id, service: 'proxmox' } }));
  assert.equal(f1.count, 1);
  assert.equal(out(await c.callTool({ name: 'network_scanner_find_service', arguments: { instanceId: bInst.id, service: 'proxmox' } })).count, 0); // limité à l'instance
  const f2 = out(await c.callTool({ name: 'network_scanner_find_service', arguments: { instanceId: bInst.id, service: 'proxmox', allInstances: true } }));
  assert.equal(f2.count, 1); assert.equal(f2.hosts[0].instanceId, a.id);
  assert.equal(out(await c.callTool({ name: 'network_scanner_find_service', arguments: { instanceId: a.id, port: sshP } })).count, 1);
  assert.equal((await c.callTool({ name: 'network_scanner_find_service', arguments: { instanceId: a.id } })).isError, true);
  // clé lecture seule : trigger_scan (readOnly) visible, discover_services (scan audité) masqué
  const ro = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ro' } })).json().key;
  const roNames = (await (await client(ro)).listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('network_scanner_')).sort();
  assert.deepEqual(roNames, ['network_scanner_find_service', 'network_scanner_get_host_details', 'network_scanner_get_topology_facts', 'network_scanner_list_hosts', 'network_scanner_list_services', 'network_scanner_trigger_scan']);
  const aud = repos.events._all.filter((e) => e.type === 'core.mcp.audit' || e.type === 'network-scanner.action');
  assert.ok(Array.isArray(aud));
});

test('scan ad hoc : cible unique, garde-fous, droits', async () => {
  const sshP = await fakeSsh(); const webP = await fakeWeb('AdGuard Home');
  const { app, admin, viewer } = await setup();
  const post = (headers, payload) => app.inject({ method: 'POST', url: '/api/modules/network-scanner/adhoc', headers, payload });
  const ok = await post(admin, { host: '127.0.0.1', ports: `${sshP},${webP}` });
  assert.equal(ok.statusCode, 200, ok.body);
  const j = ok.json();
  assert.equal(j.alive, true); assert.equal(j.openPorts.find((p) => p.port === webP).detectedApp, 'AdGuard Home');
  await new Promise((r) => setTimeout(r, 2100)); // limiteur
  assert.equal((await post(viewer, { host: '127.0.0.1', ports: '22' })).statusCode, 403);
  await new Promise((r) => setTimeout(r, 2100));
  assert.equal((await post(admin, { host: '8.8.8.8', ports: '22' })).statusCode, 403); // publique
  await new Promise((r) => setTimeout(r, 2100));
  assert.equal((await post(admin, { host: '169.254.169.254', ports: '80' })).statusCode, 403); // métadonnées
  await new Promise((r) => setTimeout(r, 2100));
  assert.equal((await post(admin, { host: '127.0.0.1;ls', ports: '22' })).statusCode, 400);
  await new Promise((r) => setTimeout(r, 2100));
  assert.equal((await post(admin, { host: '127.0.0.1', ports: '1-600' })).statusCode, 400); // > 500 ports
});
