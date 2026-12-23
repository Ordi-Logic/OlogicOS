// network-topology : loader réel + faux modules « facts » + base factice ; routes, layout CAS, MCP, transitions.
import { test, afterEach, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import { sanitizeFacts } from '../backend/facts.js';
import { validateLayout } from '../backend/validate.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const REAL = fileURLToPath(new URL('..', import.meta.url));
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

function fakeDb() {
  const cols = new Map();
  const match = (d, f) => Object.entries(f).every(([k, v]) => (v && typeof v === 'object' && !(v instanceof Date) ? ('$lt' in v ? d[k] < v.$lt : true) : d[k] === v));
  const make = () => {
    const rows = [];
    return {
      createIndex: async () => 'ok',
      findOne: async (f = {}) => structuredClone(rows.find((d) => match(d, f)) ?? null),
      find: (f = {}) => ({ toArray: async () => structuredClone(rows.filter((d) => match(d, f))) }),
      insertOne: async (d) => { rows.push(structuredClone(d)); return { insertedId: d._id }; },
      deleteMany: async (f = {}) => { for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], f)) rows.splice(i, 1); return {}; },
      updateOne: async (f, u, o = {}) => {
        let d = rows.find((x) => match(x, f));
        if (!d) { if (!o.upsert) return { matchedCount: 0 }; d = Object.fromEntries(Object.entries(f).filter(([, v]) => typeof v !== 'object')); rows.push(d); }
        Object.assign(d, structuredClone(u.$set ?? {}));
        return { matchedCount: 1 };
      },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); }, listCollections: () => ({ toArray: async () => [] }), cols };
}

const FACTS = {
  factsVersion: 1, priority: 70,
  devices: [{ key: 'fw', role: 'gateway', name: 'fw', macs: ['aa:00:00:00:00:01'], ips: ['10.0.0.1'], status: 'up' }, { key: 'sw', role: 'switch', name: 'core', macs: ['aa:00:00:00:00:02'], ips: ['10.0.0.2'], status: 'up' }, { key: 'nas', role: 'storage', name: 'nas', macs: ['aa:00:00:00:00:09'], ips: ['10.0.0.9'], status: 'up' }],
  ports: [{ deviceKey: 'sw', name: 'Gi1/0/1', speedMbps: 1000, status: 'up', mode: 'trunk', allowedVlans: [10], learnedMacs: ['aa:00:00:00:00:01'] }, { deviceKey: 'sw', name: 'Gi1/0/5', speedMbps: 1000, status: 'up', mode: 'access', nativeVlan: 10, learnedMacs: ['aa:00:00:00:00:09'] }],
  neighbors: [],
};
const SRC = { manifest: { id: 'fakesrc', version: '1.0.0', apiVersion: 1, category: 'test', name: 'fakesrc', instanceConfig: { schema: [] }, mcp: { tools: [{ name: 'fakesrc_get_topology_facts', description: 'facts', handler: 'facts', readOnly: true, inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] } },
  code: `export async function register() { return { mcp: { facts: async () => (globalThis.__FAKE_FACTS ?? ${JSON.stringify(FACTS)}) } }; }` };

let modDir;
before(async () => {
  modDir = await mkdtemp(path.join(tmpdir(), 'ologicos-topo-'));
  await cp(REAL, path.join(modDir, 'network-topology'), { recursive: true });
  await mkdir(path.join(modDir, 'fakesrc', 'backend'), { recursive: true });
  await writeFile(path.join(modDir, 'fakesrc', 'module.json'), JSON.stringify(SRC.manifest));
  await writeFile(path.join(modDir, 'fakesrc', 'backend', 'index.js'), SRC.code);
});
after(() => rm(modDir, { recursive: true, force: true }));

test('unités : sanitizeFacts et validateLayout', () => {
  assert.equal(sanitizeFacts({ factsVersion: 2 }, 'm', 'i'), null);
  assert.equal(sanitizeFacts({ factsVersion: 1, devices: [{ key: 'a', role: 'switch' }, { role: 'x' }] }, 'm', 'i').devices.length, 1);
  assert.ok(validateLayout({ positions: { 'bad key!': { x: 1, y: 1 } } }).errors.length);
  assert.ok(validateLayout({ manualNodes: [{ key: 'x', label: 'l', role: 'switch' }] }).errors.length); // doit commencer par man:
  const ok = validateLayout({ positions: { 'mac:aa:bb': { x: 1.4, y: 2 } }, manualNodes: [{ key: 'man:modem', label: 'Modem', role: 'gateway' }] });
  assert.deepEqual(ok.errors, []); assert.equal(ok.layout.positions['mac:aa:bb'].x, 1);
});

async function setup() {
  const repos = memoryRepos(); const db = fakeDb();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false', MODULES_DIR: modDir });
  const app = await buildServer({ withDb: false, repos, db, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io'); const viewer = await login('viewer@x.io');
  await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'fakesrc', name: 'src1', config: {} } });
  const B = '/api/modules/network-topology';
  const api = async (method, p, payload, headers = admin) => { const r = await app.inject({ method, url: `${B}${p}`, headers, payload }); return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null }; };
  return { app, admin, viewer, api, url };
}

test('module chargé : graphe corrélé, recherche, chemin, voisins', async () => {
  const { app, api } = await setup();
  assert.equal(app.modules.registry.get('network-topology').status, 'loaded');
  assert.equal((await api('POST', '/rebuild')).status, 200);
  const g = (await api('GET', '/graph')).body;
  assert.equal(g.nodes.length, 3); assert.ok(g.edges.length >= 2);
  const s = (await api('GET', '/search?q=nas')).body; assert.equal(s.found, true); assert.equal(s.path.at(-1) && s.path.length >= 2, true);
  assert.equal((await api('GET', '/path?from=nas')).body.hops.at(-1).role, 'gateway');
  assert.equal((await api('GET', '/path?from=zzz')).status, 404);
  const f = (await api('GET', '/graph?vlan=99')).body; assert.ok(f.edges.every((e) => e.dim));
  assert.ok(!(await api('GET', '/graph?hide=storage')).body.nodes.some((n) => n.role === 'storage'));
});

test('layout : rôle, validation, compare-and-set', async () => {
  const { api, viewer } = await setup();
  const L = { positions: { 'mac:aa:00:00:00:00:09': { x: 10, y: 20 } }, rev: 0 };
  assert.equal((await api('PUT', '/layout', L, viewer)).status, 403);
  assert.equal((await api('PUT', '/layout', { positions: { 'bad key': { x: 1, y: 1 } } })).status, 400);
  const a = await api('PUT', '/layout', L); assert.equal(a.status, 200); assert.equal(a.body.rev, 1);
  assert.equal((await api('PUT', '/layout', L)).status, 409); // rev périmée
  assert.equal((await api('PUT', '/layout', { ...L, rev: 1 })).body.rev, 2);
  assert.equal((await api('GET', '/layout')).body.rev, 2);
});

test('MCP : 4 outils en lecture seule, erreurs en codes', async () => {
  const { url, api } = await setup();
  await api('POST', '/rebuild');
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('network_topology_'));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['network_topology_get_dependencies', 'network_topology_get_node_neighbors', 'network_topology_get_summary', 'network_topology_trace_path']);
  const list = JSON.parse((await c.callTool({ name: 'ologicos_list_instances', arguments: { moduleId: 'network-topology' } })).content[0].text);
  const instanceId = list[0].instanceId;
  const call = (name, args) => c.callTool({ name, arguments: { instanceId, ...args } });
  const sum = JSON.parse((await call('network_topology_get_summary', {})).content[0].text); assert.equal(sum.nodes, 3);
  const tr = JSON.parse((await call('network_topology_trace_path', { from: 'nas' })).content[0].text); assert.equal(tr.hops.at(-1).role, 'gateway');
  assert.equal((await call('network_topology_trace_path', { from: 'nope' })).isError, true);
  assert.ok(JSON.parse((await call('network_topology_get_node_neighbors', { node: 'core' })).content[0].text).neighbors.length >= 2);
  const deps = JSON.parse((await call('network_topology_get_dependencies', { hints: ['nas'] })).content[0].text);
  assert.equal(deps.node.name.toLowerCase(), 'nas'); assert.equal(deps.upstream.at(-1).role, 'gateway');
  assert.equal((await call('network_topology_get_dependencies', { hints: ['inconnu'] })).isError, true);
});

test('voisin LLDP/CDP non supervisé : nœud découvert, import en 1 clic (rôles, doublon, layout)', async () => {
  const withAp = { ...FACTS, neighbors: [{ deviceKey: 'sw', proto: 'cdp', protocols: ['CDP', 'LLDP'], localPort: 'Gi1/0/5', remoteName: 'AP3802i-Bureau', remotePortId: 'GigabitEthernet0', remoteIp: '10.0.0.60', platform: 'Cisco AIR-AP3802I-A-K9', deviceType: 'ap' }] };
  globalThis.__FAKE_FACTS = withAp; // lu par le faux module (le cache d'import ESM interdit de réécrire son fichier)
  cleanups.push(() => { delete globalThis.__FAKE_FACTS; });
  const { api, viewer } = await setup();
  await api('POST', '/rebuild');
  const g = (await api('GET', '/graph')).body;
  const ap = g.nodes.find((n) => n.name === 'AP3802i-Bureau');
  assert.deepEqual([ap.role, ap.meta.discovered, ap.meta.importable], ['wifi-ap', true, true]);
  assert.equal((await api('POST', `/nodes/${encodeURIComponent(ap.key)}/import`, undefined, viewer)).status, 403);
  assert.equal((await api('POST', '/nodes/zzz/import')).status, 404);
  const r = await api('POST', `/nodes/${encodeURIComponent(ap.key)}/import`); assert.equal(r.status, 200); assert.equal(r.body.key, `man:${ap.key}`);
  assert.equal((await api('GET', '/layout')).body.manualNodes[0].role, 'wifi-ap');
  const after = (await api('GET', '/graph')).body;
  assert.equal(after.nodes.filter((n) => n.ips.includes('10.0.0.60')).length, 1);
  assert.equal(after.nodes.find((n) => n.key === r.body.key).meta.importable, false);
  assert.equal((await api('POST', `/nodes/${encodeURIComponent(ap.key)}/import`)).status, 404); // la clé découverte n'existe plus : remplacée par le nœud manuel
});
