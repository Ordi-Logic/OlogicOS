// Module immich : validation, normalisation, client REST (x-api-key) et collecte face à un faux serveur Immich HTTP.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRestConnector } from './connectors/rest.js';
import * as V from '../../../modules-homelab/immich/backend/validate.js';
import * as P from '../../../modules-homelab/immich/backend/parse.js';
import * as A from '../../../modules-homelab/immich/backend/actions.js';
import { createClient, baseUrlOf } from '../../../modules-homelab/immich/backend/client.js';
import { collect } from '../../../modules-homelab/immich/backend/collect.js';
import { forget } from '../../../modules-homelab/immich/backend/state.js';
import manifest from '../../../modules-homelab/immich/module.json' with { type: 'json' };

const KEY = 'IMMICH-very-secret-api-key';
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

const world = () => ({
  down: false, usagePct: 40, failed: 0, calls: [],
});
async function fakeImmich(w = world()) {
  const s = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      w.calls.push({ method: req.method, path: url.pathname, key: req.headers['x-api-key'], body: body ? JSON.parse(body) : null });
      const send = (code, data) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(code === 204 ? '' : JSON.stringify(data)); };
      if (req.headers['x-api-key'] !== KEY) return send(401, { message: 'nope' });
      if (w.down) return send(500, { message: 'boom' });
      const m = `${req.method} ${url.pathname}`;
      if (m === 'GET /api/server/about') return send(200, { version: 'v1.130.0', nodejs: 'v22', ffmpeg: '7', licensed: false });
      if (m === 'GET /api/server/storage') return send(200, { diskSizeRaw: 1000, diskUseRaw: w.usagePct * 10, diskAvailableRaw: 1000 - w.usagePct * 10, diskUsagePercentage: w.usagePct, diskSize: 'secret-label' });
      if (m === 'GET /api/server/statistics') return send(200, { photos: 120, videos: 8, usage: 5000, usageByUser: [{ userId: U1, userName: 'alice', photos: 100, videos: 8, usage: 4000, quotaSizeInBytes: null }] });
      if (m === 'GET /api/jobs') return send(200, { thumbnailGeneration: { jobCounts: { active: 1, waiting: 4, failed: w.failed, delayed: 0, paused: 0 }, queueStatus: { isActive: true, isPaused: false } }, ocr: { jobCounts: {}, queueStatus: { isPaused: true } } });
      if (m === 'GET /api/albums') return send(200, [{ id: U1, albumName: 'Vacances', assetCount: 3, shared: true, owner: { name: 'alice' }, albumUsers: [{}] }]);
      if (m === `GET /api/albums/${U1}`) return send(200, { id: U1, albumName: 'Vacances', assetCount: 1, assets: [{ id: U2, type: 'IMAGE', originalFileName: 'a.jpg', originalPath: '/secret/disk/path' }] });
      if (m === 'POST /api/search/metadata') return send(200, { assets: { items: [{ id: U2, type: 'IMAGE', originalFileName: 'a.jpg', originalPath: '/secret' }] } });
      if (m === 'POST /api/albums') return send(201, { id: U1, albumName: 'Nouveau', assetCount: 0 });
      if (m === `PUT /api/jobs/thumbnailGeneration` || m === 'DELETE /api/assets' || m === `DELETE /api/albums/${U1}`) return send(204);
      return send(404, { message: 'nf' });
    });
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { s.closeAllConnections?.(); s.close(r); }));
  return { port: s.address().port, w };
}
const mkCtx = () => {
  const events = [];
  return { events, connectors: { rest: createRestConnector() }, events_: null, logger: {}, db: null, emitted: events, ctxEvents: { emit: (type, payload, opts) => events.push({ type, payload, opts }) } };
};
const ctxOf = () => { const c = mkCtx(); return { ...c, events: Object.assign(c.ctxEvents, { list: c.emitted }) }; };

test('validation : UUID, jobs, commandes, texte, URL de base', () => {
  assert.equal(V.uuid(U1.toUpperCase()), U1);
  for (const bad of ['../x', '1234', '', U1 + 'a', 12, 'http://evil']) assert.throws(() => V.uuid(bad), { code: 'invalid_input' }, String(bad));
  assert.throws(() => V.uuids([]), { code: 'invalid_input' });
  assert.deepEqual(V.uuids([U1, U1, U2]), [U1, U2]);
  assert.equal(V.jobName('ocr'), 'ocr'); assert.throws(() => V.jobName('../admin'), { code: 'invalid_input' });
  assert.throws(() => V.jobCommand('empty', V.SAFE_COMMANDS), { code: 'invalid_input' });
  assert.throws(() => V.text('a\nb'), { code: 'invalid_input' });
  assert.throws(() => V.password('short'), { code: 'invalid_input' });
  assert.throws(() => V.email('pas-un-email'), { code: 'invalid_input' });
  assert.equal(baseUrlOf({ baseUrl: 'http://10.0.0.1:2283' }), 'http://10.0.0.1:2283/');
  for (const bad of ['ftp://x', 'http://u:p@x', 'http://x/?a=1', 'nope', '']) assert.throws(() => baseUrlOf({ baseUrl: bad }), { code: 'invalid_target' }, bad);
});

test('normalisation : aucun chemin disque ni champ inattendu ne fuit', () => {
  const jobs = P.jobsOf({ a: { jobCounts: { active: 2, failed: 1 }, queueStatus: { isPaused: true } } });
  assert.deepEqual(jobs[0], { name: 'a', active: 2, waiting: 0, failed: 1, delayed: 0, paused: 0, isActive: false, isPaused: true });
  const assets = P.assetsOf({ assets: { items: [{ id: U1, type: 'IMAGE', originalFileName: 'a.jpg', originalPath: '/secret' }] } });
  assert.equal(JSON.stringify(assets).includes('secret'), false);
  assert.equal(P.storageOf({ diskUsagePercentage: 'x' }).usagePct, null);
});

test('manifeste : outils MCP qualifiés, noms préfixés, approvalSecrets sur create_user', () => {
  assert.ok(manifest.mcp.tools.length >= 20);
  for (const t of manifest.mcp.tools) {
    assert.match(t.name, /^immich_[a-z_]+$/);
    assert.ok(t.readOnly === true || typeof t.destructive === 'boolean', t.name);
    assert.equal('dangerous' in t, false);
  }
  const cu = manifest.mcp.tools.find((t) => t.name === 'immich_create_user');
  assert.deepEqual(cu.approvalSecrets.fields, ['password']);
  for (const n of ['immich_delete_assets', 'immich_delete_user', 'immich_delete_album', 'immich_delete_library', 'immich_empty_job']) assert.equal(manifest.mcp.tools.find((t) => t.name === n).destructive, true, n);
  assert.equal(manifest.copilot.recipes.length > 0, true);
});

test('client : envoie x-api-key, 401 → AUTH, clé masquée refusée', async () => {
  const { port, w } = await fakeImmich();
  const ctx = ctxOf();
  const api = createClient({ baseUrl: `http://127.0.0.1:${port}`, apiKey: KEY }, ctx);
  const about = await api.json('api/server/about');
  assert.equal(P.serverOf(about).version, 'v1.130.0');
  assert.equal(w.calls[0].key, KEY);
  const bad = createClient({ baseUrl: `http://127.0.0.1:${port}`, apiKey: 'wrong' }, ctx);
  await assert.rejects(() => bad.json('api/server/about'), { code: 'AUTH' });
  assert.throws(() => createClient({ baseUrl: `http://127.0.0.1:${port}`, apiKey: '********' }, ctx), { code: 'AUTH' });
});

test('actions : lectures, chemins validés, suppression sans force par défaut', async () => {
  const { port, w } = await fakeImmich();
  const api = createClient({ baseUrl: `http://127.0.0.1:${port}`, apiKey: KEY }, ctxOf());
  assert.equal((await A.albums(api))[0].name, 'Vacances');
  const alb = await A.album(api, U1);
  assert.equal(JSON.stringify(alb).includes('secret'), false);
  assert.equal((await A.search(api, { fileName: 'a' }))[0].fileName, 'a.jpg');
  await A.runJob(api, 'thumbnailGeneration', 'pause');
  assert.deepEqual(w.calls.at(-1).body, { command: 'pause', force: false });
  await assert.rejects(async () => A.runJob(api, 'thumbnailGeneration', 'empty', V.SAFE_COMMANDS), { code: 'invalid_input' });
  await assert.rejects(async () => A.album(api, '../../admin/users'), { code: 'invalid_input' });
  await A.deleteAssets(api, [U2]);
  assert.deepEqual(w.calls.at(-1).body, { ids: [U2], force: false });
  await A.deleteAssets(api, [U2], true);
  assert.equal(w.calls.at(-1).body.force, true);
  await assert.rejects(async () => A.deleteAssets(api, []), { code: 'invalid_input' });
});

test('collecte : snapshot, alertes sur transitions, cible injoignable = down sans exception', async () => {
  const { port, w } = await fakeImmich();
  const ctx = ctxOf();
  const instance = { id: 'i1', config: { baseUrl: `http://127.0.0.1:${port}`, apiKey: KEY, storageAlertThreshold: 80 } };
  cleanups.push(() => forget('i1'));
  let r = await collect(instance, ctx, { force: true });
  assert.equal(r.status, 'ok');
  assert.equal(ctx.events.list.some((e) => e.type === 'immich.storage.high'), false);
  w.usagePct = 85; w.failed = 2;
  r = await collect(instance, ctx, { force: true });
  const types = ctx.events.list.map((e) => e.type);
  assert.ok(types.includes('immich.storage.high')); assert.ok(types.includes('immich.jobs.failed'));
  r = await collect(instance, ctx, { force: true });
  assert.equal(ctx.events.list.filter((e) => e.type === 'immich.storage.high').length, 1); // pas de doublon
  w.down = true;
  assert.equal((await collect(instance, ctx, { force: true })).status, 'degraded');
  assert.equal((await collect(instance, ctx, { force: true })).status, 'down');
  assert.ok(ctx.events.list.some((e) => e.type === 'immich.server.offline'));
  w.down = false;
  await collect(instance, ctx, { force: true });
  assert.ok(ctx.events.list.some((e) => e.type === 'immich.server.recovered'));
  const all = JSON.stringify(ctx.events.list);
  assert.equal(all.includes(KEY), false);
});
