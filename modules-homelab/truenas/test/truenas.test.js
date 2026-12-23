// Module truenas : chargé par le loader réel, face à un faux TrueNAS HTTP (API v2.0, Bearer).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import * as V from '../backend/validate.js';
import * as C from '../backend/collectors.js';
import { baseUrlOf, enc } from '../backend/client.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const KEY = '1-TN-very-secret-api-key';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

const freshWorld = () => ({
  info: { version: 'TrueNAS-SCALE-24.04.2', hostname: 'nas-main', model: 'Intel Xeon E-2236', cores: 12, physical_cores: 6, physmem: 34359738368, uptime_seconds: 90061, loadavg: [0.4, 0.3, 0.2] },
  pools: [{ id: 1, name: 'tank', status: 'ONLINE', healthy: true, size: 1000, allocated: 400, free: 600, fragmentation: '12',
    topology: { data: [{ type: 'MIRROR', status: 'ONLINE', children: [{ type: 'DISK', disk: 'sda', status: 'ONLINE' }, { type: 'DISK', disk: 'sdb', status: 'ONLINE' }] }], cache: [], log: [], spare: [] },
    scan: { function: 'SCRUB', state: 'FINISHED', percentage: 100, errors: 0, end_time: { $date: 1760000000000 } } }],
  disks: [{ name: 'sda', model: 'WD Red', serial: 'S1', size: 4e12, type: 'HDD', rotationrate: 5400 }, { name: 'sdb', model: 'WD Red', serial: 'S2', size: 4e12, type: 'HDD' }, { name: 'nvme0n1', model: 'Samsung', serial: 'S3', size: 5e11, type: 'SSD' }],
  temps: { sda: 35, sdb: 36, nvme0n1: 40 },
  services: [{ id: 1, service: 'cifs', enable: true, state: 'RUNNING' }, { id: 2, service: 'nfs', enable: false, state: 'STOPPED' }, { id: 3, service: 'ssh', enable: true, state: 'RUNNING' }, { id: 4, service: 'ftp', enable: false, state: 'STOPPED' }],
  smb: [{ id: 1, name: 'media', path: '/mnt/tank/media', enabled: true }], nfs: [{ id: 1, path: '/mnt/tank/backup', enabled: true }],
  replication: [{ id: 1, name: 'tank→backup', enabled: true, state: { state: 'SUCCESS', datetime: { $date: 1760000000000 } } }],
  cloudsync: [{ id: 2, description: 'B2', enabled: true, job: { state: 'SUCCESS', time_finished: { $date: 1760000000000 } } }],
  alerts: [{ uuid: 'aaaaaaaa-1', level: 'WARNING', formatted: 'Disk is warm', klass: 'X', source: '', dismissed: false, datetime: { $date: 1760000000000 } }],
  datasets: [{ id: 'tank', name: 'tank', pool: 'tank', type: 'FILESYSTEM', used: { parsed: 400 }, available: { parsed: 600 }, quota: { parsed: 0 }, compression: { parsed: 'lz4' }, compressratio: { parsed: '1.50x' },
    children: [{ id: 'tank/media', name: 'tank/media', pool: 'tank', type: 'FILESYSTEM', used: { parsed: 300 }, available: { parsed: 600 }, quota: { parsed: 0 }, compression: { parsed: 'zstd' }, compressratio: { parsed: '2.0' }, children: [] }] }],
  snapshots: [{ id: 'tank/media@auto-1', dataset: 'tank/media', snapshot_name: 'auto-1', properties: { creation: { parsed: { $date: 1760000000000 } }, used: { parsed: 10 } } }],
});

/** Faux TrueNAS : enregistre les appels (url BRUTE incluse) ; `world` est mutable. */
async function fakeTn({ key = KEY, world = freshWorld() } = {}) {
  const calls = [];
  const s = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const path = url.pathname.replace(/^\/api\/v2\.0\//, '');
      const json = body ? JSON.parse(body) : null;
      calls.push({ method: req.method, path, raw: req.url, body: json, query: Object.fromEntries(url.searchParams) });
      const send = (code, data) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(data)); };
      if (req.headers.authorization !== `Bearer ${key}`) return send(401, { message: 'Unauthorized' });
      const m = `${req.method} ${path}`;
      if (m === 'GET system/info') return send(200, world.info);
      if (m === 'GET pool') return send(200, world.pools);
      if (m === 'GET disk') return send(200, world.disks);
      if (m === 'POST disk/temperatures') return send(200, world.temps);
      if (m === 'GET smart/test/results') return send(200, [{ disk: 'sda', tests: [{ status: 'SUCCESS' }] }, { disk: 'sdb', tests: [{ status: 'FAILED' }] }]);
      if (m === 'POST reporting/get_data') return send(200, [{ name: 'arcsize', legend: ['time', 'arc_size'], data: [[1, 1000], [2, 2000]] }, { name: 'memory', legend: ['time', 'used', 'free'], data: [[1, 5000, 1], [2, 6000, 1]] }]);
      if (m === 'GET service') return send(200, world.services);
      if (m === 'GET sharing/smb') return send(200, world.smb);
      if (m === 'GET sharing/nfs') return send(200, world.nfs);
      if (m === 'GET replication') return send(200, world.replication);
      if (m === 'GET cloudsync') return send(200, world.cloudsync);
      if (m === 'GET alert/list') return send(200, world.alerts);
      if (m === 'GET pool/dataset') return send(200, world.datasets);
      if (m === 'GET zfs/snapshot') return send(200, world.snapshots);
      if (m === 'POST zfs/snapshot') { world.snapshots.push({ id: `${json.dataset}@${json.name}`, dataset: json.dataset, snapshot_name: json.name, properties: { creation: { parsed: { $date: Date.now() } }, used: { parsed: 0 } } }); return send(200, { ok: true }); }
      const sid = /^(GET|DELETE) zfs\/snapshot\/id\/(.+)$/.exec(m);
      if (sid) {
        const id = decodeURIComponent(sid[2]); const i = world.snapshots.findIndex((x) => x.id === id);
        if (i < 0) return send(404, { message: 'nf' });
        if (sid[1] === 'DELETE') world.snapshots.splice(i, 1);
        return send(200, sid[1] === 'DELETE' ? true : world.snapshots[i]);
      }
      if (/^POST pool\/id\/\d+\/scrub$/.test(m)) { world.pools[0].scan = { ...world.pools[0].scan, state: json === 'START' ? 'SCANNING' : 'CANCELED', percentage: 5 }; return send(200, 1); }
      const sv = /^POST service\/(start|stop|restart)$/.exec(m);
      if (sv) { const svc = world.services.find((x) => x.service === json.service); svc.state = sv[1] === 'stop' ? 'STOPPED' : 'RUNNING'; return send(200, true); }
      if (/^PUT service\/id\/\d+$/.test(m)) { world.services.find((x) => x.id === Number(path.split('/').pop())).enable = json.enable; return send(200, 1); }
      if (m === 'POST alert/dismiss' || m === 'POST alert/restore') { world.alerts.find((a) => a.uuid === json).dismissed = path.endsWith('dismiss'); return send(200, null); }
      if (m === 'POST replication/id/1/run' || m === 'POST cloudsync/id/2/sync') return send(200, 99);
      return send(404, { message: 'not found' });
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
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'truenas', name, config: { instanceName: name, baseUrl: `http://127.0.0.1:${port}`, apiKey: KEY, ignoreSslErrors: true, pollingIntervalSec: 10, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/truenas/instances/${inst.id}${path}`, headers, payload });
  return { app, repos, admin, viewer, mk, client, call };
}
const out = (r) => JSON.parse(r.content[0].text);
const types = (repos) => repos.events._all.map((e) => e.type);
const tick = () => new Promise((r) => setTimeout(r, 50));

test('validation : datasets, snapshots, services, ids, URL de base', () => {
  assert.equal(V.dataset('tank/media'), 'tank/media');
  assert.equal(V.dataset('tank/my data'), 'tank/my data');
  for (const bad of ['', '/tank', 'tank//x', 'tank/../x', 'tank@snap', 'tank;rm', 'a'.repeat(300), 5]) assert.throws(() => V.dataset(bad), { code: 'invalid_input' }, String(bad));
  assert.equal(V.snapshotName('manual-2026.12_12:10'), 'manual-2026.12_12:10');
  for (const bad of ['a@b', 'a/b', 'a b', '', 'x'.repeat(201)]) assert.throws(() => V.snapshotName(bad), { code: 'invalid_input' }, bad);
  assert.deepEqual(V.snapshotId('tank/media@daily'), { dataset: 'tank/media', name: 'daily', id: 'tank/media@daily' });
  for (const bad of ['tank', '@x', 'a@b@c', 'tank@']) assert.throws(() => V.snapshotId(bad), { code: 'invalid_input' }, bad);
  assert.equal(V.service('cifs'), 'cifs');
  assert.throws(() => V.service('ftp'), { code: 'invalid_input' });
  assert.throws(() => V.serviceAction('kill'), { code: 'invalid_input' });
  assert.equal(V.intId('12'), 12); assert.throws(() => V.intId('1;2'), { code: 'invalid_input' }); assert.throws(() => V.intId(-1), { code: 'invalid_input' });
  assert.throws(() => V.alertId('../x'), { code: 'invalid_input' });
  assert.throws(() => V.mcpServiceAllowed('ssh', 'stop'), { code: 'forbidden_service' });
  assert.doesNotThrow(() => V.mcpServiceAllowed('ssh', 'start'));
  assert.equal(enc('tank/media@daily'), 'tank%2Fmedia%40daily');
  assert.equal(baseUrlOf({ baseUrl: 'https://10.0.0.4' }), 'https://10.0.0.4/api/v2.0/');
  assert.equal(baseUrlOf({ baseUrl: 'https://nas.local/api/v2.0/' }), 'https://nas.local/api/v2.0/');
  for (const bad of ['ftp://x', 'http://u:p@x', 'http://x/?a=1', 'nope', '']) assert.throws(() => baseUrlOf({ baseUrl: bad }), { code: 'invalid_target' }, bad);
});

test('normalisation : flavor, niveaux, datasets aplatis, pool, mémoire', () => {
  assert.equal(C.flavorOf('TrueNAS-13.0-U6.1'), 'core'); assert.equal(C.flavorOf('TrueNAS-SCALE-24.04.2'), 'scale'); assert.equal(C.flavorOf('TrueNAS-25.04.1'), 'scale');
  assert.equal(C.levelGroup('EMERGENCY'), 'critical'); assert.equal(C.levelGroup('ERROR'), 'warning'); assert.equal(C.levelGroup('NOTICE'), 'info');
  const ds = C.normDatasets(freshWorld().datasets);
  assert.deepEqual(ds.map((d) => d.id), ['tank', 'tank/media']);
  assert.equal(ds[0].compressRatio, 1.5); assert.equal(ds[1].compression, 'zstd'); assert.equal(ds[0].quota, null);
  const p = C.normPool(freshWorld().pools[0]);
  assert.equal(p.pct, 40); assert.equal(p.fragmentation, 12); assert.deepEqual(p.topology.data[0].disks, ['sda', 'sdb']); assert.equal(p.scan.state, 'FINISHED');
  assert.deepEqual(C.normMemory([{ name: 'arcsize', legend: ['time', 'arc_size'], data: [[1, 2]] }, { name: 'memory', legend: ['time', 'used'], data: [[1, 9]] }]), { used: 9, arc: 2 });
  assert.deepEqual(C.normMemory('nope'), { used: null, arc: null });
});

test('collecte, droits, secrets, encodage des identifiants', async () => {
  const { port, calls } = await fakeTn();
  const { mk, call, viewer, admin, app } = await setup();
  const inst = await mk('TN-1', port);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const { snapshot: s } = (await call(inst, 'GET', '/latest')).json();
  assert.equal(s.system.hostname, 'nas-main'); assert.equal(s.system.flavor, 'scale'); assert.equal(s.pools[0].name, 'tank');
  assert.equal(s.disks.find((d) => d.name === 'nvme0n1').type, 'NVMe'); assert.equal(s.disks.find((d) => d.name === 'sda').pool, 'tank');
  assert.equal(s.disks.find((d) => d.name === 'sdb').smart, 'FAILED'); assert.equal(s.maxTempC, 40);
  assert.equal(s.memory.arc, 2000); assert.equal(s.memory.used, 6000); assert.equal(s.alertCounts.warning, 1);
  assert.equal(JSON.stringify(s).includes(KEY), false);
  assert.equal((await call(inst, 'POST', '/refresh', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/latest', viewer)).statusCode, 200);
  assert.equal((await call({ id: 'inconnue' }, 'GET', '/latest')).statusCode, 404);
  const got = (await app.inject({ method: 'GET', url: `/api/instances/${inst.id}`, headers: admin })).json();
  assert.equal(got.config.apiKey, '********');

  // lectures en direct
  const ds = (await call(inst, 'GET', '/datasets')).json().datasets;
  assert.deepEqual(ds.map((d) => d.id), ['tank', 'tank/media']);
  const sn = (await call(inst, 'GET', '/snapshots?dataset=tank%2Fmedia')).json();
  assert.equal(sn.snapshots[0].id, 'tank/media@auto-1'); assert.equal(calls.findLast((c) => c.path === 'zfs/snapshot').query.dataset, 'tank/media');
  assert.equal((await call(inst, 'GET', '/snapshots?dataset=a%3Bb')).statusCode, 400);
});

test('snapshots : création, suppression, %2F et %40 intacts, confirmation', async () => {
  const { port, world, calls } = await fakeTn();
  const { mk, call, viewer, admin, repos } = await setup();
  const inst = await mk('TN-2', port);
  const c = await call(inst, 'POST', '/snapshots', admin, { dataset: 'tank/media', name: 'manual-1', recursive: true });
  assert.equal(c.statusCode, 200, c.body);
  assert.deepEqual(calls.findLast((x) => x.method === 'POST' && x.path === 'zfs/snapshot').body, { dataset: 'tank/media', name: 'manual-1', recursive: true });
  assert.equal((await call(inst, 'POST', '/snapshots', viewer, { dataset: 'tank/media', name: 'x' })).statusCode, 403);
  assert.equal((await call(inst, 'POST', '/snapshots', admin, { dataset: 'ghost/ds', name: 'x' })).statusCode, 404);
  assert.equal((await call(inst, 'POST', '/snapshots', admin, { dataset: 'tank/media', name: 'a@b' })).statusCode, 400);

  // confirmation absente ou différente → refus, rien n'est supprimé
  assert.equal((await call(inst, 'POST', '/snapshots/delete', admin, { snapshotId: 'tank/media@manual-1', confirm: 'oops' })).statusCode, 400);
  assert.equal(world.snapshots.length, 2);
  assert.equal((await call(inst, 'POST', '/snapshots/delete', admin, { snapshotId: 'tank/media@ghost', confirm: 'tank/media@ghost' })).statusCode, 404);
  const d = await call(inst, 'POST', '/snapshots/delete', admin, { snapshotId: 'tank/media@manual-1', confirm: 'tank/media@manual-1' });
  assert.equal(d.statusCode, 200, d.body);
  assert.equal(world.snapshots.length, 1);
  const del = calls.findLast((x) => x.method === 'DELETE');
  assert.equal(del.raw, '/api/v2.0/zfs/snapshot/id/tank%2Fmedia%40manual-1'); // identifiants encodés, jamais décodés en route
  await tick();
  const audits = repos.events._all.filter((e) => e.type === 'truenas.action').map((e) => e.payload.action);
  assert.ok(audits.includes('snapshot.create') && audits.includes('snapshot.delete'));
  assert.equal(JSON.stringify(repos.events._all).includes(KEY), false);
});

test('scrub, services, alertes, réplication, Cloud Sync', async () => {
  const { port, world, calls } = await fakeTn();
  const { mk, call, viewer, admin } = await setup();
  const inst = await mk('TN-3', port);

  assert.equal((await call(inst, 'POST', '/pools/1/scrub', admin, { action: 'start' })).statusCode, 200);
  assert.equal(calls.findLast((c) => c.path === 'pool/id/1/scrub').body, 'START');
  assert.equal(world.pools[0].scan.state, 'SCANNING');
  assert.equal((await call(inst, 'POST', '/pools/9/scrub', admin, { action: 'start' })).statusCode, 404);
  assert.equal((await call(inst, 'POST', '/pools/1/scrub', viewer, { action: 'start' })).statusCode, 403);
  assert.equal((await call(inst, 'POST', '/pools/1/scrub', admin, { action: 'pause' })).statusCode, 400);

  assert.equal((await call(inst, 'POST', '/services/nfs/action', admin, { action: 'start' })).statusCode, 200);
  assert.equal(world.services.find((s) => s.service === 'nfs').state, 'RUNNING');
  assert.deepEqual(calls.findLast((c) => c.path === 'service/start').body, { service: 'nfs' });
  assert.equal((await call(inst, 'POST', '/services/ftp/action', admin, { action: 'start' })).statusCode, 400); // hors liste blanche
  assert.equal((await call(inst, 'POST', '/services/nfs/enable', admin, { enable: true })).statusCode, 200);
  assert.equal(world.services.find((s) => s.service === 'nfs').enable, true);

  assert.equal((await call(inst, 'POST', '/alerts/dismiss', admin, { alertId: 'aaaaaaaa-1' })).statusCode, 200);
  assert.equal(calls.findLast((c) => c.path === 'alert/dismiss').body, 'aaaaaaaa-1'); // UUID nu
  assert.equal(world.alerts[0].dismissed, true);
  assert.equal((await call(inst, 'POST', '/alerts/restore', admin, { alertId: 'aaaaaaaa-1' })).statusCode, 200);
  assert.equal(world.alerts[0].dismissed, false);
  assert.equal((await call(inst, 'POST', '/alerts/dismiss', admin, { alertId: '../etc' })).statusCode, 400);

  assert.equal((await call(inst, 'POST', '/replication/1/run', admin)).statusCode, 200);
  assert.equal((await call(inst, 'POST', '/cloudsync/2/run', admin)).statusCode, 200);
  assert.ok(calls.some((c) => c.path === 'cloudsync/id/2/sync')); // route réelle : /sync
  assert.equal((await call(inst, 'POST', '/replication/7/run', admin)).statusCode, 404);
  assert.equal((await call(inst, 'POST', '/cloudsync/2/run', viewer)).statusCode, 403);
});

test('transitions : 1er cycle sans rafale, puis événements', async () => {
  const { port, world } = await fakeTn();
  const { mk, call, repos } = await setup();
  const inst = await mk('TN-4', port);
  world.pools[0].status = 'DEGRADED'; world.pools[0].healthy = false; world.temps.sda = 55;
  world.alerts.push({ uuid: 'cccccccc-9', level: 'CRITICAL', formatted: 'Boom', klass: 'Y', dismissed: false });
  world.replication[0].state.state = 'FAILED';
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  await tick();
  assert.deepEqual(types(repos).filter((t) => t !== 'truenas.metrics'), []); // amorçage : rien

  world.pools[0].status = 'ONLINE'; world.pools[0].healthy = true;
  await call(inst, 'POST', '/refresh');
  world.pools[0].status = 'FAULTED'; world.pools[0].healthy = false; world.temps.sdb = 52;
  world.alerts.push({ uuid: 'dddddddd-1', level: 'ALERT', formatted: 'New crit', klass: 'Z', dismissed: false });
  world.cloudsync[0].job.state = 'FAILED';
  world.pools[0].scan = { function: 'SCRUB', state: 'SCANNING', percentage: 50, errors: 0 };
  await call(inst, 'POST', '/refresh');
  world.pools[0].scan = { function: 'SCRUB', state: 'FINISHED', percentage: 100, errors: 0, end_time: { $date: 1760000000000 } };
  world.temps.sda = 30;
  await call(inst, 'POST', '/refresh');
  await tick();
  const t = types(repos);
  for (const e of ['truenas.pool-recovered', 'truenas.pool-degraded', 'truenas.disk-high-temp', 'truenas.alert-critical', 'truenas.replication-failed', 'truenas.scrub-finished', 'truenas.disk-temp-recovered']) assert.ok(t.includes(e), e);
  assert.equal(repos.events._all.filter((e) => e.type === 'truenas.alert-critical').length, 1); // cccccccc-9 déjà connue
  assert.equal(JSON.stringify(repos.events._all).includes(KEY), false);
});

test('mauvaise clé : instance down après 2 échecs ; test-connection', async () => {
  const { port } = await fakeTn({ key: 'other' });
  const { mk, call, repos, app, admin, viewer } = await setup();
  const inst = await mk('TN-bad', port);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'down');
  await tick();
  assert.ok(types(repos).includes('truenas.down'));
  assert.equal(JSON.stringify(repos.events._all).includes(KEY), false);

  const good = await fakeTn();
  const ok = await app.inject({ method: 'POST', url: '/api/modules/truenas/test-connection', headers: admin, payload: { baseUrl: `http://127.0.0.1:${good.port}`, apiKey: KEY } });
  assert.deepEqual({ ...ok.json(), uptimeSec: 0 }, { ok: true, flavor: 'scale', version: 'TrueNAS-SCALE-24.04.2', hostname: 'nas-main', cpuModel: 'Intel Xeon E-2236', ramTotal: 34359738368, uptimeSec: 0, insecureTransport: true });
  const ko = await app.inject({ method: 'POST', url: '/api/modules/truenas/test-connection', headers: admin, payload: { baseUrl: `http://127.0.0.1:${good.port}`, apiKey: 'nope' } });
  assert.deepEqual(ko.json(), { ok: false, error: 'AUTH' });
  assert.equal((await app.inject({ method: 'POST', url: '/api/modules/truenas/test-connection', headers: viewer, payload: { baseUrl: 'http://x' } })).statusCode, 403);
  // clé stockée : réutilisée seulement pour la même cible
  const stored = await mk('TN-s', good.port);
  const same = await app.inject({ method: 'POST', url: '/api/modules/truenas/test-connection', headers: admin, payload: { instanceId: stored.id, baseUrl: `http://127.0.0.1:${good.port}` } });
  assert.equal(same.json().ok, true);
  const other = await app.inject({ method: 'POST', url: '/api/modules/truenas/test-connection', headers: admin, payload: { instanceId: stored.id, baseUrl: 'http://127.0.0.1:1' } });
  assert.deepEqual(other.json(), { ok: false, error: 'apikey_required' });
});

test('MCP : outils, clés lecture seule, validation, ssh protégé, audit', async () => {
  const { port, world } = await fakeTn();
  const { mk, client, app, admin, repos } = await setup();
  const inst = await mk('M', port);
  const all = ['truenas_create_zfs_snapshot', 'truenas_get_storage_health', 'truenas_get_topology_facts', 'truenas_list_alerts', 'truenas_list_datasets_and_snapshots', 'truenas_manage_scrub', 'truenas_manage_service'];
  assert.deepEqual((await (await client()).listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('truenas_')).sort(), all);
  const ro = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ro' } })).json().key;
  assert.deepEqual((await (await client(ro)).listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('truenas_')).sort(), ['truenas_get_storage_health', 'truenas_get_topology_facts', 'truenas_list_alerts', 'truenas_list_datasets_and_snapshots']);

  const c = await client();
  const h = out(await c.callTool({ name: 'truenas_get_storage_health', arguments: { instanceId: inst.id } }));
  assert.equal(h.pools[0].usedPct, 40); assert.equal(h.pools[0].scrub.state, 'FINISHED'); assert.equal(h.maxDiskTempC, 40); assert.equal(JSON.stringify(h).includes(KEY), false);
  const l = out(await c.callTool({ name: 'truenas_list_datasets_and_snapshots', arguments: { instanceId: inst.id } }));
  assert.equal(l.datasets.find((d) => d.id === 'tank/media').recentSnapshots, 1);
  const al = out(await c.callTool({ name: 'truenas_list_alerts', arguments: { instanceId: inst.id } }));
  assert.equal(al.count, 1); assert.equal(al.alerts[0].level, 'warning');

  const sn = out(await c.callTool({ name: 'truenas_create_zfs_snapshot', arguments: { instanceId: inst.id, dataset: 'tank', snapshotName: 'pre-upgrade', recursive: true } }));
  assert.equal(sn.id, 'tank@pre-upgrade'); assert.ok(world.snapshots.some((s) => s.id === 'tank@pre-upgrade'));
  const fails = async (args, name = 'truenas_create_zfs_snapshot') => (await c.callTool({ name, arguments: { instanceId: inst.id, ...args } }).catch((e) => ({ isError: true, e }))).isError === true;
  assert.equal(await fails({ dataset: 'tank', snapshotName: 'bad@name' }), true);
  assert.equal(await fails({ dataset: 'ghost', snapshotName: 'x' }), true);

  assert.equal(out(await c.callTool({ name: 'truenas_manage_service', arguments: { instanceId: inst.id, serviceName: 'nfs', action: 'start' } })).service, 'nfs');
  assert.equal(world.services.find((s) => s.service === 'nfs').state, 'RUNNING');
  assert.equal(await fails({ serviceName: 'ssh', action: 'stop' }, 'truenas_manage_service'), true);
  assert.equal(world.services.find((s) => s.service === 'ssh').state, 'RUNNING');
  assert.equal(await fails({ serviceName: 'ftp', action: 'start' }, 'truenas_manage_service'), true);
  await tick();
  assert.ok(repos.events._all.filter((e) => e.type === 'truenas.action').length >= 2);
  assert.equal(JSON.stringify(repos.events._all).includes(KEY), false);
});

test('MCP : scrub par nom de pool ; pool inconnu ou action invalide → aucun appel mutant ; audit', async () => {
  const { port, world, calls } = await fakeTn();
  const { mk, client, repos } = await setup();
  const inst = await mk('S', port);
  const c = await client();
  const call = (args) => c.callTool({ name: 'truenas_manage_scrub', arguments: { instanceId: inst.id, ...args } }).catch((e) => ({ isError: true, e }));
  const scrubs = () => calls.filter((x) => x.method === 'POST' && /scrub$/.test(x.path));

  const ghost = await call({ pool: 'ghost', action: 'start' });
  assert.equal(ghost.isError, true); assert.match(ghost.content[0].text, /NOT_FOUND/);
  assert.equal((await call({ pool: 'tank', action: 'pause-forever' })).isError, true);
  assert.deepEqual(scrubs(), []);

  const r = await call({ pool: 'tank', action: 'start' });
  assert.notEqual(r.isError, true, JSON.stringify(r));
  assert.equal(world.pools[0].scan.state, 'SCANNING');
  assert.notEqual((await call({ pool: 'tank', action: 'stop' })).isError, true);
  assert.deepEqual(scrubs().map((x) => [x.path, x.body]), [['pool/id/1/scrub', 'START'], ['pool/id/1/scrub', 'STOP']]);
  await tick();
  const audits = JSON.stringify(repos.events._all.filter((e) => e.type === 'truenas.action'));
  for (const s of ['mcp.pool.scrub', 'tank:start', 'tank:stop', 'NOT_FOUND']) assert.ok(audits.includes(s), s);
  assert.ok(!audits.includes(KEY));
});
