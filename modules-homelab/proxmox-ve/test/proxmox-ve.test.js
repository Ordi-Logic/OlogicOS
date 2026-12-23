// Module proxmox-ve : chargé par le loader réel, face à un faux Proxmox VE HTTPS (certificat auto-signé généré à la volée).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import ssh2 from 'ssh2';
import { ed25519KeyPair } from '../../../core/backend/src/test-ssh-keys.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import * as C from '../backend/collectors.js';
import * as V from '../backend/validate.js';
import { buildSnapshot } from '../backend/collect.js';
import { baseUrlOf } from '../backend/client.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const TOKEN_ID = 'root@pam!ologicos'; const SECRET = 'PVESECRET-very-secret-value';
const UPID = 'UPID:pve1:0001:0002:65000000:qmstart:100:root@pam!ologicos:';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

let creds;
function cert() {
  if (creds) return creds;
  const dir = mkdtempSync(join(tmpdir(), 'pve-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  creds = { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) };
  return creds;
}

const freshWorld = () => ({
  nodeStatus: 'online',
  guests: [
    { id: 'qemu/100', type: 'qemu', vmid: 100, name: 'web', node: 'pve1', status: 'running', cpu: 0.25, maxcpu: 2, mem: 512, maxmem: 1024, tags: 'prod;web', uptime: 100 },
    { id: 'lxc/101', type: 'lxc', vmid: 101, name: 'dns', node: 'pve1', status: 'stopped', maxcpu: 1, maxmem: 512, mem: 0 },
    { id: 'qemu/9000', type: 'qemu', vmid: 9000, name: 'tpl', node: 'pve1', status: 'stopped', template: 1 },
  ],
  storageUsed: 400, tasks: [{ upid: UPID, node: 'pve1', type: 'qmstart', id: '100', user: 'root@pam', starttime: 1700000000, endtime: 1700000005, status: 'OK' }],
});

/** Faux PVE : enregistre les requêtes ; `world` est mutable pour simuler les transitions. */
async function fakePve({ validToken = TOKEN_ID, world = freshWorld() } = {}) {
  const calls = [];
  const s = https.createServer(cert(), (req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'https://x');
      const path = decodeURIComponent(url.pathname.replace(/^\/api2\/json\//, ''));
      calls.push({ method: req.method, path, body: body ? JSON.parse(body) : null, query: url.search });
      const send = (code, data) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data })); };
      if (req.headers.authorization !== `PVEAPIToken=${validToken}=${SECRET}`) return send(401, null);
      const R = {
        'version': { version: '8.2.4', release: '8.2' },
        'cluster/resources': [
          { type: 'node', node: 'pve1', status: world.nodeStatus, cpu: 0.1, maxcpu: 4, mem: 2000, maxmem: 8000, uptime: 5000, id: 'node/pve1' },
          ...world.guests.map((g) => ({ ...g })),
          { type: 'storage', storage: 'local-zfs', node: 'pve1', plugintype: 'zfspool', content: 'images,rootdir', status: 'available', disk: world.storageUsed, maxdisk: 1000, id: 'storage/pve1/local-zfs' },
        ],
        'cluster/status': [{ type: 'node', name: 'pve1', online: 1 }],
        'nodes/pve1/apt/update': world.apt ?? [],
        'nodes/pve1/apt/changelog': 'pve-manager (8.2.7) bookworm; urgency=medium',
        'cluster/tasks': world.tasks,
        'nodes/pve1/status': { loadavg: ['0.5', '0.4', '0.3'], pveversion: 'pve-manager/8.2.4/abc', swap: { used: 0, total: 100 }, rootfs: { used: 10, total: 100 }, kversion: 'Linux 6.8 #1' },
        'nodes/pve1/services': [{ service: 'pveproxy', state: 'running' }, { service: 'pvedaemon', state: 'running' }, { service: 'cron', state: 'stopped' }],
        'nodes/pve1/qemu/100/snapshot': [{ name: 'current' }, { name: 'before', description: 'x', snaptime: 1700000000 }],
        'nodes/pve1/qemu/100/config': { name: 'web', cores: 2, memory: 1024, onboot: 1, tags: 'prod;web', cipassword: 'LEAK', description: 'hi' },
        'nodes/pve1/storage': [{ storage: 'backups', type: 'dir', active: 1, enabled: 1, avail: 50, total: 100 }],
        [`nodes/pve1/tasks/${UPID}/status`]: { status: 'stopped', exitstatus: 'OK', type: 'qmstart' },
        [`nodes/pve1/tasks/${UPID}/log`]: [{ n: 1, t: 'TASK OK' }],
      };
      if (path.startsWith('nodes/pve1/apt/') && world.aptForbidden) return send(403, null);
      if (req.method === 'POST' && path === 'nodes/pve1/apt/update') return send(200, UPID);
      if (req.method !== 'GET' && /^nodes\/pve1\/(qemu|lxc)\/\d+\/(status\/\w+|snapshot(\/[\w-]+(\/rollback)?)?)$/.test(path)) return send(200, UPID);
      if (req.method === 'POST' && path === 'nodes/pve1/vzdump') return send(200, UPID);
      if (req.method === 'PUT' && path.endsWith('/config')) return send(200, null);
      if (req.method === 'GET' && path in R) return send(200, R[path]);
      send(404, null);
    });
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { s.closeAllConnections?.(); s.close(r); }));
  return { port: s.address().port, calls, world };
}

async function setup() {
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
  const mk = async (name, port, extra = {}) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'proxmox-ve', name, config: { instanceName: name, host: '127.0.0.1', port, apiTokenId: TOKEN_ID, apiTokenSecret: SECRET, ignoreSslErrors: true, pollingIntervalSec: 5, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/proxmox-ve/instances/${inst.id}${path}`, headers, payload });
  return { app, repos, admin, viewer, mk, client, call };
}
const out = (r) => JSON.parse(r.content[0].text);
const G = '/nodes/pve1/qemu/100';

test('validation : chemins et corps contrôlés avant tout appel', () => {
  assert.throws(() => V.guestPath('pve1/../x', 'qemu', 100), { code: 'invalid_input' });
  assert.throws(() => V.guestPath('pve1', 'qemu/../x', 100), { code: 'invalid_input' });
  assert.throws(() => V.guestPath('pve1', 'qemu', '100/../x'), { code: 'invalid_input' });
  assert.throws(() => V.guestPath('pve1', 'qemu', 5), { code: 'invalid_input' });
  assert.equal(V.guestPath('pve1', 'lxc', '101'), 'nodes/pve1/lxc/101');
  assert.throws(() => V.checkAction('lxc', 'suspend'), { code: 'invalid_input' });
  assert.throws(() => V.checkAction('qemu', 'poweroff'), { code: 'invalid_input' });
  assert.throws(() => V.checkSnapName('current'), { code: 'invalid_input' });
  assert.throws(() => V.checkSnapName('a b'), { code: 'invalid_input' });
  assert.deepEqual(V.buildConfig('qemu', { cores: 4, onboot: true, tags: ['a', 'b'] }), { cores: 4, onboot: 1, tags: 'a;b' });
  assert.throws(() => V.buildConfig('qemu', { delete: 'net0' }), { code: 'invalid_input' });
  assert.throws(() => V.buildConfig('qemu', { swap: 1 }), { code: 'invalid_input' });
  assert.throws(() => V.buildConfig('qemu', { cores: 0 }), { code: 'invalid_input' });
  assert.throws(() => V.buildConfig('qemu', { tags: ['a;rm'] }), { code: 'invalid_input' });
  assert.throws(() => V.buildVzdump({ vmid: 100, storage: 'x/../y' }), { code: 'invalid_input' });
  assert.throws(() => baseUrlOf({ host: 'a/b' }), { code: 'invalid_target' });
  assert.equal(baseUrlOf({ host: 'pve.lan' }), 'https://pve.lan:8006/api2/json/');
});

test('collecteurs : normalisation des réponses Proxmox', () => {
  const r = C.normResources([
    { type: 'node', node: 'a', status: 'online', cpu: 0.5, maxcpu: 4, mem: 1, maxmem: 4 },
    { type: 'qemu', id: 'qemu/100', vmid: 100, node: 'a', status: 'running', cpu: 0.123, tags: 'x;y', mem: 512, maxmem: 1024 },
    { type: 'storage', storage: 'nfs', node: 'a', shared: 1, disk: 50, maxdisk: 100, status: 'available', content: 'iso,backup' },
    { type: 'storage', storage: 'nfs', node: 'b', shared: 1, disk: 50, maxdisk: 100, status: 'available' },
  ]);
  assert.equal(r.nodes[0].cpuPct, 50); assert.equal(r.nodes[0].memPct, 25);
  assert.equal(r.guests[0].cpuPct, 12.3); assert.deepEqual(r.guests[0].tags, ['x', 'y']); assert.equal(r.guests[0].memPct, 50);
  assert.equal(r.storages.length, 1); assert.deepEqual(r.storages[0].nodes, ['a', 'b']); assert.deepEqual(r.storages[0].content, ['iso', 'backup']);
  const t = C.normTasks([{ upid: 'u1', node: 'a', type: 'vzdump', starttime: 1, endtime: 2, status: 'job errors' }, { upid: 'u2', node: 'a', type: 'qmstart', starttime: 5 }]);
  assert.equal(t[0].upid, 'u2'); assert.equal(t[0].running, true); assert.equal(t[1].ok, false);
  assert.equal(C.normConfig('qemu', { cipassword: 'x', cores: 2 }).cipassword, undefined);
});

test('buildSnapshot : alertes stockage (seuil, hystérésis), nœud offline, quorum', () => {
  const fast = (used, node = 'online') => ({
    res: { ok: true, v: [{ type: 'node', node: 'a', status: node, maxcpu: 2, maxmem: 10, mem: 1, cpu: 0 }, { type: 'storage', storage: 's', node: 'a', status: 'available', disk: used, maxdisk: 100 }] },
    cluster: { ok: true, v: [{ type: 'cluster', name: 'c', quorate: 0 }] }, tasks: { ok: true, v: [] },
  });
  const kinds = (s) => s.alerts.map((a) => a.kind).sort();
  assert.deepEqual(kinds(buildSnapshot({ fast: fast(80), now: 0 })), ['quorum-lost']);
  assert.deepEqual(kinds(buildSnapshot({ fast: fast(90), now: 0 })), ['quorum-lost', 'storage-high']);
  assert.deepEqual(kinds(buildSnapshot({ fast: fast(83), now: 0, activeStorage: new Set(['s@a']) })), ['quorum-lost', 'storage-high']); // hystérésis
  assert.equal(buildSnapshot({ fast: fast(97), now: 0 }).alerts.find((a) => a.kind === 'storage-high').severity, 'critical');
  assert.ok(kinds(buildSnapshot({ fast: fast(10, 'offline'), now: 0 })).includes('node-offline'));
});

test('manifeste valide, outils MCP ; une clé lecture seule ne voit que les outils readOnly', async () => {
  const { app, admin, client } = await setup();
  const m = (await app.inject({ url: '/api/modules', headers: admin })).json().find((x) => x.id === 'proxmox-ve');
  assert.equal(m?.status, 'loaded', m?.error);
  const names = (await (await client()).listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('proxmox_ve_')).sort();
  assert.deepEqual(names, ['proxmox_ve_create_snapshot', 'proxmox_ve_delete_snapshot', 'proxmox_ve_get_cluster_summary', 'proxmox_ve_get_topology_facts', 'proxmox_ve_get_update_status', 'proxmox_ve_guest_power', 'proxmox_ve_install_updates', 'proxmox_ve_list_guests', 'proxmox_ve_list_snapshots', 'proxmox_ve_list_tasks', 'proxmox_ve_list_updates', 'proxmox_ve_refresh_updates', 'proxmox_ve_rollback_snapshot']);
  const ro = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ro' } })).json().key;
  const roNames = (await (await client(ro)).listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('proxmox_ve_')).sort();
  assert.deepEqual(roNames, ['proxmox_ve_get_cluster_summary', 'proxmox_ve_get_topology_facts', 'proxmox_ve_get_update_status', 'proxmox_ve_list_guests', 'proxmox_ve_list_snapshots', 'proxmox_ve_list_tasks', 'proxmox_ve_list_updates', 'proxmox_ve_refresh_updates']);
});

test('test-connection : succès, jeton erroné, secrets masqués réutilisés ; jamais de secret en réponse', async () => {
  const { app, admin, viewer, mk } = await setup();
  const pve = await fakePve();
  const body = { host: '127.0.0.1', port: pve.port, apiTokenId: TOKEN_ID, apiTokenSecret: SECRET, ignoreSslErrors: true };
  const post = (headers, payload) => app.inject({ method: 'POST', url: '/api/modules/proxmox-ve/test-connection', headers, payload });
  assert.deepEqual((await post(admin, body)).json(), { ok: true, version: '8.2.4', nodes: 1, guests: 2 });
  assert.deepEqual((await post(admin, { ...body, apiTokenId: 'x@pam!other' })).json(), { ok: false, error: 'AUTH' });
  assert.deepEqual((await post(admin, { ...body, apiTokenId: 'bad id' })).json(), { ok: false, error: 'invalid_token' });
  assert.equal((await post(viewer, body)).statusCode, 403);
  const inst = await mk('pve', pve.port);
  assert.equal((await post(admin, { ...body, apiTokenId: '********', apiTokenSecret: '********', instanceId: inst.id })).json().ok, true);
  const got = (await app.inject({ url: `/api/instances/${inst.id}`, headers: admin })).body;
  assert.ok(!got.includes(SECRET), 'secret masqué dans GET');
  assert.deepEqual((await post(admin, { ...body, ignoreSslErrors: false })).json(), { ok: false, error: 'TLS' });
});

test('collecte : snapshot, événements sans secret, transitions (arrêt inattendu, stockage, nœud), lecture seule respectée', async () => {
  const { repos, viewer, mk, call } = await setup();
  const pve = await fakePve();
  const inst = await mk('pve', pve.port);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const { snapshot: s } = (await call(inst, 'GET', '/latest')).json();
  assert.equal(s.version, '8.2.4'); assert.equal(s.nodes[0].pveVersion, '8.2.4'); assert.deepEqual(s.nodes[0].loadavg, [0.5, 0.4, 0.3]);
  assert.deepEqual(s.nodes[0].services.map((x) => x.name), ['pveproxy', 'pvedaemon']);
  assert.deepEqual({ r: s.totals.guestsRunning, s: s.totals.guestsStopped }, { r: 1, s: 1 }); // le template est exclu
  assert.equal(s.storages[0].pct, 40);
  assert.equal(s.tasks[0].ok, true);
  assert.equal((await call(inst, 'POST', '/refresh', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/latest', viewer)).statusCode, 200);
  const types = () => repos.events._all.map((e) => e.type);
  assert.ok(!types().includes('proxmox-ve.vm-stopped-unexpectedly'), 'pas d\'alerte au 1er passage');

  pve.world.guests[0].status = 'stopped'; pve.world.storageUsed = 900;
  pve.world.tasks = [{ upid: 'UPID:pve1:2', node: 'pve1', type: 'vzdump', id: '100', starttime: 1700000100, endtime: 1700000200, status: 'job errors' }, ...pve.world.tasks];
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  assert.ok(types().includes('proxmox-ve.vm-stopped-unexpectedly'));
  assert.ok(types().includes('proxmox-ve.storage-high-usage'));
  assert.ok(types().includes('proxmox-ve.task-failed'));
  pve.world.storageUsed = 100; pve.world.nodeStatus = 'offline';
  await call(inst, 'POST', '/refresh');
  assert.ok(types().includes('proxmox-ve.storage-recovered'));
  assert.ok(types().includes('proxmox-ve.node-offline'));
  const hist = (await call(inst, 'GET', '/history')).json().samples;
  assert.equal(hist.length, 3);
  assert.ok(!JSON.stringify([s, hist, repos.events._all]).includes(SECRET));
});

test('arrêt demandé via le module : pas d\'alerte « arrêt inattendu »', async () => {
  const { repos, mk, call } = await setup();
  const pve = await fakePve();
  const inst = await mk('pve', pve.port);
  await call(inst, 'POST', '/refresh');
  assert.equal((await call(inst, 'POST', `${G}/status/shutdown`)).statusCode, 200);
  pve.world.guests[0].status = 'stopped';
  await call(inst, 'POST', '/refresh');
  assert.ok(!repos.events._all.some((e) => e.type === 'proxmox-ve.vm-stopped-unexpectedly'));
});

test('actions : alimentation, snapshots, config, sauvegarde ; validation, rôles, audit', async () => {
  const { repos, mk, call, viewer } = await setup();
  const pve = await fakePve();
  const inst = await mk('pve', pve.port);
  const r = await call(inst, 'POST', `${G}/status/reboot`);
  assert.equal(r.json().upid, UPID);
  assert.ok(pve.calls.some((c) => c.method === 'POST' && c.path === 'nodes/pve1/qemu/100/status/reboot'));
  assert.equal((await call(inst, 'POST', `${G}/status/poweroff`)).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/nodes/pve1/lxc/101/status/suspend')).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/nodes/pve1/qemu/abc/status/start')).statusCode, 400);
  assert.equal((await call(inst, 'POST', `${G}/status/start`, viewer)).statusCode, 403);

  assert.deepEqual((await call(inst, 'GET', `${G}/snapshots`)).json().snapshots.map((x) => x.name), ['before']);
  assert.equal((await call(inst, 'POST', `${G}/snapshots`, undefined, { name: 'pre-upgrade', description: 'avant maj' })).statusCode, 200);
  assert.deepEqual(pve.calls.find((c) => c.path === 'nodes/pve1/qemu/100/snapshot' && c.method === 'POST').body, { snapname: 'pre-upgrade', description: 'avant maj' });
  assert.equal((await call(inst, 'POST', `${G}/snapshots`, undefined, { name: '../x' })).statusCode, 400);
  assert.equal((await call(inst, 'POST', `${G}/snapshots/before/rollback`)).statusCode, 200);
  assert.equal((await call(inst, 'DELETE', `${G}/snapshots/before`)).statusCode, 200);
  assert.ok(pve.calls.some((c) => c.method === 'DELETE' && c.path === 'nodes/pve1/qemu/100/snapshot/before'));

  const cfg = (await call(inst, 'GET', `${G}/config`)).json();
  assert.equal(cfg.cores, 2); assert.equal(cfg.onboot, true); assert.ok(!JSON.stringify(cfg).includes('LEAK'));
  assert.equal((await call(inst, 'PUT', `${G}/config`, undefined, { cores: 4, tags: ['prod'] })).statusCode, 200);
  assert.deepEqual(pve.calls.find((c) => c.method === 'PUT').body, { cores: 4, tags: 'prod' });
  assert.equal((await call(inst, 'PUT', `${G}/config`, undefined, { net0: 'x' })).statusCode, 400);
  assert.equal((await call(inst, 'PUT', `${G}/config`, undefined, { cores: 0 })).statusCode, 400);

  assert.equal((await call(inst, 'GET', '/nodes/pve1/backup-storages')).json().storages[0].storage, 'backups');
  assert.equal((await call(inst, 'POST', `${G}/backup`, undefined, { storage: 'backups', mode: 'snapshot' })).statusCode, 200);
  assert.deepEqual(pve.calls.find((c) => c.path === 'nodes/pve1/vzdump').body, { vmid: '100', storage: 'backups', mode: 'snapshot', compress: 'zstd' });
  assert.equal((await call(inst, 'POST', `${G}/backup`, undefined, { storage: 'backups', mode: 'rm -rf' })).statusCode, 400);

  const t = (await call(inst, 'GET', `/tasks/pve1/${encodeURIComponent(UPID)}`)).json();
  assert.equal(t.exitstatus, 'OK'); assert.deepEqual(t.log, ['TASK OK']);
  assert.equal((await call(inst, 'GET', '/tasks/pve1/not-a-upid')).statusCode, 400);
  assert.ok(repos.events._all.some((e) => e.type === 'proxmox-ve.action'));
  assert.ok(!JSON.stringify(repos.events._all).includes(SECRET));
});

test('MCP : résumé, invités filtrés, tâches, alimentation et snapshot audités ; arguments invalides refusés', async () => {
  const { mk, client, repos } = await setup();
  const pve = await fakePve();
  const inst = await mk('pve', pve.port);
  const c = await client();
  const sum = out(await c.callTool({ name: 'proxmox_ve_get_cluster_summary', arguments: { instanceId: inst.id } }));
  assert.equal(sum.version, '8.2.4'); assert.equal(sum.totals.guestsRunning, 1);
  assert.ok(!JSON.stringify(sum).includes(SECRET));
  const gs = out(await c.callTool({ name: 'proxmox_ve_list_guests', arguments: { instanceId: inst.id, status: 'running' } }));
  assert.deepEqual(gs.guests.map((x) => x.vmid), [100]);
  assert.equal(out(await c.callTool({ name: 'proxmox_ve_list_tasks', arguments: { instanceId: inst.id, errorsOnly: true } })).tasks.length, 0);
  assert.equal(out(await c.callTool({ name: 'proxmox_ve_guest_power', arguments: { instanceId: inst.id, node: 'pve1', type: 'qemu', vmid: 100, action: 'reboot' } })).upid, UPID);
  assert.equal(out(await c.callTool({ name: 'proxmox_ve_create_snapshot', arguments: { instanceId: inst.id, node: 'pve1', type: 'qemu', vmid: 100, name: 'safe' } })).upid, UPID);
  const bad = await c.callTool({ name: 'proxmox_ve_guest_power', arguments: { instanceId: inst.id, node: 'pve1', type: 'qemu', vmid: 100, action: 'suspend' } }).catch((e) => ({ isError: true, e }));
  assert.equal(bad.isError, true);
  assert.ok(repos.events._all.some((e) => e.type === 'core.mcp.audit'));
  assert.ok(repos.events._all.some((e) => e.type === 'proxmox-ve.action'));
});

test('cible injoignable : « degraded » puis « down » (résultat, pas exception)', async () => {
  const { mk, call, repos } = await setup();
  const dead = await new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const inst = await mk('dead', dead);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'down');
  const downs = repos.events._all.filter((e) => e.type === 'proxmox-ve.down');
  assert.equal(downs.length, 1); assert.equal(downs[0].payload.error, 'CONNECT');
});

test('mauvais jeton : « down » avec le code AUTH, sans fuite du secret', async () => {
  const { mk, call, repos } = await setup();
  const pve = await fakePve({ validToken: 'other@pam!x' });
  const inst = await mk('badtoken', pve.port);
  await call(inst, 'POST', '/refresh'); await call(inst, 'POST', '/refresh');
  const { snapshot } = (await call(inst, 'GET', '/latest')).json();
  assert.equal(snapshot.status, 'down'); assert.equal(snapshot.error, 'AUTH');
  assert.ok(!JSON.stringify(repos.events._all).includes(SECRET));
});

test('jeton sans droits (liste vide) : test-connection et collecte signalent NO_RESOURCES, tick sauté conserve l\'état', async () => {
  const { app, admin, mk, call } = await setup();
  const pve = await fakePve({ world: { ...freshWorld(), guests: [] } });
  pve.world.noNodes = true;
  const orig = pve.world;
  const empty = await fakePve();
  empty.world.nodeStatus = 'x';
  // faux serveur dédié : /cluster/resources vide
  const s = https.createServer(cert(), (req, res) => {
    const path = req.url.replace(/^\/api2\/json\//, '');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: path === 'version' ? { version: '8.2.4' } : [] }));
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { s.closeAllConnections?.(); s.close(r); }));
  void orig;
  const port = s.address().port;
  const body = { host: '127.0.0.1', port, apiTokenId: TOKEN_ID, apiTokenSecret: SECRET, ignoreSslErrors: true };
  assert.deepEqual((await app.inject({ method: 'POST', url: '/api/modules/proxmox-ve/test-connection', headers: admin, payload: body })).json(), { ok: false, error: 'NO_RESOURCES' });
  const inst = await mk('noperm', port);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  assert.equal((await call(inst, 'GET', '/latest')).json().snapshot.error, 'NO_RESOURCES');
});

// ── Mises à jour des nœuds ────────────────────────────────────────────────────────────────────
const APT = [
  { Package: 'pve-manager', OldVersion: '8.2.4', Version: '8.2.7', Origin: 'Proxmox', Title: 'Proxmox VE management' },
  { Package: 'proxmox-kernel-6.8.12-4-pve-signed', Version: '6.8.12-4', Origin: 'Proxmox', Title: 'Kernel' },
];
const N = '/nodes/pve1/updates';

/**
 * Faux nœud : serveur ssh2 qui exécute réellement les commandes reçues dans `sh`, avec apt-get, systemctl,
 * systemd-run et sudo factices dans le PATH, et le répertoire d'état redirigé vers un dossier temporaire.
 */
async function fakeNode({ username = 'root' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pve-node-'));
  const bin = (name, body) => { writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, name), 0o755); };
  bin('apt-get', `echo "$*" >> ${dir}/apt.calls
case "$*" in
  update) exit 0;;
  "-s dist-upgrade") cat ${dir}/sim 2>/dev/null; exit 0;;
  *) echo "Setting up pve-manager (8.2.7)"; exit $(cat ${dir}/apt.rc 2>/dev/null || echo 0);;
esac`);
  bin('systemctl', `[ -f ${dir}/active ]`);
  bin('systemd-run', `echo "$*" >> ${dir}/systemd.calls
for last; do :; done
[ -f ${dir}/hold ] && { touch ${dir}/active; exit 0; }
/bin/sh "$last"; exit 0`);
  bin('sudo', `echo "$1 $2" >> ${dir}/sudo.calls\nshift 2\nexec "$@"`);
  let keys = ed25519KeyPair();
  const commands = [];
  const make = () => new ssh2.Server({ hostKeys: [keys.private] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (a) => (a.method === 'password' && a.username === username && a.password === 'SSH-very-secret' ? a.accept() : a.reject(['password'])));
    client.on('ready', () => client.on('session', (accept) => accept().on('exec', (ok, _no, info) => {
      const stream = ok();
      commands.push(info.command);
      const p = spawn('sh', ['-c', info.command.replaceAll('/var/lib/ologicos-pve-upgrade', join(dir, 'state'))], { env: { PATH: `${dir}:/usr/bin:/bin` }, stdio: ['ignore', 'pipe', 'pipe'] });
      p.stdout.on('data', (d) => stream.write(d));
      p.stderr.on('data', (d) => stream.stderr.write(d));
      p.on('close', (code) => { stream.exit(code ?? 1); stream.end(); });
    })));
  });
  const server = make();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  const read = (f) => { try { return readFileSync(join(dir, f), 'utf8'); } catch { return ''; } };
  return {
    port: server.address().port, dir, commands, read,
    set: (f, v) => writeFileSync(join(dir, f), v), unset: (f) => rmSync(join(dir, f), { force: true }),
  };
}
const ssh = (node, username = 'root') => ({ sshUsername: username, sshPort: node.port, sshPassword: 'SSH-very-secret' });

test('mises à jour : liste, compteur dans le snapshot, rafraîchissement, changelog, rôles', async () => {
  const { mk, call, viewer } = await setup();
  const pve = await fakePve({ world: { ...freshWorld(), apt: APT } });
  const inst = await mk('pve', pve.port);
  await call(inst, 'POST', '/refresh');
  assert.equal((await call(inst, 'GET', '/latest')).json().snapshot.nodes[0].updates, 2);
  const got = (await call(inst, 'GET', '/updates', viewer)).json();
  assert.equal(got.sshConfigured, false);
  assert.deepEqual(got.nodes.pve1.packages.map((p) => [p.name, p.current, p.candidate, p.kernel]), [['proxmox-kernel-6.8.12-4-pve-signed', null, '6.8.12-4', true], ['pve-manager', '8.2.4', '8.2.7', false]]);

  pve.world.apt = APT.slice(0, 1);
  const r = await call(inst, 'POST', `${N}/refresh`);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().packages.length, 1);
  assert.equal(r.json().pending, false);
  assert.ok(pve.calls.some((c) => c.method === 'POST' && c.path === 'nodes/pve1/apt/update'));
  assert.equal((await call(inst, 'POST', `${N}/refresh`, viewer)).statusCode, 403);

  assert.match((await call(inst, 'GET', `${N}/changelog?name=pve-manager`, viewer)).json().text, /8\.2\.7/);
  const before = pve.calls.length;
  assert.equal((await call(inst, 'GET', `${N}/changelog?name=${encodeURIComponent('../../x;rm')}`)).statusCode, 400);
  assert.equal(pve.calls.length, before);
});

test('mises à jour : transitions 0 → N → 0', async () => {
  const { mk, call, repos } = await setup();
  const pve = await fakePve();
  const inst = await mk('pve', pve.port);
  await call(inst, 'POST', '/refresh');
  const count = (t) => repos.events._all.filter((e) => e.type === `proxmox-ve.${t}`).length;
  assert.equal(count('updates-available'), 0);
  pve.world.apt = APT;
  await call(inst, 'POST', `${N}/refresh`);
  assert.equal(count('updates-available'), 1);
  await call(inst, 'POST', `${N}/refresh`);
  assert.equal(count('updates-available'), 1);
  pve.world.apt = [];
  await call(inst, 'POST', `${N}/refresh`);
  assert.equal(count('updates-cleared'), 1);
});

test('mises à jour : jeton sans Sys.Modify → FORBIDDEN sur le nœud, la collecte reste saine', async () => {
  const { mk, call } = await setup();
  const pve = await fakePve({ world: { ...freshWorld(), aptForbidden: true } });
  const inst = await mk('pve', pve.port);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  assert.equal((await call(inst, 'GET', '/updates')).json().nodes.pve1.error, 'FORBIDDEN');
  assert.equal((await call(inst, 'GET', '/latest')).json().snapshot.nodes[0].updates, null);
  assert.equal((await call(inst, 'POST', `${N}/refresh`)).statusCode, 403);
});

test('installation : refusée sans identifiants SSH, et aux viewers', async () => {
  const { mk, call, viewer } = await setup();
  const pve = await fakePve();
  const inst = await mk('pve', pve.port);
  const r = await call(inst, 'POST', `${N}/install`);
  assert.equal(r.statusCode, 409);
  assert.match(r.body, /SSH_NOT_CONFIGURED/);
  assert.equal((await call(inst, 'POST', `${N}/install`, viewer)).statusCode, 403);
  assert.equal((await call(inst, 'GET', `${N}/install`, viewer)).statusCode, 403);
});

test('installation : dist-upgrade dans une unité systemd, statut, événement de fin unique, aucun secret', async () => {
  const { app, admin, mk, call, repos } = await setup();
  const pve = await fakePve();
  const node = await fakeNode();
  const inst = await mk('pve', pve.port, ssh(node));
  assert.ok(!(await app.inject({ url: `/api/instances/${inst.id}`, headers: admin })).body.includes('SSH-very-secret'));
  assert.deepEqual((await call(inst, 'GET', `${N}/install`)).json().state, 'idle');
  assert.equal(node.commands.length, 0, 'une lecture ne se connecte pas tant qu\'aucune clé n\'est épinglée');

  const r = await call(inst, 'POST', `${N}/install`);
  assert.equal(r.statusCode, 200, r.body);
  assert.match(node.read('systemd.calls'), /^--quiet --collect --unit=ologicos-pve-upgrade \/bin\/sh \S+\/job\.sh$/m);
  assert.deepEqual(node.read('apt.calls').trim().split('\n'), [
    'update', '-s dist-upgrade',
    '-y -o DPkg::Lock::Timeout=120 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold dist-upgrade',
  ]);
  const s = (await call(inst, 'GET', `${N}/install`)).json();
  assert.equal(s.state, 'success'); assert.equal(s.exitCode, 0); assert.equal(s.runId, r.json().runId);
  assert.match(s.log, /Setting up pve-manager/);
  await call(inst, 'GET', `${N}/install`);
  const done = repos.events._all.filter((e) => e.type === 'proxmox-ve.update-finished');
  assert.equal(done.length, 1);
  assert.ok(!JSON.stringify([repos.events._all, r.body, s]).includes('SSH-very-secret'));
});

test('installation : refus si la simulation retire proxmox-ve ; échec apt ; le collecteur émet update-failed', async () => {
  const { mk, call, repos } = await setup();
  const pve = await fakePve();
  const node = await fakeNode();
  const inst = await mk('pve', pve.port, ssh(node));
  node.set('sim', 'Inst foo (1.0)\nRemv proxmox-ve [8.2.0]\n');
  assert.equal((await call(inst, 'POST', `${N}/install`)).statusCode, 200);
  assert.deepEqual(node.read('apt.calls').trim().split('\n'), ['update', '-s dist-upgrade'], 'aucune installation');
  await call(inst, 'POST', '/refresh'); // personne ne consulte le statut : c'est le collecteur qui conclut
  let failed = repos.events._all.filter((e) => e.type === 'proxmox-ve.update-failed');
  assert.equal(failed.length, 1); assert.equal(failed[0].payload.exitCode, 90);

  node.unset('sim'); node.set('apt.rc', '100');
  assert.equal((await call(inst, 'POST', `${N}/install`)).statusCode, 200);
  const s = (await call(inst, 'GET', `${N}/install`)).json();
  assert.equal(s.state, 'failed'); assert.equal(s.exitCode, 100);
  failed = repos.events._all.filter((e) => e.type === 'proxmox-ve.update-failed');
  assert.equal(failed.length, 2);
});

test('installation : une seule à la fois par nœud ; unité disparue sans code de sortie → interrupted', async () => {
  const { mk, call } = await setup();
  const pve = await fakePve();
  const node = await fakeNode();
  const inst = await mk('pve', pve.port, ssh(node));
  node.set('hold', '');
  assert.equal((await call(inst, 'POST', `${N}/install`)).statusCode, 200);
  assert.equal((await call(inst, 'GET', `${N}/install`)).json().state, 'running');
  const again = await call(inst, 'POST', `${N}/install`);
  assert.equal(again.statusCode, 409);
  assert.match(again.body, /update_in_progress/);
  node.unset('active');
  assert.equal((await call(inst, 'GET', `${N}/install`)).json().state, 'interrupted');
});

test('installation : utilisateur non root → sudo -n', async () => {
  const { mk, call } = await setup();
  const pve = await fakePve();
  const node = await fakeNode({ username: 'ops' });
  const inst = await mk('pve', pve.port, ssh(node, 'ops'));
  assert.equal((await call(inst, 'POST', `${N}/install`)).statusCode, 200);
  assert.match(node.read('sudo.calls'), /^-n --$/m);
  assert.ok(node.commands.every((c) => c.startsWith('sudo -n -- sh -c ')));
});

test('installation : clé d\'hôte différente de celle épinglée → HOST_KEY, rien n\'est exécuté ; un admin peut l\'oublier', async () => {
  const { app, admin, mk, call } = await setup();
  const pve = await fakePve();
  const first = await fakeNode();
  const inst = await mk('pve', pve.port, ssh(first));
  assert.equal((await call(inst, 'POST', `${N}/install`)).statusCode, 200);
  const other = await fakeNode(); // même identifiants, autre clé d'hôte
  const p = await app.inject({ method: 'PATCH', url: `/api/instances/${inst.id}`, headers: admin, payload: { config: { sshPort: other.port, sshPassword: 'SSH-very-secret', apiTokenSecret: SECRET } } });
  assert.equal(p.statusCode, 200, p.body);
  const r = await call(inst, 'POST', `${N}/install`);
  assert.equal(r.statusCode, 502);
  assert.match(r.body, /HOST_KEY/);
  assert.equal(other.commands.length, 0);
  assert.equal((await call(inst, 'DELETE', '/nodes/pve1/ssh-host-key')).statusCode, 200);
  assert.equal((await call(inst, 'POST', `${N}/install`)).statusCode, 200);
  assert.equal(other.commands.length, 1);
});

test('MCP : mises à jour (liste, rafraîchissement, installation, statut)', async () => {
  const { mk, client, repos } = await setup();
  const pve = await fakePve({ world: { ...freshWorld(), apt: APT } });
  const node = await fakeNode();
  const inst = await mk('pve', pve.port, ssh(node));
  const c = await client();
  const run = async (name, args = {}) => { const r = await c.callTool({ name, arguments: { instanceId: inst.id, ...args } }); assert.ok(!r.isError, JSON.stringify(r)); return out(r); };
  const l = await run('proxmox_ve_list_updates');
  assert.equal(l.installConfigured, true); assert.equal(l.nodes[0].count, 2);
  assert.equal((await run('proxmox_ve_get_cluster_summary')).nodes[0].updates, 2);
  assert.equal((await run('proxmox_ve_refresh_updates', { node: 'pve1' })).refreshFailed, false);
  assert.equal((await run('proxmox_ve_install_updates', { node: 'pve1' })).state, 'running');
  assert.equal((await run('proxmox_ve_get_update_status', { node: 'pve1' })).state, 'success');
  assert.ok(!JSON.stringify(repos.events._all).includes('SSH-very-secret'));
});

test('MCP : snapshots (liste, restauration, suppression) ; nom inexistant ou invalide → aucun appel mutant ; audit', async () => {
  const { repos, mk, client } = await setup();
  const pve = await fakePve();
  const inst = await mk('pve', pve.port);
  const c = await client();
  const guest = { instanceId: inst.id, node: 'pve1', type: 'qemu', vmid: 100 };
  const call = (tool, args = {}) => c.callTool({ name: `proxmox_ve_${tool}`, arguments: { ...guest, ...args } });
  const mutations = () => pve.calls.filter((x) => x.method !== 'GET');

  const l = out(await call('list_snapshots'));
  assert.deepEqual([l.total, l.snapshots.map((s) => s.name)], [1, ['before']]);

  for (const tool of ['rollback_snapshot', 'delete_snapshot']) {
    const missing = await call(tool, { name: 'ghost' });
    assert.equal(missing.isError, true); assert.match(missing.content[0].text, /NOT_FOUND/);
    for (const name of ['current', 'a/../b']) assert.equal((await call(tool, { name })).isError, true, `${tool} ${name}`);
  }
  assert.deepEqual(mutations(), []);

  assert.equal(out(await call('rollback_snapshot', { name: 'before' })).upid, UPID);
  assert.equal(out(await call('delete_snapshot', { name: 'before' })).upid, UPID);
  assert.deepEqual(mutations().map((x) => `${x.method} ${x.path}`), ['POST nodes/pve1/qemu/100/snapshot/before/rollback', 'DELETE nodes/pve1/qemu/100/snapshot/before']);
  await new Promise((r) => setTimeout(r, 50));
  const audits = repos.events._all.filter((e) => e.type === 'proxmox-ve.action');
  const seen = JSON.stringify(audits);
  for (const s of ['mcp.snapshot.rollback', 'mcp.snapshot.delete', 'NOT_FOUND']) assert.ok(seen.includes(s), s);
  assert.ok(!seen.includes(SECRET));
});
