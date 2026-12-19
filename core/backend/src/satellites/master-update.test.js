import test from 'node:test';
import assert from 'node:assert/strict';
import { createSatelliteMasterUpdater, cloneSpec, findSatelliteContainers } from './master-update.js';
import { createSatellitesService } from './service.js';
import { createMemorySatellitesRepo } from '../repos/satellites.js';

const OLD = { Id: 'old1', Name: '/ologicos-satellite', Config: { Env: ['OLOGICOS_ROLE=satellite', 'OLOGICOS_MASTER_URL=https://m:3001', 'OLOGICOS_ENROLL_TOKEN=olenr_secret.x'], Labels: { a: 'b' }, Healthcheck: { Test: ['NONE'] } }, HostConfig: { Binds: ['ologicos_satellite_data:/data/ologicos'], RestartPolicy: { Name: 'unless-stopped' } } };

async function setup({ docker = {}, online = true, newVersion = '1.2.3', linked = true, containers } = {}) {
  const repo = createMemorySatellitesRepo();
  const service = createSatellitesService({ repo });
  const { satellite } = await service.create({ name: 'site-a' });
  const id = String(satellite._id);
  await service.touch(id, { version: '1.0.0', ...(linked ? { dockerHostId: 'd1' } : {}) });
  const calls = []; const events = [];
  let upgraded = false;
  const list = containers ?? [{ Id: 'old1', Names: ['/ologicos-satellite'], Labels: {} }];
  const client = {
    ping: async () => { if (docker.down) throw new Error('x'); },
    listContainers: async () => list,
    inspect: async () => OLD,
    pullImage: async (i) => calls.push(['pull', i]),
    buildImage: async (o) => { calls.push(['build', o.remote, o.tag]); if (docker.buildFail) throw new Error('b'); },
    stop: async (i) => { calls.push(['stop', i]); if (docker.stopFail) throw new Error('s'); },
    rename: async (i, n) => calls.push(['rename', i, n]),
    createContainer: async (spec) => { calls.push(['create', spec]); if (docker.createFail) throw new Error('c'); return { id: 'new1' }; },
    start: async (i) => { calls.push(['start', i]); if (i === 'new1') upgraded = true; },
    remove: async (i) => calls.push(['remove', i]),
  };
  const hub = { isOnline: () => online };
  // Le nouveau conteneur « se reconnecte » en publiant sa version dès qu'il est démarré.
  const sleep = async () => { if (upgraded) await service.touch(id, { version: newVersion }); };
  const u = createSatelliteMasterUpdater({ service, hub, bus: { emit: (e) => events.push(e) }, log: {}, sleep, pollMs: 0, reconnectTimeoutMs: 20,
    dockerFederation: { list: async () => [{ sourceInstanceId: 'd1' }], resolve: async () => ({ connectionType: 'tcp-proxy', host: '10.0.0.6', port: 2375, name: 'dk' }) },
    connectors: { docker: { client: () => client } } });
  return { u, id, repo, calls, events };
}
const done = async (repo, id) => { for (let i = 0; i < 100; i++) { const s = await repo.findById(id); if (s.lastUpdate && s.lastUpdate.status !== 'running') return s.lastUpdate; await new Promise((r) => setTimeout(r, 5)); } throw new Error('no end'); };

test('cloneSpec : copie env/volumes/redémarrage, retire le jeton d\'enrôlement', () => {
  const s = cloneSpec(OLD, { image: 'img:1', name: 'ologicos-satellite' });
  assert.equal(s.Image, 'img:1');
  assert.deepEqual(s.Env, ['OLOGICOS_ROLE=satellite', 'OLOGICOS_MASTER_URL=https://m:3001']);
  assert.deepEqual(s.HostConfig.Binds, ['ologicos_satellite_data:/data/ologicos']);
});

test('findSatelliteContainers : nom par défaut ou projet compose uniquement', () => {
  const l = [{ Id: '1', Names: ['/ologicos-satellite'] }, { Id: '2', Names: ['/x'], Labels: { 'com.docker.compose.project': 'ologicos-satellite', 'com.docker.compose.service': 'satellite' } }, { Id: '3', Names: ['/autre'], Labels: {} }];
  assert.deepEqual(findSatelliteContainers(l).map((c) => c.Id), ['1', '2']);
});

test('succès : build, remplacement, ancien supprimé, état completed', async () => {
  const { u, id, repo, calls, events } = await setup();
  assert.equal((await u.start(id, 'v1.2.3')).via, 'master');
  const r = await done(repo, id);
  assert.equal(r.status, 'completed');
  const names = calls.map((c) => c[0]);
  assert.deepEqual(names.filter((n) => n !== 'start'), ['build', 'stop', 'rename', 'create', 'remove']);
  assert.ok(names.indexOf('build') < names.indexOf('stop'), 'image prête avant de toucher à l\'ancien');
  assert.deepEqual(calls.at(-1), ['remove', 'old1']);
  assert.equal(events.at(-1).type, 'core.satellite.updated');
  assert.ok(!JSON.stringify([events, r]).includes('olenr_'));
});

test('échec du build : aucun arrêt de l\'ancien conteneur', async () => {
  const { u, id, repo, calls } = await setup({ docker: { buildFail: true } });
  await u.start(id, 'v1.2.3');
  const r = await done(repo, id);
  assert.equal(r.status, 'failed'); assert.equal(r.code, 'IMAGE_BUILD_FAILED');
  assert.ok(!calls.some((c) => c[0] === 'stop'));
});

test('création impossible : retour arrière (ancien renommé puis redémarré)', async () => {
  const { u, id, repo, calls, events } = await setup({ docker: { createFail: true } });
  await u.start(id, 'v1.2.3');
  const r = await done(repo, id);
  assert.equal(r.status, 'rolled_back'); assert.equal(r.code, 'REPLACE_FAILED');
  assert.deepEqual(calls.slice(-2), [['rename', 'old1', 'ologicos-satellite'], ['start', 'old1']]);
  assert.equal(events.at(-1).type, 'core.satellite.update_failed');
});

test('pas de reconnexion en version cible : retour arrière et nouveau conteneur supprimé', async () => {
  const { u, id, repo, calls } = await setup({ newVersion: '1.0.0' });
  await u.start(id, 'v1.2.3');
  const r = await done(repo, id);
  assert.equal(r.status, 'rolled_back'); assert.equal(r.code, 'RECONNECT_TIMEOUT');
  assert.ok(calls.some((c) => c[0] === 'remove' && c[1] === 'new1'));
  assert.deepEqual(calls.at(-1), ['start', 'old1']);
});

test('refus : non lié (MANUAL_REQUIRED), tag invalide, conteneur introuvable ou ambigu, hôte injoignable', async () => {
  const a = await setup({ linked: false });
  await assert.rejects(() => a.u.start(a.id, 'v1.2.3'), { code: 'MANUAL_REQUIRED' });
  const b = await setup();
  await assert.rejects(() => b.u.start(b.id, 'latest; rm'), { code: 'TAG_INVALID' });
  const c = await setup({ containers: [] });
  await c.u.start(c.id, 'v1.2.3'); assert.equal((await done(c.repo, c.id)).code, 'CONTAINER_NOT_FOUND');
  const d = await setup({ containers: [{ Id: '1', Names: ['/ologicos-satellite'] }, { Id: '2', Names: ['/y'], Labels: { 'com.docker.compose.project': 'ologicos-satellite', 'com.docker.compose.service': 'satellite' } }] });
  await d.u.start(d.id, 'v1.2.3'); assert.equal((await done(d.repo, d.id)).code, 'AMBIGUOUS_CONTAINER');
  const e = await setup({ docker: { down: true } });
  await e.u.start(e.id, 'v1.2.3'); assert.equal((await done(e.repo, e.id)).code, 'DOCKER_UNREACHABLE');
});
