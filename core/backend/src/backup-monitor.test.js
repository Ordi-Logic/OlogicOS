// Module backup-monitor : normalisation PBS/PVE/TrueNAS (fixtures), algorithme RPO, événements, ingestion, client REST,
// validation, collecte complète face à un faux connecteur REST, routes (fausse ctx), i18n et absence de couleurs en dur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as C from '../../../modules-pro/backup-monitor/backend/collectors.js';
import { classify, summarize } from '../../../modules-pro/backup-monitor/backend/rpo.js';
import { buildSnapshot, diffEvents, collect } from '../../../modules-pro/backup-monitor/backend/collect.js';
import { createClient, baseUrlOf } from '../../../modules-pro/backup-monitor/backend/client.js';
import * as V from '../../../modules-pro/backup-monitor/backend/validate.js';
import * as I from '../../../modules-pro/backup-monitor/backend/ingest.js';
import * as A from '../../../modules-pro/backup-monitor/backend/actions.js';
import { createRoutes } from '../../../modules-pro/backup-monitor/backend/routes.js';
import * as M from '../../../modules-pro/backup-monitor/backend/mcp.js';
import { stateOf, forget } from '../../../modules-pro/backup-monitor/backend/state.js';

const ROOT = new URL('../../../modules-pro/backup-monitor/', import.meta.url).pathname;
const H = 3_600_000;
const NOW = Date.parse('2026-12-13T12:00:00Z');
const sec = (ms) => Math.floor(ms / 1000);
const upid = (type, id, startSec, node = 'pbs') => `UPID:${node}:00000A1B:0000C2D3:00000001:${startSec.toString(16).toUpperCase().padStart(8, '0')}:${type}:${String(id).replace(/:/g, '\\x3a').replace(/\//g, '\\x2f')}:root@pam!ologicos:`;

// ── RPO ─────────────────────────────────────────────────────────────────────────────────────────
test('rpo : frontière exacte, échec puis succès, jamais sauvegardé, vérification', () => {
  const ok = { lastSuccessAt: new Date(NOW - 26 * H).toISOString(), lastRunAt: new Date(NOW - 26 * H).toISOString(), lastRunStatus: 'ok', verifyState: 'ok' };
  assert.equal(classify(ok, NOW, 26).state, 'healthy'); // exactement 26 h : pas encore dépassé
  assert.equal(classify({ ...ok, lastSuccessAt: new Date(NOW - 26 * H - 1000).toISOString() }, NOW, 26).state, 'stale');
  assert.equal(classify({ ...ok, lastSuccessAt: null, lastRunStatus: null }, NOW, 26).reason, 'never');
  const failedAfter = { ...ok, lastSuccessAt: new Date(NOW - 5 * H).toISOString(), lastRunAt: new Date(NOW - 1 * H).toISOString(), lastRunStatus: 'failed' };
  assert.equal(classify(failedAfter, NOW, 26).state, 'failed');
  assert.equal(classify({ ...failedAfter, lastRunAt: new Date(NOW - 6 * H).toISOString() }, NOW, 26).state, 'healthy'); // succès plus récent que l'échec
  assert.equal(classify({ ...ok, lastSuccessAt: new Date(NOW - H).toISOString(), verifyState: 'none' }, NOW, 26).state, 'warning');
  assert.equal(classify({ ...ok, lastSuccessAt: new Date(NOW - H).toISOString(), verifyState: 'failed' }, NOW, 26).reason, 'verify_failed');
  assert.equal(classify({ ...ok, lastSuccessAt: new Date(NOW - H).toISOString(), verifyState: 'na', lastRunStatus: 'ok' }, NOW, 26).state, 'healthy');
  assert.deepEqual(summarize([{ state: 'healthy' }, { state: 'stale' }, { state: 'failed' }, { state: 'warning' }]), { total: 4, healthy: 1, warning: 1, stale: 1, failed: 1, protected: 2 });
});

// ── PBS ─────────────────────────────────────────────────────────────────────────────────────────
const pbsGroups = [{ 'backup-type': 'vm', 'backup-id': '100', 'backup-count': 3, 'last-backup': sec(NOW - 2 * H) }, { 'backup-type': 'ct', 'backup-id': '102', 'backup-count': 1, 'last-backup': sec(NOW - 40 * H) }];
const pbsSnaps = [
  { 'backup-type': 'vm', 'backup-id': '100', 'backup-time': sec(NOW - 2 * H), size: 5000, verification: { state: 'ok', upid: upid('verify_snapshot', 'x', sec(NOW - H)) } },
  { 'backup-type': 'vm', 'backup-id': '100', 'backup-time': sec(NOW - 26 * H), size: 4000 },
  { 'backup-type': 'ct', 'backup-id': '102', 'backup-time': sec(NOW - 40 * H), size: 900 },
];
const pbsTasks = [
  { upid: upid('backup', 'main:vm/100', sec(NOW - 2 * H)), worker_type: 'backup', worker_id: 'main:vm/100', starttime: sec(NOW - 2 * H), endtime: sec(NOW - 2 * H) + 60, status: 'OK' },
  { upid: upid('backup', 'main:ct/102', sec(NOW - H)), worker_type: 'backup', worker_id: 'main:ct/102', starttime: sec(NOW - H), endtime: sec(NOW - H) + 10, status: 'job failed: no space left' },
  { upid: upid('garbage_collection', 'main', sec(NOW - 3 * H)), worker_type: 'garbage_collection', worker_id: 'main', starttime: sec(NOW - 3 * H), endtime: sec(NOW - 3 * H) + 30, status: 'WARNINGS: 2' },
  { upid: upid('verificationjob', 'main', sec(NOW - 9 * H)), worker_type: 'verificationjob', worker_id: 'main', starttime: sec(NOW - 9 * H) },
  { upid: upid('syncjob', 'x', 1), worker_type: 'syncjob', worker_id: 'x', starttime: 1, endtime: 2, status: 'OK' },
];

test('pbs : datastores, facteur de déduplication calculé, tâches normalisées', () => {
  const ds = C.normDatastoreUsage([{ store: 'main', total: 1000, used: 860, avail: 140 }]);
  assert.equal(ds[0].usedPct, 86);
  assert.equal(C.normGcStatus({ 'gc-status': { 'disk-bytes': 100, 'index-data-bytes': 1420 } }).dedupFactor, 14.2);
  assert.equal(C.normGcStatus({}).dedupFactor, null);
  const jobs = C.normPbsTasks(pbsTasks);
  assert.equal(jobs.length, 4); // syncjob ignoré
  assert.deepEqual(jobs.map((j) => j.status), ['ok', 'failed', 'warning', 'running']);
  assert.equal(jobs[1].error, 'job failed: no space left');
  assert.equal(jobs[0].assetId, 'vm/100');
  assert.equal(jobs[0].durationSec, 60);
});

test('pbs : assets (points, vérification, échec postérieur au dernier snapshot)', () => {
  const jobs = C.normPbsTasks(pbsTasks);
  const assets = C.normPbsAssets('main', pbsGroups, pbsSnaps, jobs);
  const vm = assets.find((a) => a.assetId === 'vm/100'); const ct = assets.find((a) => a.assetId === 'ct/102');
  assert.equal(vm.verifyState, 'ok'); assert.equal(vm.restorePoints, 3);
  assert.equal(ct.lastRunStatus, 'failed');
  const snap = buildSnapshot({ data: { assets, jobs, datastores: ds1(), unavailable: [], extra: {} }, prev: null, now: NOW, maxAgeH: 26 });
  assert.equal(snap.assets.find((a) => a.assetId === 'ct/102').state, 'failed');
  assert.equal(snap.assets.find((a) => a.assetId === 'vm/100').state, 'healthy');
  assert.equal(snap.status, 'degraded');
  assert.equal(snap.datastores[0].alert, true);
});
const ds1 = () => C.normDatastoreUsage([{ store: 'main', total: 1000, used: 860, avail: 140 }]);

test('pbs : un snapshot dont la vérification a échoué ne compte pas comme point sain', () => {
  const a = C.normPbsAssets('main', [], [{ 'backup-type': 'vm', 'backup-id': '9', 'backup-time': sec(NOW - H), verification: { state: 'failed' } }])[0];
  assert.equal(a.lastSuccessAt, null);
  assert.equal(a.verifyState, 'failed');
});

// ── PVE ─────────────────────────────────────────────────────────────────────────────────────────
test('pve : invités sans point de sauvegarde → stale « never » ; contenu fusionné', () => {
  const guests = C.normPveGuests([{ type: 'qemu', vmid: 101, name: 'web', node: 'pve1' }, { type: 'lxc', vmid: 102, name: 'dns', node: 'pve1' }, { type: 'qemu', vmid: 9000, name: 'tpl', node: 'pve1', template: 1 }, { type: 'node', node: 'pve1' }]);
  assert.equal(guests.length, 2);
  const content = C.normPveContent([{ vmid: 101, ctime: sec(NOW - 3 * H), size: 10, verification: { state: 'ok' } }, { vmid: 101, ctime: sec(NOW - 50 * H), size: 9 }]);
  const assets = C.buildPveAssets(guests, content, [], [{ vmid: 102 }]);
  const snap = buildSnapshot({ data: { assets, jobs: [], datastores: [], unavailable: [], extra: {} }, prev: null, now: NOW, maxAgeH: 26 });
  assert.equal(snap.assets.find((a) => a.assetId === '101').state, 'healthy');
  const dns = snap.assets.find((a) => a.assetId === '102');
  assert.equal(dns.state, 'stale'); assert.equal(dns.reason, 'never'); assert.equal(dns.unprotected, true);
  assert.equal(content.get(101).count, 2);
});

test('pve : tâches vzdump (OK / WARNINGS / erreur)', () => {
  const t = C.normPveTasks([
    { upid: 'UPID:pve1:1:1:1:1:vzdump:101:root@pam:', type: 'vzdump', id: '101', starttime: 100, endtime: 160, status: 'OK', node: 'pve1' },
    { upid: 'UPID:pve1:1:1:2:2:vzdump::root@pam:', type: 'vzdump', id: '', starttime: 200, endtime: 260, status: 'job errors', node: 'pve1' },
    { upid: 'UPID:pve1:1:1:3:3:qmstart:101:root@pam:', type: 'qmstart', starttime: 1 },
  ], 'pve1');
  assert.deepEqual(t.map((x) => x.status), ['ok', 'failed']);
  assert.equal(t[1].assetId, null);
});

// ── TrueNAS ─────────────────────────────────────────────────────────────────────────────────────
test('truenas : réplication et cloudsync, tâches désactivées ignorées, en cours = pas de verdict', () => {
  const rep = C.normTnTasks('replication', [
    { id: 1, name: 'tank→offsite', enabled: true, state: { state: 'FINISHED', datetime: { $date: NOW - 2 * H } } },
    { id: 2, name: 'old', enabled: false, state: { state: 'ERROR' } },
    { id: 3, name: 'broken', enabled: true, state: { state: 'ERROR', error: 'ssh timeout', datetime: { $date: NOW - H } } },
    { id: 4, name: 'running', enabled: true, state: { state: 'RUNNING' } },
  ]);
  assert.equal(rep.assets.length, 3);
  assert.equal(rep.assets[0].lastSuccessAt, new Date(NOW - 2 * H).toISOString());
  assert.equal(rep.assets[1].lastRunStatus, 'failed');
  assert.equal(rep.assets[2].lastRunStatus, null);
  assert.equal(rep.jobs.find((j) => j.status === 'failed').error, 'ssh timeout');
  const cs = C.normTnTasks('cloudsync', [{ id: 7, description: 'S3', enabled: true, job: { state: 'SUCCESS', time_finished: { $date: NOW - H } } }]);
  assert.equal(cs.assets[0].assetId, 'cloudsync:7');
});

// ── Événements ──────────────────────────────────────────────────────────────────────────────────
const mkSnap = (states, usedPct = 50, jobs = []) => ({
  maxBackupAgeHours: 26, jobs, assets: Object.entries(states).map(([assetId, state]) => ({ assetId, name: assetId, state, reason: null, rpoAgeH: 30 })),
  datastores: [{ store: 'main', usedPct, alert: usedPct >= 85 }],
});
const newSt = () => ({ prevStates: null, seenJobs: null, activeStores: new Set() });

test('événements : amorçage silencieux, puis transitions uniquement (stale, recovered, usage, job-failed)', () => {
  const out = []; const emit = (type, payload, sev) => out.push({ type, payload, sev });
  const st = newSt();
  diffEvents(mkSnap({ a: 'stale', b: 'healthy' }, 90, [{ jobId: 'j0', status: 'failed', kind: 'backup' }]), st, emit);
  assert.equal(out.length, 0);
  diffEvents(mkSnap({ a: 'stale', b: 'stale' }, 90, [{ jobId: 'j0', status: 'failed', kind: 'backup' }, { jobId: 'j1', status: 'failed', kind: 'verify', error: 'secret-ish' }]), st, emit);
  assert.deepEqual(out.map((e) => e.type), ['backup-monitor.sla-stale', 'backup-monitor.job-failed']);
  assert.equal(out[0].payload.assetId, 'b');
  assert.ok(!JSON.stringify(out).includes('secret-ish')); // le message d'erreur ne part jamais dans un événement
  out.length = 0;
  diffEvents(mkSnap({ a: 'healthy', b: 'stale' }, 70, [{ jobId: 'j1', status: 'failed', kind: 'verify' }]), st, emit);
  assert.deepEqual(out.map((e) => e.type).sort(), ['backup-monitor.datastore-recovered', 'backup-monitor.sla-recovered']);
  out.length = 0;
  diffEvents(mkSnap({ a: 'healthy', b: 'stale' }, 96), st, emit);
  assert.equal(out[0].type, 'backup-monitor.datastore-high-usage'); assert.equal(out[0].sev, 'critical');
  out.length = 0;
  diffEvents(mkSnap({ a: 'healthy', b: 'stale' }, 96), st, emit);
  assert.equal(out.length, 0); // pas de doublon
});

test('hystérésis : un datastore à 83 % reste en alerte une fois levée', () => {
  const data = { assets: [], jobs: [], datastores: [{ store: 'main', usedPct: 83 }], unavailable: [], extra: {} };
  assert.equal(buildSnapshot({ data, prev: null, now: NOW, maxAgeH: 26 }).datastores[0].alert, false);
  assert.equal(buildSnapshot({ data, prev: null, now: NOW, maxAgeH: 26, activeStores: new Set(['main']) }).datastores[0].alert, true);
});

// ── Client REST ─────────────────────────────────────────────────────────────────────────────────
const fakeRest = (handler) => ({ connectors: { rest: { calls: [], async request(o) { this.calls.push(o); return handler(o); } } } });

test('client : en-têtes d\'authentification par fournisseur et URL de base', async () => {
  const mk = (cfg, h = () => ({ status: 200, body: { data: [] } })) => { const ctx = fakeRest(h); return [createClient({ ignoreSslErrors: true, ...cfg }, ctx), ctx]; };
  const [pbs, c1] = mk({ providerType: 'pbs', baseUrl: 'https://10.0.0.5:8007/', apiTokenId: 'ologicos@pbs!monitor', apiTokenSecret: 'abcdef12-3456' });
  await pbs.get('version');
  assert.equal(c1.connectors.rest.calls[0].auth.value, 'PBSAPIToken=ologicos@pbs!monitor:abcdef12-3456');
  assert.equal(c1.connectors.rest.calls[0].baseUrl, 'https://10.0.0.5:8007/api2/json/');
  const [pve, c2] = mk({ providerType: 'pve-backup', baseUrl: 'https://pve:8006/api2/json', apiTokenId: 'root@pam!ologicos', apiTokenSecret: 'abcdef12-3456' });
  await pve.get('cluster/backup');
  assert.equal(c2.connectors.rest.calls[0].auth.value, 'PVEAPIToken=root@pam!ologicos=abcdef12-3456');
  const [tn, c3] = mk({ providerType: 'truenas-sync', baseUrl: 'http://nas/api/v2.0', apiTokenSecret: 'k' }, () => ({ status: 200, body: [{ id: 1 }] }));
  assert.deepEqual(await tn.get('replication'), [{ id: 1 }]);
  assert.deepEqual(c3.connectors.rest.calls[0].auth, { type: 'bearer', token: 'k' });
  assert.equal(c3.connectors.rest.calls[0].baseUrl, 'http://nas/api/v2.0/');
});

test('client : codes d\'erreur, jamais de message brut ; cibles invalides refusées', async () => {
  const cfg = { providerType: 'pbs', baseUrl: 'https://h:8007', apiTokenId: 'a@b!c', apiTokenSecret: 'abcdef12-3456' };
  const code = async (h) => createClient(cfg, fakeRest(h)).get('x').then(() => 'ok', (e) => e.code);
  assert.equal(await code(() => ({ status: 401 })), 'AUTH');
  assert.equal(await code(() => ({ status: 403 })), 'FORBIDDEN');
  assert.equal(await code(() => ({ status: 500 })), 'http_500');
  assert.equal(await code(() => { throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1 token=abc'), { code: 'CONNECT' }); }), 'CONNECT');
  assert.equal(await code(() => ({ status: 200, body: 'html' })), 'PROTOCOL');
  for (const baseUrl of ['ftp://h', 'https://user:pw@h', 'https://h?x=1', 'nope', '']) assert.throws(() => baseUrlOf({ providerType: 'pbs', baseUrl }), /invalid_target/);
  assert.throws(() => createClient({ ...cfg, apiTokenId: 'bad id' }, fakeRest(() => ({}))), /invalid_token/);
  assert.throws(() => createClient({ ...cfg, apiTokenSecret: undefined }, fakeRest(() => ({}))), /AUTH/);
});

// ── Validation & actions ────────────────────────────────────────────────────────────────────────
test('validation : store, groupe, upid, config conditionnelle', () => {
  for (const bad of ['', '../x', 'a b', 'a/b', 'x'.repeat(65), 5, null]) assert.throws(() => V.checkStore(bad));
  assert.equal(V.checkStore('main-1'), 'main-1');
  assert.throws(() => V.checkVerifyTarget({ store: 'm', backupType: 'vm' })); // type sans id
  assert.deepEqual(V.checkVerifyTarget({ store: 'm', backupType: 'ct', backupId: '102' }), { store: 'm', backupType: 'ct', backupId: '102' });
  assert.throws(() => V.checkBackupType('lxc'));
  assert.throws(() => V.checkUpid('UPID:../etc'));
  assert.equal(V.checkConfig({ providerType: 'webhook-push' }), null);
  assert.equal(V.checkConfig({ providerType: 'pbs' }), 'invalid_target');
  assert.equal(V.checkConfig({ providerType: 'pbs', baseUrl: 'https://h', apiTokenSecret: 's', apiTokenId: 'bad' }), 'invalid_token');
  assert.equal(V.checkConfig({ providerType: 'truenas-sync', baseUrl: 'https://h', apiTokenSecret: 's' }), null);
  assert.equal(V.checkConfig({ providerType: 'nope' }), 'invalid_provider');
});

test('actions : verify / gc PBS (chemin et corps), trigger PVE par nœud, refus selon le fournisseur', async () => {
  const calls = []; const api = { post: async (p, b) => { calls.push([p, b]); return 'UPID:pbs:1:1:1:1:verify:x:root@pam:'; }, get: async () => [] };
  const r = await A.pbsVerify(api, { providerType: 'pbs' }, { store: 'main', backupType: 'vm', backupId: '100' });
  assert.equal(r.upid.startsWith('UPID:'), true);
  assert.deepEqual(calls[0], ['admin/datastore/main/verify', { 'backup-type': 'vm', 'backup-id': '100', 'ignore-verified': false }]);
  await A.pbsGc(api, { providerType: 'pbs' }, 'main');
  assert.equal(calls[1][0], 'admin/datastore/main/gc');
  await assert.rejects(A.pbsGc(api, { providerType: 'pve-backup' }, 'main'), /unsupported_provider/);
  await assert.rejects(A.pbsVerify(api, { providerType: 'pbs' }, { store: '../x' }), /invalid_input/);

  const posts = [];
  const pve = {
    get: async (p) => (p === 'cluster/backup' ? [{ id: 'backup-1', vmid: '101,102', storage: 'pbs', mode: 'snapshot', compress: 'zstd' }]
      : [{ type: 'node', node: 'pve1', status: 'online' }, { type: 'node', node: 'pve2', status: 'online' }, { type: 'qemu', vmid: 101, node: 'pve1' }, { type: 'qemu', vmid: 102, node: 'pve2' }]),
    post: async (p, b) => { posts.push([p, b]); return `UPID:${p.replace(/\//g, '-')}:`; },
  };
  const t = await A.trigger(pve, { providerType: 'pve-backup' }, { jobId: 'backup-1' });
  assert.equal(t.upids.length, 2);
  assert.deepEqual(posts.map((x) => [x[0], x[1].vmid]), [['nodes/pve1/vzdump', '101'], ['nodes/pve2/vzdump', '102']]);
  assert.equal(posts[0][1].storage, 'pbs');
  await assert.rejects(A.trigger(pve, { providerType: 'pve-backup' }, { jobId: 'nope' }), /NOT_FOUND/);
  const tp = []; await A.trigger({ post: async (p, b) => { tp.push([p, b]); return 12; } }, { providerType: 'truenas-sync' }, { kind: 'cloudsync', taskId: 7 });
  assert.equal(tp[0][0], 'cloudsync/id/7/sync');
  await assert.rejects(A.trigger(pve, { providerType: 'pbs' }, {}), /unsupported_provider/);
});

// ── Ingestion ───────────────────────────────────────────────────────────────────────────────────
test('ingestion : jeton Bearer en temps constant, masque refusé, payload borné', () => {
  assert.equal(I.tokenOk({ apiTokenSecret: 'tok-123' }, 'Bearer tok-123'), true);
  assert.equal(I.tokenOk({ apiTokenSecret: 'tok-123' }, 'Bearer tok-124'), false);
  assert.equal(I.tokenOk({ apiTokenSecret: 'tok-123' }, 'tok-123'), false);
  assert.equal(I.tokenOk({ apiTokenSecret: '********' }, 'Bearer ********'), false);
  assert.equal(I.tokenOk({}, 'Bearer x'), false);
  const r = I.toRecord({ assetId: 'srv-01', status: 'failed', errorMessage: 'x'.repeat(5000), assetType: 'weird' }, NOW);
  assert.equal(r.error.length, 2000); assert.equal(r.assetType, 'other'); assert.equal(r.name, 'srv-01');
  assert.throws(() => I.toRecord({ assetId: 'srv', status: 'success', timestamp: new Date(NOW + 3_600_000).toISOString() }, NOW), /invalid_input/);
  assert.throws(() => I.toRecord({ assetId: '../x', status: 'success' }, NOW), /invalid_input/);
  assert.throws(() => I.toRecord({ assetId: 'ok', status: 'success', timestamp: 'garbage' }, NOW), /invalid_input/);
  assert.notEqual(I.newToken(), I.newToken());
});

// ── Collecte complète + routes + MCP face à un faux environnement ─────────────────────────────────────────────────────
function memDb() {
  const cols = new Map();
  const match = (d, f) => Object.entries(f).every(([k, v]) => (v && typeof v === 'object' && '$gte' in v ? d[k] >= v.$gte : d[k] === v));
  const collection = (iid, name) => {
    const rows = cols.get(name) ?? cols.set(name, []).get(name);
    const mine = (f = {}) => rows.filter((d) => d.instanceId === iid && match(d, f));
    return {
      find: (f, o) => ({ toArray: async () => { let r = mine(f); if (o?.sort) { const [[k, dir]] = Object.entries(o.sort); r = [...r].sort((a, b) => (a[k] > b[k] ? 1 : -1) * dir); } return r.slice(0, o?.limit ?? 1e9).map((x) => ({ ...x })); } }),
      findOne: async (f) => mine(f)[0] ?? null,
      insertOne: async (d) => { rows.push({ ...d, instanceId: iid }); },
      insertMany: async (ds) => { for (const d of ds) rows.push({ ...d, instanceId: iid }); },
      updateOne: async (f, u, o) => { const d = mine(f)[0]; if (d) Object.assign(d, u.$set); else if (o?.upsert) rows.push({ ...f, ...u.$set, instanceId: iid }); },
      deleteOne: async (f) => { const d = mine(f)[0]; if (d) rows.splice(rows.indexOf(d), 1); return { deletedCount: d ? 1 : 0 }; },
      deleteMany: async () => ({}),
    };
  };
  return { forInstance: (iid) => ({ collection: (n) => collection(iid, n) }) };
}
function makeCtx(handler, instances = {}) {
  const events = []; const routes = {};
  const reg = (m) => (path, opts, fn) => { routes[`${m} ${path}`] = { opts: fn ? opts : {}, fn: fn ?? opts }; };
  const ctx = {
    moduleId: 'backup-monitor', db: memDb(), logger: { warn() {} }, ...fakeRest(handler),
    events: { emit: (type, payload, o) => events.push({ type, payload, ...o }) },
    router: { get: reg('GET'), post: reg('POST'), delete: reg('DELETE'), requireRole: (...r) => ({ roles: r }) },
    getInstance: async (id) => { if (!instances[id]) throw Object.assign(new Error('not_found'), { statusCode: 404 }); return instances[id]; },
  };
  return { ctx, events, routes };
}
const PBS_CFG = { providerType: 'pbs', baseUrl: 'https://pbs:8007', apiTokenId: 'ologicos@pbs!monitor', apiTokenSecret: 'abcdef12-3456', maxBackupAgeHours: 26, pollingIntervalSec: 30 };
const pbsHandler = (o) => {
  const d = (data) => ({ status: 200, body: { data } });
  if (o.path === 'status/datastore-usage') return d([{ store: 'main', total: 1000, used: 700, avail: 300 }]);
  if (o.path === 'admin/datastore/main/status') return d({ 'gc-status': { 'disk-bytes': 100, 'index-data-bytes': 1420, upid: upid('garbage_collection', 'main', sec(NOW - 5 * H)) } });
  if (o.path === 'admin/datastore/main/groups') return d(pbsGroups);
  if (o.path === 'admin/datastore/main/snapshots') return d(pbsSnaps);
  if (o.path === 'nodes/localhost/tasks') return d(pbsTasks);
  if (o.path.endsWith('/log')) return d([{ n: 1, t: 'line one\u0007' }, { n: 2, t: 'TASK ERROR: boom' }]);
  if (o.path === 'admin/datastore/main/verify' || o.path === 'admin/datastore/main/gc') return d('UPID:pbs:1:1:1:1:verify:main:root@pam:');
  return { status: 404 };
};

test('collecte PBS complète : snapshot, dédup, persistance, puis panne = résultat down (sans exception)', async (t) => {
  const realNow = Date.now; Date.now = () => NOW; t.after(() => { Date.now = realNow; });
  const inst = { id: 'i1', name: 'PBS', enabled: true, config: PBS_CFG };
  forget('i1');
  const { ctx, events } = makeCtx(pbsHandler, { i1: inst });
  const r = await collect(inst, ctx, { force: true });
  assert.equal(r.status, 'degraded');
  const s = stateOf('i1').snapshot;
  assert.equal(s.datastores[0].dedupFactor, 14.2);
  assert.equal(s.summary.total, 2); assert.equal(s.summary.failed, 1);
  assert.equal(events.filter((e) => e.type !== 'backup-monitor.metrics').length, 0); // 1er passage : pas d'alerte
  const raw = JSON.stringify([s, events]);
  assert.ok(!raw.includes('abcdef12-3456')); // aucun secret dans le snapshot ni les événements
  // restart : un nouveau processus relit l'état persisté
  const st = stateOf('i1'); st.snapshot = null; st.prevStates = null;
  assert.equal((await M.getComplianceSummary({}, { ...ctx, instance: inst })).nonCompliant.length, 1);
  // panne : 1er échec = degraded, 2e = down, puis recovered
  const down = makeCtx(() => { throw Object.assign(new Error('x'), { code: 'CONNECT' }); }, { i1: inst });
  down.ctx.db = ctx.db;
  assert.equal((await collect(inst, down.ctx, { force: true })).status, 'degraded');
  assert.equal((await collect(inst, down.ctx, { force: true })).status, 'down');
  assert.ok(down.events.some((e) => e.type === 'backup-monitor.down'));
  const back = await collect(inst, { ...ctx, events: { emit: (type, p, o) => events.push({ type, p, ...o }) } }, { force: true });
  assert.equal(back.status, 'degraded');
  assert.ok(events.some((e) => e.type === 'backup-monitor.recovered'));
});

test('MCP : conformité, recherche d\'actif, échecs récents, déclenchement (audit)', async (t) => {
  const realNow = Date.now; Date.now = () => NOW; t.after(() => { Date.now = realNow; });
  const inst = { id: 'i2', name: 'PBS2', enabled: true, config: PBS_CFG };
  forget('i2');
  const { ctx, events } = makeCtx(pbsHandler, { i2: inst });
  const c = { ...ctx, instance: inst };
  const sum = await M.getComplianceSummary({}, c);
  assert.equal(sum.nonCompliant[0].assetId, 'ct/102');
  assert.equal(sum.datastores[0].availB, 300);
  assert.equal((await M.checkAssetStatus({ assetQuery: '100' }, c)).assets[0].assetId, 'vm/100');
  assert.equal((await M.checkAssetStatus({ assetQuery: 'nothing' }, c)).matches, 0);
  await assert.rejects(M.checkAssetStatus({ assetQuery: '' }, c), /invalid_input/);
  const f = await M.listRecentFailures({ days: 7 }, c);
  assert.equal(f.failures.length, 1); assert.match(f.failures[0].error, /no space/);
  const v = await M.triggerVerification({ store: 'main', backupType: 'ct', backupId: '102' }, c);
  assert.ok(v.upid);
  assert.ok(events.some((e) => e.type === 'backup-monitor.action' && e.payload.action === 'mcp.verify'));
  await assert.rejects(M.triggerVerification({ store: '../x' }, c), /invalid_input/);
});

test('routes : ingestion (404 uniforme, 202, idempotence), test-connection (secret non renvoyé), journal', async (t) => {
  const realNow = Date.now; Date.now = () => NOW; t.after(() => { Date.now = realNow; });
  const push = { id: 'p1', name: 'Carbonite', enabled: true, config: { providerType: 'webhook-push', apiTokenSecret: 'push-token-1', maxBackupAgeHours: 26 } };
  const pbs = { id: 'i3', name: 'PBS', enabled: true, config: PBS_CFG };
  forget('p1');
  const { ctx, events, routes } = makeCtx(pbsHandler, { p1: push, i3: pbs });
  await createRoutes(ctx);
  const reply = () => ({ code(c) { this.status = c; return this; }, send(b) { this.body = b; return this; } });
  const ingest = async (id, auth, body) => { const rep = reply(); await routes['POST /ingest/:instanceId'].fn({ params: { instanceId: id }, headers: { authorization: auth }, body }, rep); return rep; };
  assert.equal(routes['POST /ingest/:instanceId'].opts.bodyLimit, 65_536);
  assert.equal((await ingest('unknown', 'Bearer push-token-1', { assetId: 'a', status: 'success' })).status, 404);
  assert.equal((await ingest('p1', 'Bearer wrong', { assetId: 'a', status: 'success' })).status, 404);
  assert.equal((await ingest('i3', 'Bearer abcdef12-3456', { assetId: 'a', status: 'success' })).status, 404); // mauvais type
  const ok = await ingest('p1', 'Bearer push-token-1', { assetId: 'srv-01', assetName: 'SRV-01', assetType: 'host', status: 'success', sizeBytes: 10, durationSec: 5, timestamp: new Date(NOW - H).toISOString() });
  assert.equal(ok.status, 202); assert.equal(ok.body.state, 'healthy');
  assert.equal((await ingest('p1', 'Bearer push-token-1', { assetId: 'srv-01', status: 'success', timestamp: new Date(NOW - H).toISOString() })).status, 202);
  const fail = await ingest('p1', 'Bearer push-token-1', { assetId: 'srv-02', status: 'failed', errorMessage: 'disk full' });
  assert.equal(fail.status, 202);
  assert.equal((await ingest('p1', 'Bearer push-token-1', { assetId: '../x', status: 'success' })).status, 400);
  assert.ok(events.some((e) => e.type === 'backup-monitor.job-failed' && !JSON.stringify(e).includes('disk full')));
  await collect(push, ctx, { force: true });
  const s = stateOf('p1').snapshot;
  assert.equal(s.summary.total, 2); assert.equal(s.assets.find((a) => a.assetId === 'srv-02').state, 'failed');
  assert.equal(s.jobs.filter((j) => j.assetId === 'srv-01').length, 1); // même timestamp : pas de doublon

  const tc = routes['POST /test-connection'];
  assert.deepEqual(tc.opts.preHandler.roles, ['admin']);
  const pushTest = await tc.fn({ body: { providerType: 'webhook-push', instanceId: 'p1' } });
  assert.equal(pushTest.ingestPath, '/api/modules/backup-monitor/ingest/p1');
  assert.ok(!JSON.stringify(pushTest).includes('push-token-1'));
  const bad = await tc.fn({ body: { providerType: 'pbs', instanceId: 'i3', baseUrl: 'https://attacker:8007', apiTokenId: '********', apiTokenSecret: '********' } });
  assert.equal(bad.error, 'secret_required'); // le secret stocké ne part pas vers une autre cible
  assert.equal(ctx.connectors.rest.calls.filter((c) => String(c.baseUrl).includes('attacker')).length, 0);
  const good = await tc.fn({ body: { providerType: 'pbs', instanceId: 'i3', baseUrl: 'https://pbs:8007', apiTokenId: '********', apiTokenSecret: '********' } });
  assert.equal(good.ok, false); // version : 404 dans le faux PBS, donc erreur en code
  assert.equal(good.error, 'NOT_FOUND');

  const verify = routes['POST /:instanceId/verify'];
  assert.deepEqual(verify.opts.preHandler.roles, ['admin', 'operator']);
  const vr = await verify.fn({ params: { instanceId: 'i3' }, body: { store: 'main' }, currentUser: { id: 'u1' } });
  assert.equal(vr.ok, true);
  await assert.rejects(verify.fn({ params: { instanceId: 'nope' }, body: { store: 'main' } }), (e) => e.statusCode === 404);
  await assert.rejects(verify.fn({ params: { instanceId: 'i3' }, body: { store: '../x' } }), (e) => e.statusCode === 400);
  await assert.rejects(routes['POST /:instanceId/trigger'].fn({ params: { instanceId: 'i3' }, body: { jobId: 'x' } }), (e) => e.statusCode === 400); // PBS : pas de trigger
  const log = await routes['GET /instances/:id/jobs/log'].fn({ params: { id: 'i3' }, query: { upid: upid('backup', 'main:ct/102', 5) } });
  assert.deepEqual(log.lines, ['line one', 'TASK ERROR: boom']); // caractères de contrôle retirés
  await assert.rejects(routes['GET /instances/:id/jobs/log'].fn({ params: { id: 'i3' }, query: { upid: 'UPID:../..' } }), (e) => e.statusCode === 400);
});

// ── Manifeste, i18n, couleurs ───────────────────────────────────────────────────────────────────
test('manifeste : valide contre le schéma, outils MCP nommés et typés, événements traduits', () => {
  const m = JSON.parse(readFileSync(`${ROOT}module.json`, 'utf8'));
  const schema = JSON.parse(readFileSync(new URL('../../shared/schemas/module.schema.json', import.meta.url), 'utf8'));
  for (const k of schema.required) assert.ok(k in m, k);
  for (const k of Object.keys(m)) assert.ok(k in schema.properties, `clé inconnue ${k}`);
  assert.match(m.id, new RegExp(schema.properties.id.pattern));
  assert.equal(m.singleton, undefined);
  for (const f of m.instanceConfig.schema) for (const k of Object.keys(f)) assert.ok(k in schema.properties.instanceConfig.properties.schema.items.properties, k);
  assert.equal(m.instanceConfig.schema.find((f) => f.key === 'apiTokenSecret').encrypted, true);
  for (const t of m.mcp.tools) {
    assert.match(t.name, /^backup_monitor_/);
    assert.ok(t.readOnly === true || t.destructive === true, t.name);
    assert.equal(typeof M[t.handler], 'function');
    assert.equal(t.dangerous, undefined);
  }
  assert.ok(!m.mcp.tools.some((t) => t.name.endsWith('list_instances')));
  const fr = JSON.parse(readFileSync(`${ROOT}locales/fr.json`, 'utf8'));
  for (const e of m.events) assert.ok(fr.events[e.replace('backup-monitor.', '')], e);
  for (const c of m.collections) assert.match(c.name, /^[a-z][a-z0-9_]{0,40}$/);
  assert.deepEqual(m.publicRoutes, [{ method: 'POST', path: '/ingest/:instanceId' }]);
});

test('i18n : fr et en ont exactement les mêmes clés ; toutes les clés t(...) statiques existent', () => {
  const keys = (o, p = '') => Object.entries(o).flatMap(([a, b]) => (typeof b === 'object' ? keys(b, `${p}${a}.`) : [`${p}${a}`]));
  const fr = JSON.parse(readFileSync(`${ROOT}locales/fr.json`, 'utf8')); const en = JSON.parse(readFileSync(`${ROOT}locales/en.json`, 'utf8'));
  assert.deepEqual(keys(fr).sort(), keys(en).sort());
  const have = new Set(keys(fr));
  const files = walk(`${ROOT}ui`).filter((f) => /\.tsx?$/.test(f));
  for (const f of files) for (const [, k] of readFileSync(f, 'utf8').matchAll(/\bt\('([A-Za-z][\w.-]*)'/g)) assert.ok(have.has(k), `${f}: clé manquante ${k}`);
});

function walk(d) { return readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; }); }

test('thèmes : aucune couleur hexadécimale en dur dans l\'UI', () => {
  for (const f of walk(`${ROOT}ui`)) assert.doesNotMatch(readFileSync(f, 'utf8'), /#[0-9a-fA-F]{3,8}\b(?![\w-])/, f);
});

test('isolation : le module n\'importe ni driver brut ni le cœur', () => {
  for (const f of walk(ROOT).filter((x) => /\.(js|tsx?)$/.test(x))) {
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /from '(ssh2|net-snmp|mongodb|mssql|undici|mysql2|pg)'/, f);
    assert.doesNotMatch(src, /from '[./]*\/?(core|\.\.\/\.\.\/core)/, f);
    if (f.includes('/ui/') && !f.endsWith('.test.tsx')) for (const [, spec] of src.matchAll(/from '([^']+)'/g)) assert.ok(/^(react|react-i18next|i18next|@ologicos\/sdk|\.\.?\/)/.test(spec), `${f}: ${spec}`);
  }
});
