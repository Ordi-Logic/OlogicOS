// Module docker-manager : validation, regroupement Compose, métriques, alertes (transitions), routes (RBAC, confirmations,
// masquage), flux de logs privés et MCP face à un faux connecteur `docker` (aucun démon requis).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import * as V from '../../../modules/docker-manager/backend/validate.js';
import * as S from '../../../modules/docker-manager/backend/stacks.js';
import * as AL from '../../../modules/docker-manager/backend/alerts.js';
import * as M from '../../../modules/docker-manager/backend/mcp.js';
import { registerLogStreams } from '../../../modules/docker-manager/backend/logs.js';
import { stateOf } from '../../../modules/docker-manager/backend/state.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const KEY = '-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET-KEY-MATERIAL\n-----END OPENSSH PRIVATE KEY-----';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────
const raw = (id, name, o = {}) => ({ Id: id.padEnd(64, '0'), Names: [`/${name}`], Image: o.image ?? 'nginx:1.25', ImageID: o.imageId ?? 'sha256:img1', State: o.state ?? 'running', Status: o.status ?? 'Up 4 days',
  Created: 1_700_000_000, Labels: o.labels ?? {}, Ports: o.ports ?? [], NetworkSettings: { Networks: { bridge: { IPAddress: '172.17.0.2', Gateway: '172.17.0.1' } } }, Mounts: o.mounts ?? [] });
const CONTAINERS = [
  raw('aaa', 'web', { labels: { 'com.docker.compose.project': 'shop', 'com.docker.compose.service': 'web' }, ports: [{ IP: '0.0.0.0', PublicPort: 8080, PrivatePort: 80, Type: 'tcp' }, { IP: '::', PublicPort: 8080, PrivatePort: 80, Type: 'tcp' }] }),
  raw('bbb', 'db', { image: 'postgres:16', imageId: 'sha256:img2', status: 'Up 2 hours (unhealthy)', labels: { 'com.docker.compose.project': 'shop', 'com.docker.compose.service': 'db' }, mounts: [{ Type: 'volume', Name: 'pgdata', Destination: '/var/lib/postgresql/data', RW: true }] }),
  raw('ccc', 'old', { state: 'exited', status: 'Exited (0) 3 days ago', image: 'busybox' }),
];
const STATS = { cpu_stats: { cpu_usage: { total_usage: 200_000_000 }, system_cpu_usage: 2_000_000_000, online_cpus: 4 }, precpu_stats: { cpu_usage: { total_usage: 100_000_000 }, system_cpu_usage: 1_000_000_000 },
  memory_stats: { usage: 300 * 1048576, limit: 1024 * 1048576, stats: { inactive_file: 100 * 1048576 } }, networks: { eth0: { rx_bytes: 10, tx_bytes: 20 } },
  blkio_stats: { io_service_bytes_recursive: [{ op: 'Read', value: 5 }, { op: 'Write', value: 7 }] } };
const INSPECT = (id) => ({ Id: id.padEnd(64, '0'), Name: '/web', Created: '2026-01-01T00:00:00Z', RestartCount: 0, Config: { Image: 'nginx:1.25', Env: ['PATH=/usr/bin', 'DB_PASSWORD=hunter2', 'API_TOKEN=abc', 'URL=postgres://u:p4ss@db/x', 'MODE=prod'], Labels: { a: 'b' }, Tty: false },
  State: { Status: 'running', StartedAt: '2026-01-01T00:00:00Z', ExitCode: 0, Health: { Status: id.startsWith('bbb') ? 'unhealthy' : 'healthy', FailingStreak: 0, Log: [] } }, HostConfig: { RestartPolicy: { Name: 'always', MaximumRetryCount: 0 } },
  Mounts: [{ Type: 'bind', Source: '/srv/x', Destination: '/x', RW: false }], NetworkSettings: { Networks: { bridge: { IPAddress: '172.17.0.2' } }, Ports: { '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8080' }] } } });

function fakeConnector(o = {}) {
  const w = { calls: [], targets: [], down: false, logsLines: [{ stream: 'stdout', text: '2026-01-01T00:00:00.1Z hello' }, { stream: 'stderr', text: '2026-01-01T00:00:01Z ERROR boom' }], follow: [], ...o };
  const client = (target) => {
    w.targets.push(target);
    const need = () => { if (w.down) throw Object.assign(new Error('x'), { code: 'CONNECT' }); };
    const rec = (n) => async (id, opts) => { need(); w.calls.push([n, id, opts]); return { ok: true, notModified: false }; };
    return {
      ping: async () => { need(); return true; }, info: async () => ({ ServerVersion: '27.0.1', NCPU: 4, MemTotal: 8e9, OperatingSystem: 'Debian 12', OSType: 'linux', Architecture: 'x86_64', Driver: 'overlay2', KernelVersion: '6.1', Name: 'h' }),
      version: async () => ({ Version: '27.0.1', ApiVersion: '1.47' }), listContainers: async () => CONTAINERS,
      listImages: async () => [{ Id: 'sha256:img1', RepoTags: ['nginx:1.25'], Size: 100, Created: 1 }, { Id: 'sha256:img2', RepoTags: ['postgres:16'], Size: 200, Created: 1 }, { Id: 'sha256:dang', RepoTags: null, Size: 50, Created: 1 }, { Id: 'sha256:unused', RepoTags: ['alpine:3'], Size: 7, Created: 1 }],
      listVolumes: async () => ({ Volumes: [{ Name: 'pgdata', Driver: 'local' }, { Name: 'orphan', Driver: 'local' }] }),
      listNetworks: async () => [{ Id: 'n1'.padEnd(12, '0'), Name: 'bridge', Driver: 'bridge', Scope: 'local', IPAM: { Config: [{ Subnet: '172.17.0.0/16' }] } }, { Id: 'n2'.padEnd(12, '0'), Name: 'shop_default', Driver: 'bridge', Scope: 'local', IPAM: { Config: [{ Subnet: '172.18.0.0/16' }] } }],
      inspect: async (id) => { need(); return INSPECT(id); }, stats: async () => STATS,
      df: async () => ({ Volumes: [{ Name: 'orphan', UsageData: { Size: 1000, RefCount: 0 } }] }),
      start: rec('start'), stop: rec('stop'), restart: rec('restart'), pause: rec('pause'), unpause: rec('unpause'),
      remove: rec('remove'), removeImage: rec('removeImage'), removeVolume: rec('removeVolume'),
      pruneImages: async (a) => { w.calls.push(['pruneImages', a]); return { ImagesDeleted: [{}, {}], SpaceReclaimed: 57 }; }, pruneVolumes: async () => ({ VolumesDeleted: ['orphan'], SpaceReclaimed: 1000 }), pruneNetworks: async () => ({ NetworksDeleted: ['x'] }),
      logs: async () => ({ lines: w.logsLines, truncated: false }),
      inspectImage: async (ref) => { w.calls.push(['inspectImage', ref]); return {}; },
      pullImage: async (ref, o) => { w.calls.push(['pullImage', ref]); o?.onProgress?.({ id: 'l1', status: 'Downloading', current: 50, total: 100 }); return { ok: true }; },
      createContainer: async (spec) => { w.calls.push(['createContainer', spec]); return { id: `new${w.calls.length}`.padEnd(12, '0') }; },
      createNetwork: async (spec) => { w.calls.push(['createNetwork', spec]); return { id: 'net' }; },
      createVolume: async (spec) => { w.calls.push(['createVolume', spec]); return {}; },
      followLogs: async (id, opts) => { const h = { opts, closed: false, close() { h.closed = true; } }; w.follow.push(h); return h; },
    };
  };
  return { client, hostKey: async () => ({ sha256: 'SHA256:abc', sha256Hex: 'ab' }), close() {}, w };
}

// ── Pure : validation, stacks, métriques, alertes ───────────────────────────────────────────
test('normConfig : modes, bornes, secrets masqués ignorés', () => {
  assert.throws(() => V.normConfig({ connectionType: 'ssh', host: 'h', username: 'u', authType: 'privateKey', privateKey: V.MASK }), { code: 'invalid_auth' });
  assert.throws(() => V.normConfig({ connectionType: 'ssh', host: 'bad host', username: 'u', privateKey: 'k' }), { code: 'invalid_target' });
  assert.throws(() => V.normConfig({ connectionType: 'tcp-proxy' }), { code: 'invalid_target' });
  const s = V.normConfig({ connectionType: 'ssh', host: '10.0.0.5', username: 'root', privateKey: 'k', pollingIntervalSec: 1 });
  assert.equal(s.port, 22); assert.equal(s.pollingIntervalSec, 5); assert.equal(s.password, undefined);
  const t = V.normConfig({ connectionType: 'tcp-proxy', host: 'proxy', tlsEnabled: true, tlsKey: 'K' });
  assert.equal(t.port, 2376); assert.equal(V.normConfig({ connectionType: 'tcp-proxy', host: 'proxy' }).port, 2375);
  assert.equal(V.normConfig({ connectionType: 'local-socket' }).socketPath, '/var/run/docker.sock');
  assert.equal(V.targetOf({ connectionType: 'ssh', host: 'h', username: 'u', privateKey: 'KEY' }).privateKey, 'KEY');
});

test('références conteneur / stack / image : liste blanche', () => {
  for (const ok of ['web', 'a1b2c3', 'my_app-1.2']) assert.ok(V.isContainerRef(ok), ok);
  for (const bad of ['', '-x', '../etc', 'a b', 'a;rm', '$(x)', 'x'.repeat(200), null]) assert.ok(!V.isContainerRef(bad), String(bad));
  assert.throws(() => V.containerRef('a/b'), { code: 'invalid_container' });
  assert.ok(V.isStackName('shop') && !V.isStackName('a/b'));
});

test('envList : masque PASSWORD/SECRET/TOKEN/KEY et URL à identifiants, sauf reveal', () => {
  const env = ['PATH=/bin', 'DB_PASSWORD=x', 'api_token=y', 'AWS_SECRET_ACCESS_KEY=z', 'URL=postgres://u:p@h/db', 'MODE=prod'];
  const m = V.envList(env);
  assert.deepEqual(m.map((e) => e.value), ['/bin', V.MASK, V.MASK, V.MASK, V.MASK, 'prod']);
  assert.equal(V.envList(env, true)[1].value, 'x');
});

test('stacks : regroupement Compose, santé, ports dédupliqués, comptes', () => {
  const cs = CONTAINERS.map(S.containerBrief);
  const g = S.groupStacks(cs);
  assert.deepEqual(g.map((x) => [x.name, x.total, x.running, x.unhealthy]), [['shop', 2, 2, 1], ['', 1, 0, 0]]);
  assert.deepEqual(g[0].services, ['db', 'web']);
  assert.deepEqual(cs[0].ports, [{ ip: '0.0.0.0', hostPort: 8080, containerPort: 80, proto: 'tcp' }, { ip: '::', hostPort: 8080, containerPort: 80, proto: 'tcp' }]);
  assert.equal(cs[1].health, 'unhealthy'); assert.equal(S.healthFromStatus('Up 1m (health: starting)'), 'starting');
  assert.deepEqual(S.splitImage('registry:5000/app:2'), { image: 'registry:5000/app', tag: '2' });
  assert.equal(S.countStates(cs).unhealthy, 1);
});

test('métriques : CPU %, mémoire hors cache, réseau, blkio', () => {
  assert.equal(S.cpuPercent(STATS), 40); // (100M/1G) × 4 cœurs
  assert.deepEqual(S.memStats(STATS), { used: 200 * 1048576, limit: 1024 * 1048576, pct: 19.5 });
  assert.deepEqual(S.netIo(STATS), { rx: 10, tx: 20 }); assert.deepEqual(S.blkIo(STATS), { read: 5, write: 7 });
  assert.equal(S.cpuPercent({}), null);
});

test('alertes : une transition = un événement ; crash-loop ; hôte offline/recovered', () => {
  const st = stateOf('alert-test');
  const snap = (over = {}) => ({ status: 'ok', containers: [{ id: 'x', shortId: 'x', name: 'web', stack: 's', health: 'none', state: 'running', restartCount: 0, ...over }] });
  assert.deepEqual(AL.onSuccess(st, snap(), 1000), []);
  assert.deepEqual(AL.onSuccess(st, snap({ health: 'unhealthy' }), 2000).map((e) => e.type), ['docker-manager.container-unhealthy']);
  assert.deepEqual(AL.onSuccess(st, snap({ health: 'unhealthy' }), 3000), []); // pas de répétition
  assert.deepEqual(AL.onSuccess(st, snap({ health: 'healthy' }), 4000).map((e) => e.type), ['docker-manager.container-recovered']);
  const e = AL.onSuccess(st, snap({ restartCount: 4 }), 5000);
  assert.deepEqual(e.map((x) => x.type), ['docker-manager.container-crash-loop']);
  assert.deepEqual(AL.onSuccess(st, snap({ restartCount: 4 }), 6000), []);
  assert.equal(AL.onSuccess(st, snap({ restartCount: 4 }), 5000 + AL.CRASH_WINDOW_MS + 10)[0]?.type, 'docker-manager.container-recovered');
  const st2 = stateOf('offline-test');
  assert.deepEqual(AL.onFailure(st2, 'CONNECT'), []); // 1er échec : pas d'alerte
  assert.deepEqual(AL.onFailure(st2, 'CONNECT').map((x) => x.type), ['docker-manager.host-offline']);
  assert.deepEqual(AL.onFailure(st2, 'CONNECT'), []);
  assert.deepEqual(AL.onSuccess(st2, snap(), 9).map((x) => x.type), ['docker-manager.host-recovered']);
});

// ── Serveur réel + faux connecteur ──────────────────────────────────────────────────────────
async function setup(o) {
  const dock = fakeConnector(o);
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'op@x.io', passwordHash: pw, role: 'operator' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, db: o?.db, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }), connectorOverrides: { docker: dock, ...(o?.rest ? { rest: o.rest } : {}) } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io');
  const mk = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'docker-manager', name: 'Docker-Prod', config: { instanceName: 'Docker-Prod', connectionType: 'ssh', host: '10.0.0.9', username: 'root', authType: 'privateKey', privateKey: KEY, password: 'SECRET-PW-1', passphrase: 'SECRET-PP-2' } } });
  assert.equal(mk.statusCode, 201, mk.body);
  const id = mk.json().id ?? mk.json()._id;
  const call = (method, path, headers, payload) => app.inject({ method, url: `/api/modules/docker-manager${path}`, headers, payload });
  return { dock, app, id, admin, op: await login('op@x.io'), viewer: await login('viewer@x.io'), call, url: `http://127.0.0.1:${app.server.address().port}` };
}

test('loader réel : manifeste chargé, outils MCP, secrets masqués et déchiffrés vers le connecteur seulement', async () => {
  const { app, admin, dock, id, call, url } = await setup();
  const m = (await app.inject({ url: '/api/modules', headers: admin })).json().find((x) => x.id === 'docker-manager');
  assert.equal(m?.status, 'loaded', m?.error);
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  const all = (await c.listTools()).tools.filter((t) => t.name.startsWith('docker_manager_'));
  const tools = all.filter((t) => !t.name.startsWith('docker_manager_swarm_'));
  const swarmTools = all.filter((t) => t.name.startsWith('docker_manager_swarm_'));
  assert.equal(swarmTools.length, 17);
  for (const t of swarmTools) assert.ok(t.annotations?.readOnlyHint === true || t.annotations?.destructiveHint === true, `${t.name} non qualifié`);
  assert.deepEqual(tools.map((t) => t.name).sort(), ['docker_manager_control_container', 'docker_manager_deploy_compose_stack', 'docker_manager_deploy_container', 'docker_manager_deploy_repository', 'docker_manager_estimate_prune', 'docker_manager_get_container_logs', 'docker_manager_get_host_summary', 'docker_manager_inspect_container', 'docker_manager_list_containers', 'docker_manager_list_repositories', 'docker_manager_prune', 'docker_manager_redeploy_repository']);
  assert.equal(tools.find((t) => t.name === 'docker_manager_control_container').annotations?.destructiveHint, true);
  const body = JSON.stringify((await app.inject({ url: '/api/instances', headers: admin })).json());
  for (const s of ['SECRET-KEY-MATERIAL', 'SECRET-PW-1', 'SECRET-PP-2']) assert.ok(!body.includes(s), `${s} fuité`);
  const sum = (await call('GET', `/${id}/summary`, admin)).json();
  assert.equal(sum.engine.version, '27.0.1'); assert.deepEqual([sum.counts.running, sum.counts.exited, sum.counts.unhealthy, sum.stackCount], [2, 1, 1, 1]);
  assert.equal(sum.usage.cpuPct, 80); // 2 conteneurs × 40 %
  assert.equal(dock.w.targets.at(-1).privateKey, KEY); // clé déchiffrée en mémoire, transmise au connecteur
  assert.ok(!JSON.stringify(sum).includes('SECRET-KEY-MATERIAL'));
});

test('snapshot : stacks, images inutilisées / dangling, volumes, réseaux', async () => {
  const { call, id, admin } = await setup();
  const s = (await call('GET', `/${id}/snapshot`, admin)).json();
  assert.deepEqual(s.stacks.map((x) => x.name), ['shop', '']);
  const byId = Object.fromEntries(s.images.map((i) => [i.id, i]));
  assert.equal(byId['sha256:dang'].dangling, true); assert.equal(byId['sha256:unused'].unused, true); assert.equal(byId['sha256:img1'].unused, false);
  assert.deepEqual(s.volumes.map((v) => [v.name, v.unused]), [['pgdata', false], ['orphan', true]]);
  assert.deepEqual(s.networks[1].subnets, ['172.18.0.0/16']);
  const web = s.containers.find((c) => c.name === 'web');
  assert.equal(web.cpuPct, 40); assert.equal(web.restartPolicy, 'always');
});

test('RBAC : viewer refusé en mutation et en lecture sensible ; 404 instance inconnue', async () => {
  const { call, id, viewer, op, dock } = await setup();
  assert.equal((await call('POST', `/${id}/containers/web/restart`, viewer)).statusCode, 403);
  assert.equal((await call('GET', `/${id}/containers/web/logs`, viewer)).statusCode, 403);
  assert.equal((await call('GET', `/${id}/containers/web/inspect`, viewer)).statusCode, 403);
  assert.equal((await call('GET', `/${id}/summary`, viewer)).statusCode, 200);
  assert.equal((await call('POST', '/unknown-id/containers/web/restart', op)).statusCode, 404);
  assert.equal((await call('POST', `/${id}/containers/..%2Fx/restart`, op)).statusCode, 400);
  assert.equal((await call('POST', `/${id}/containers/web/restart`, op)).statusCode, 200);
  assert.ok(dock.w.calls.some((c) => c[0] === 'restart' && c[1] === 'web'));
});

test('inspect : env masquée côté serveur ; reveal réservé admin', async () => {
  const { call, id, op, admin } = await setup();
  const r = (await call('GET', `/${id}/containers/web/inspect`, op)).json();
  const env = Object.fromEntries(r.env.map((e) => [e.key, e.value]));
  assert.deepEqual([env.DB_PASSWORD, env.API_TOKEN, env.URL, env.MODE], [V.MASK, V.MASK, V.MASK, 'prod']);
  const txt = JSON.stringify(r);
  for (const s of ['hunter2', 'p4ss', 'abc"']) assert.ok(!txt.includes(s), `${s} fuité dans le JSON brut`);
  assert.equal((await call('GET', `/${id}/containers/web/inspect?reveal=true`, op)).statusCode, 403);
  const rv = (await call('GET', `/${id}/containers/web/inspect?reveal=true`, admin)).json();
  assert.equal(rv.env.find((e) => e.key === 'DB_PASSWORD').value, 'hunter2');
});

test('suppression : nom exact requis ; options force / removeVolumes transmises', async () => {
  const { call, id, op, dock } = await setup();
  assert.equal((await call('POST', `/${id}/containers/web/remove`, op, { confirm: 'autre' })).statusCode, 400);
  assert.equal((await call('POST', `/${id}/containers/web/remove`, op, {})).statusCode, 400);
  assert.ok(!dock.w.calls.some((c) => c[0] === 'remove'));
  assert.equal((await call('POST', `/${id}/containers/web/remove`, op, { confirm: 'web', force: true, removeVolumes: true })).statusCode, 200);
  assert.deepEqual(dock.w.calls.find((c) => c[0] === 'remove').slice(1), ['web', { force: true, removeVolumes: true }]);
});

test('actions de stack : seulement les conteneurs de la stack, résultat par conteneur', async () => {
  const { call, id, op, dock } = await setup();
  const r = (await call('POST', `/${id}/stacks/shop/restart`, op)).json();
  assert.deepEqual(r.results.map((x) => [x.name, x.ok]).sort(), [['db', true], ['web', true]]);
  assert.deepEqual(dock.w.calls.filter((c) => c[0] === 'restart').length, 2);
  assert.equal((await call('POST', `/${id}/stacks/nope/restart`, op)).statusCode, 404);
});

test('prune : estimation par défaut, exécution seulement avec dryRun:false + confirm', async () => {
  const { call, id, op, dock } = await setup();
  const est = (await call('POST', `/${id}/prune/images`, op, {})).json();
  assert.deepEqual([est.count, est.reclaimableBytes], [1, 50]); // dangling seulement
  const all = (await call('POST', `/${id}/prune/images`, op, { all: true })).json();
  assert.deepEqual([all.count, all.reclaimableBytes], [2, 57]);
  assert.equal((await call('POST', `/${id}/prune/volumes`, op, {})).json().reclaimableBytes, 1000);
  assert.equal((await call('POST', `/${id}/prune/images`, op, { dryRun: false })).statusCode, 400);
  assert.ok(!dock.w.calls.some((c) => c[0] === 'pruneImages'));
  const done = (await call('POST', `/${id}/prune/images`, op, { dryRun: false, confirm: true })).json();
  assert.deepEqual([done.deleted, done.reclaimedBytes], [2, 57]);
  assert.equal((await call('POST', `/${id}/prune/bogus`, op, {})).statusCode, 400);
});

test('logs HTTP : lignes horodatées, téléchargement .log', async () => {
  const { call, id, op } = await setup();
  const r = (await call('GET', `/${id}/containers/web/logs?tail=50`, op)).json();
  assert.deepEqual(r.lines.map((l) => [l.stream, l.ts, l.text]), [['stdout', '2026-01-01T00:00:00.1Z', 'hello'], ['stderr', '2026-01-01T00:00:01Z', 'ERROR boom']]);
  const d = await call('GET', `/${id}/containers/web/logs?download=true`, op);
  assert.match(d.headers['content-disposition'], /web\.log/); assert.match(d.body, /\[stderr\] ERROR boom/);
});

test('test-connection : brouillon, secrets masqués réutilisés seulement si la cible est inchangée', async () => {
  const { call, id, op, dock } = await setup();
  const ok = (await call('POST', '/test-connection', op, { instanceId: id, connectionType: 'ssh', host: '10.0.0.9', username: 'root', privateKey: V.MASK })).json();
  assert.equal(ok.ok, true);
  assert.equal(dock.w.targets.at(-1).privateKey, KEY);
  const n = dock.w.targets.length;
  const moved = (await call('POST', '/test-connection', op, { instanceId: id, connectionType: 'ssh', host: '10.9.9.9', username: 'root', privateKey: V.MASK })).json();
  assert.deepEqual(moved, { ok: false, error: 'invalid_auth' }); // hôte modifié : la clé stockée n'est pas réutilisée, aucune connexion tentée
  assert.equal(dock.w.targets.length, n);
  assert.ok(!JSON.stringify(ok).includes('SECRET'));
  dock.w.down = true;
  assert.deepEqual((await call('POST', '/test-connection', op, { connectionType: 'tcp-proxy', host: 'p' })).json(), { ok: false, error: 'CONNECT' });
  assert.equal((await call('POST', '/host-key', op, { host: '10.0.0.9' })).json().sha256, 'SHA256:abc');
});

test('MCP : résumé, filtres, logs non fiables, inspect sans valeurs d\'env, contrôle audité', async () => {
  const { app, id, dock, admin } = await setup();
  const inst = { id, name: 'Docker-Prod', config: { connectionType: 'ssh', host: 'h', username: 'u', privateKey: 'k' } };
  const ctx = { instance: inst, connectors: { docker: dock }, db: null, logger: null, events: { emit() {} } };
  const sum = await M.getHostSummary({}, ctx);
  assert.deepEqual(sum.attention.map((c) => c.name).sort(), ['db', 'old']);
  assert.deepEqual(sum.stacks, [{ name: 'shop', running: 2, total: 2, unhealthy: 1 }]);
  assert.deepEqual((await M.listContainers({ stackName: 'shop' }, ctx)).containers.map((c) => c.name), ['web', 'db']);
  assert.deepEqual((await M.listContainers({ status: 'unhealthy' }, ctx)).containers.map((c) => c.name), ['db']);
  assert.equal((await M.listContainers({}, ctx)).containers[0].ports[0], '8080->80/tcp');
  const lg = await M.getContainerLogs({ containerIdOrName: 'web' }, ctx);
  assert.equal(lg.untrusted, true); assert.ok(lg.lines[1].includes('[stderr] ERROR boom'));
  const ins = await M.inspectContainer({ containerIdOrName: 'web' }, ctx);
  assert.deepEqual(ins.envKeys.sort(), ['MODE', 'PATH', 'URL']); assert.ok(!JSON.stringify(ins).includes('hunter2'));
  await assert.rejects(M.controlContainer({ containerIdOrName: 'web', action: 'rm' }, ctx), { message: 'invalid_action' });
  await assert.rejects(M.controlContainer({ containerIdOrName: '../x', action: 'stop' }, ctx), { message: 'invalid_container' });
  assert.deepEqual((await M.controlContainer({ containerIdOrName: 'web', action: 'stop' }, ctx)).ok, true);
  assert.ok(dock.w.calls.some((c) => c[0] === 'stop'));
  void app; void admin;
});

// ── Flux de logs privés ─────────────────────────────────────────────────────────────────────
function realtimeCtx(dock) {
  const handlers = new Map(); const disc = []; const emitted = [];
  const ctx = {
    connectors: { docker: dock }, getInstance: async (id) => { if (id !== 'i1') throw Object.assign(new Error('nf'), { code: 'NOT_FOUND', statusCode: 404 }); return { id, config: { connectionType: 'ssh', host: 'h', username: 'u', privateKey: 'k' } }; },
    realtime: { onClientMessage: (t, h) => handlers.set(t, h), onSocketDisconnect: (f) => disc.push(f), emitToUser: (u, t, p) => emitted.push({ u, t, p }) },
  };
  return { ctx, handlers, disc, emitted };
}

test('logs en direct : privé par utilisateur, rôles, plafond, fermeture à la déconnexion', async () => {
  const dock = fakeConnector();
  const { ctx, handlers, disc, emitted } = realtimeCtx(dock);
  const reg = registerLogStreams(ctx);
  const sub = handlers.get('docker-manager.logs-subscribe'); const unsub = handlers.get('docker-manager.logs-unsubscribe');
  const op = { id: 'u1', role: 'operator' };
  await assert.rejects(sub({ user: { id: 'u2', role: 'viewer' }, socketId: 's1' }, { instanceId: 'i1', containerId: 'web' }), { code: 'FORBIDDEN' });
  await assert.rejects(sub({ user: op, socketId: 's1' }, { instanceId: 'i1', containerId: '../x' }), { code: 'invalid_container' });
  await assert.rejects(sub({ user: op, socketId: 's1' }, { instanceId: 'autre', containerId: 'web' }), { code: 'NOT_FOUND' });
  const { streamId } = await sub({ user: op, socketId: 's1' }, { instanceId: 'i1', containerId: 'web', tail: 50 });
  assert.equal(dock.w.follow[0].opts.tail, 50);
  dock.w.follow[0].opts.onLines([{ stream: 'stdout', text: '2026-01-01T00:00:00Z hi' }]);
  assert.deepEqual(emitted.map((e) => [e.u, e.t, e.p.streamId, e.p.lines[0].text]), [['u1', 'docker-manager.log-line', streamId, 'hi']]);
  await sub({ user: op, socketId: 's1' }, { instanceId: 'i1', containerId: 'web' }); // ré-abonnement : l'ancien flux est fermé
  assert.equal(dock.w.follow[0].closed, true); assert.equal(reg.count(), 1);
  await sub({ user: op, socketId: 's1' }, { instanceId: 'i1', containerId: 'db' });
  await sub({ user: op, socketId: 's1' }, { instanceId: 'i1', containerId: 'old' });
  await assert.rejects(sub({ user: op, socketId: 's1' }, { instanceId: 'i1', containerId: 'x4' }), { code: 'too_many_streams' });
  await unsub({ socketId: 's1' }, { instanceId: 'i1', containerId: 'db' }); assert.equal(reg.count(), 2);
  disc[0]({ socketId: 's1' });
  assert.equal(reg.count(), 0); assert.ok(dock.w.follow.every((h) => h.closed));
});

// ── Déploiement ────────────────────────────────────────────────────────────────────────
import { parseCompose } from '../../../modules/docker-manager/backend/compose.js';

const YAML_OK = 'services:\n  db:\n    image: postgres:16\n    environment:\n      POSTGRES_PASSWORD: ${PW}\n    volumes:\n      - data:/var/lib/postgresql/data\n  app:\n    image: nginx:alpine\n    depends_on: [db]\n    ports:\n      - "8088:80"\nvolumes:\n  data:\n';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('compose : interpolation, ordre depends_on, refus des fonctions dangereuses', () => {
  const p = parseCompose(YAML_OK, { stackName: 'demo', vars: { PW: 's3cret' } });
  assert.deepEqual(p.services.map((s) => s.name), ['db', 'app']);
  assert.equal(p.services[0].env.POSTGRES_PASSWORD, 's3cret');
  assert.deepEqual(p.volumes.map((v) => v.name), ['demo_data']);
  const svc = (extra) => `services:\n  a:\n    image: x\n${extra}`;
  for (const [yaml, code] of [
    ['services:\n  a:\n    build: .\n', 'unsupported_feature'], [svc('    privileged: true\n'), 'unsupported_feature'],
    [svc('    volumes:\n      - /etc:/e\n'), 'bind_mount_forbidden'], [svc('    volumes:\n      - ../x:/e\n'), 'invalid_volume'],
    [svc('    network_mode: host\n'), 'host_network_forbidden'], [svc('    cap_add: [SYS_ADMIN]\n'), 'capability_forbidden'],
    ['version: "3"\n', 'missing_services'], ['services: [\n', 'yaml_syntax'], [svc('    environment:\n      K: ${REQ:?}\n'), 'missing_variable']]) {
    assert.throws(() => parseCompose(yaml, { stackName: 'demo' }), (e) => e.code === code, code);
  }
});

test('déploiement conteneur : RBAC, validation, séquence pull → create → start, audit sans secret', async () => {
  process.env.DEPLOY_VERIFY_MS = '0';
  const { call, id, op, viewer, dock } = await setup();
  const body = { name: 'redis1', image: 'redis:7', ports: [{ hostPort: 6379, containerPort: 6379 }], env: [{ key: 'REDIS_PASSWORD', value: 'TOPSECRET', isSecret: true }], networkMode: 'appnet' };
  assert.equal((await call('POST', `/${id}/containers/deploy`, viewer, body)).statusCode, 403);
  assert.equal((await call('POST', `/${id}/containers/deploy`, op, { ...body, image: 'bad image!' })).statusCode, 400);
  assert.equal((await call('POST', `/${id}/containers/deploy`, op, { ...body, volumes: [{ source: '/etc', target: '/x' }] })).statusCode, 400);
  assert.equal((await call('POST', `/${id}/containers/deploy`, op, body)).statusCode, 202);
  await wait(150);
  const names = dock.w.calls.map((c) => c[0]);
  assert.ok(names.indexOf('pullImage') < names.indexOf('createContainer') && names.indexOf('createContainer') < names.indexOf('start'), names.join());
  const spec = dock.w.calls.find((c) => c[0] === 'createContainer')[1];
  assert.equal(spec.Labels['ologicos.managed'], 'true'); assert.deepEqual(spec.Env, ['REDIS_PASSWORD=TOPSECRET']);
  assert.ok(dock.w.calls.some((c) => c[0] === 'createNetwork'));
});

test('stack : validation des ports, déploiement, secrets masqués en lecture', async () => {
  process.env.DEPLOY_VERIFY_MS = '0';
  const { call, id, op, viewer, dock } = await setup();
  const payload = { stackName: 'demo', composeYaml: YAML_OK, envVars: [{ key: 'PW', value: 'DB-PASSWORD-1', isSecret: true }] };
  assert.equal((await call('POST', `/${id}/stacks/validate`, viewer, payload)).statusCode, 403);
  const v = (await call('POST', `/${id}/stacks/validate`, op, payload)).json();
  assert.equal(v.ok, true); assert.deepEqual(v.ports.map((p) => p.hostPort), [8088]);
  const busy = (await call('POST', `/${id}/stacks/validate`, op, { ...payload, composeYaml: YAML_OK.replace('8088', '8080') })).json();
  assert.ok(busy.warnings.some((w) => w.code === 'port_in_use'));
  const bad = (await call('POST', `/${id}/stacks/validate`, op, { ...payload, composeYaml: 'nope: 1' })).json();
  assert.equal(bad.ok, false); assert.equal(bad.errors[0].code, 'missing_services');
  assert.equal((await call('POST', `/${id}/stacks/deploy`, op, payload)).statusCode, 202);
  await wait(200);
  const created = dock.w.calls.filter((c) => c[0] === 'createContainer').map((c) => c[1]);
  assert.deepEqual(created.map((s) => s.Labels['com.docker.compose.service']), ['db', 'app']);
  assert.ok(created[0].Env.includes('POSTGRES_PASSWORD=DB-PASSWORD-1'));
});

test('stacks-store : secrets chiffrés en base, masqués en lecture, déchiffrés pour le redéploiement', async () => {
  const { saveStack, loadStack } = await import('../../../modules/docker-manager/backend/stacks-store.js');
  const docs = new Map();
  const col = { updateOne: async (f, u) => { docs.set(f.stackName, { ...u.$set }); }, findOne: async (f) => docs.get(f.stackName) ?? null };
  const crypto = createCrypto({ masterKey: 'e'.repeat(64) });
  const ctx = { db: { forInstance: () => ({ collection: () => col }) }, crypto: { encrypt: (v, a) => crypto.encrypt(v, `docker-manager:${a}`), decrypt: (p, a) => crypto.decrypt(p, `docker-manager:${a}`) } };
  const inst = { id: 'i1' };
  await saveStack(ctx, inst, { stackName: 'demo', composeYaml: 'services: {}', env: [{ key: 'PW', value: 'DB-PASSWORD-1', isSecret: true }, { key: 'PORT', value: '80', isSecret: false }] });
  assert.ok(!JSON.stringify(docs.get('demo')).includes('DB-PASSWORD-1'));
  const masked = await loadStack(ctx, inst, 'demo');
  assert.deepEqual(masked.env.map((e) => e.value), ['********', '80']);
  assert.equal((await loadStack(ctx, inst, 'demo', { decrypt: true })).env[0].value, 'DB-PASSWORD-1');
});

test('MCP : prune — estimation sans effet, confirm obligatoire, kind en liste blanche', async () => {
  const { dock, url, id } = await setup();
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  const call = (name, args) => c.callTool({ name: `docker_manager_${name}`, arguments: { instanceId: id, ...args } }).catch((e) => ({ isError: true, e }));
  const json = (r) => { assert.notEqual(r.isError, true, JSON.stringify(r)); return JSON.parse(r.content[0].text); };
  const pruned = () => dock.w.calls.filter((x) => x[0].startsWith('prune'));

  const dangling = json(await call('estimate_prune', { kind: 'images' }));
  assert.deepEqual([dangling.count, dangling.reclaimableBytes], [1, 50]);
  assert.equal(json(await call('estimate_prune', { kind: 'images', all: true })).count, 2);
  assert.deepEqual(json(await call('estimate_prune', { kind: 'volumes' })).items, [{ id: 'orphan', size: 1000 }]);

  assert.equal((await call('prune', { kind: 'images' })).isError, true);
  assert.equal((await call('prune', { kind: 'images', confirm: false })).isError, true);
  assert.equal((await call('prune', { kind: 'containers', confirm: true })).isError, true);
  assert.deepEqual(pruned(), []);

  assert.deepEqual(json(await call('prune', { kind: 'images', all: true, confirm: true })), { instanceId: id, kind: 'images', deleted: 2, reclaimedBytes: 57 });
  assert.deepEqual(pruned(), [['pruneImages', { all: true }]]);
});

test('MCP : prune sans confirm refusé par le handler lui-même (hors validation de schéma) et audité', async () => {
  const events = [];
  const ctx = { instance: { id: 'prune-guard', config: {} }, events: { emit: (type, payload) => events.push({ type, payload }) }, db: null };
  await assert.rejects(M.prune({ kind: 'volumes' }, ctx), { message: 'confirmation_required' });
  assert.deepEqual(events.map((e) => [e.payload.action, e.payload.result]), [['prune.volumes', 'confirmation_required']]);
});

// ── Modification d'un conteneur existant ────────────────────────────────────────────────────
const RC = await import('../../../modules/docker-manager/backend/recreate.js');
const OLD_ID = 'ddd'.padEnd(64, '0');
function editWorld({ host = {}, config = {}, mounts, running = true, fail = {}, newRunning = true, labels = {} } = {}) {
  const calls = [];
  const old = {
    Id: OLD_ID, Name: '/app', Image: 'sha256:oldimg', State: { Running: running, Status: running ? 'running' : 'exited' },
    Config: { Image: 'app:1', Env: ['PATH=/usr/bin', 'DB_PASSWORD=hunter2', 'MODE=prod'], Cmd: ['serve'], User: 'app', Labels: { keep: 'yes', vendor: 'img', ...labels }, Hostname: OLD_ID.slice(0, 12), ...config },
    HostConfig: { NetworkMode: 'front', RestartPolicy: { Name: 'always', MaximumRetryCount: 0 }, PortBindings: { '80/tcp': [{ HostIp: '', HostPort: '9090' }], '53/udp': [{ HostIp: '', HostPort: '' }] }, Binds: ['appdata:/data:rw,z'], CapDrop: ['NET_RAW'], ...host },
    Mounts: mounts ?? [{ Type: 'volume', Name: 'appdata', Destination: '/data', RW: true }, { Type: 'volume', Name: 'anon123', Destination: '/cache', RW: true }],
    NetworkSettings: { Networks: { back: { Aliases: ['db-client'] }, front: { Aliases: ['app', OLD_ID.slice(0, 12)] } } },
  };
  const op = (name, ret = { ok: true }) => async (...a) => { calls.push([name, ...a]); if (fail[name]?.(...a)) throw Object.assign(new Error('x'), { code: 'PROTOCOL' }); return ret; };
  const client = () => ({
    ping: async () => true, info: async () => ({}), version: async () => ({}), df: async () => ({}), stats: async () => STATS,
    listContainers: async () => [raw('ddd', 'app', { ports: [{ IP: '0.0.0.0', PublicPort: 9090, PrivatePort: 80, Type: 'tcp' }] }), raw('eee', 'other', { ports: [{ IP: '0.0.0.0', PublicPort: 7000, PrivatePort: 70, Type: 'tcp' }] }), ...(fail.dependents ? [{ ...raw('fff', 'sidecar'), HostConfig: { NetworkMode: `container:${OLD_ID}` } }] : [])],
    listImages: async () => [], listVolumes: async () => ({ Volumes: [] }), listNetworks: async () => [],
    inspect: async (id) => (id.startsWith('new') ? { State: { Running: newRunning, Status: newRunning ? 'running' : 'exited' } } : structuredClone(old)),
    inspectImage: async () => ({ Config: { Env: ['PATH=/usr/bin'], Cmd: ['serve'], Labels: { vendor: 'img' } } }),
    pullImage: op('pullImage'), stop: op('stop'), start: op('start'), remove: op('remove'), rename: op('rename'),
    createContainer: op('createContainer', { id: 'newcontainer' }), createNetwork: op('createNetwork'), connectNetwork: op('connectNetwork'),
  });
  const inst = { id: `edit-${Math.random()}`, config: { connectionType: 'ssh', host: 'h', username: 'u', privateKey: 'k' } };
  const ctx = { connectors: { docker: { client } }, db: null, events: { emit() {} }, logger: null };
  const steps = []; const rep = { steps, step: (phase) => steps.push(phase), layer() {}, resetLayers() {}, log() {} };
  const get = () => RC.editableConfig(ctx, inst, 'app', { role: 'operator' });
  const run = async (patch = {}, role = 'operator') => {
    const c = await RC.editableConfig(ctx, inst, 'app', { role: 'admin' });
    const spec = { name: c.name, image: c.image, pullPolicy: 'if-not-present', restartPolicy: c.restartPolicy, networkMode: c.networkMode, ports: c.ports.map(({ hostIp, ...p }) => p), volumes: c.volumes, env: c.env, ...patch };
    return RC.updateContainer(ctx, inst, { id: 'app', role, spec }, rep);
  };
  return { calls, ctx, inst, get, run, steps, names: () => calls.map((c) => c[0]) };
}

test('modification : configuration éditable, secrets masqués, env de l\'image exclu', async () => {
  const c = await editWorld().get();
  assert.deepEqual(c.env, [{ key: 'DB_PASSWORD', value: V.MASK, isSecret: true }, { key: 'MODE', value: 'prod', isSecret: false }]);
  assert.deepEqual(c.ports, [{ hostPort: 9090, containerPort: 80, protocol: 'tcp', hostIp: '' }]);
  assert.deepEqual(c.volumes.map((v) => [v.source, v.target]), [['appdata', '/data'], ['anon123', '/cache']]);
  assert.equal(c.networkMode, 'front');
  assert.ok(!JSON.stringify(c).includes('hunter2'));
});

test('modification : recréation — secret réutilisé, volumes, réseaux et réglages non affichés conservés', async () => {
  process.env.DEPLOY_VERIFY_MS = '0';
  const w = editWorld();
  const r = await w.run({ image: 'app:2', ports: [{ hostPort: 9191, containerPort: 80 }], memoryLimitMb: 256 });
  assert.equal(r.ok, true);
  assert.deepEqual(w.names(), ['stop', 'rename', 'createContainer', 'connectNetwork', 'start', 'remove']);
  const spec = w.calls.find((c) => c[0] === 'createContainer')[1];
  assert.equal(spec.name, 'app'); assert.equal(spec.Image, 'app:2');
  assert.deepEqual(spec.Env, ['DB_PASSWORD=hunter2', 'MODE=prod']);
  assert.equal(spec.User, 'app'); assert.equal(spec.Cmd, undefined); assert.equal(spec.Hostname, undefined);
  assert.deepEqual(spec.Labels, { keep: 'yes' });
  assert.deepEqual(spec.HostConfig.Binds, ['appdata:/data:rw,z']);
  assert.deepEqual(spec.HostConfig.Mounts, [{ Type: 'volume', Source: 'anon123', Target: '/cache', ReadOnly: false }]);
  assert.deepEqual(spec.HostConfig.PortBindings, { '53/udp': [{ HostIp: '', HostPort: '' }], '80/tcp': [{ HostIp: '', HostPort: '9191' }] });
  assert.deepEqual(spec.HostConfig.CapDrop, ['NET_RAW']); assert.equal(spec.HostConfig.Memory, 256 * 1048576);
  assert.deepEqual(spec.NetworkingConfig.EndpointsConfig, { front: { Aliases: ['app'] } });
  assert.deepEqual(w.calls.find((c) => c[0] === 'connectNetwork').slice(1), ['back', 'newcontainer', { Aliases: ['db-client'] }]);
  assert.deepEqual(w.calls.at(-1), ['remove', OLD_ID, { force: true }]); // jamais removeVolumes
});

test('modification : un conteneur arrêté reste arrêté', async () => {
  const w = editWorld({ running: false });
  await w.run({ restartPolicy: 'no' });
  assert.deepEqual(w.names(), ['rename', 'createContainer', 'connectNetwork', 'remove']);
});

test('modification : retour arrière à chaque étape', async () => {
  process.env.DEPLOY_VERIFY_MS = '0';
  const cases = [
    ['pull', { fail: { pullImage: () => true } }, { pullPolicy: 'always' }, 'PROTOCOL', ['pullImage']],
    ['stop', { fail: { stop: () => true } }, {}, 'update_rolled_back', ['stop', 'start']],
    ['rename', { fail: { rename: () => true } }, {}, 'update_rolled_back', ['stop', 'rename', 'start']],
    ['create', { fail: { createContainer: () => true } }, {}, 'update_rolled_back', ['stop', 'rename', 'createContainer', 'rename', 'start']],
    ['réseau', { fail: { connectNetwork: () => true } }, {}, 'update_rolled_back', ['stop', 'rename', 'createContainer', 'connectNetwork', 'remove', 'rename', 'start']],
    ['start', { fail: { start: (id) => id === 'newcontainer' } }, {}, 'update_rolled_back', ['stop', 'rename', 'createContainer', 'connectNetwork', 'start', 'remove', 'rename', 'start']],
    ['crash', { newRunning: false }, {}, 'update_rolled_back', ['stop', 'rename', 'createContainer', 'connectNetwork', 'start', 'remove', 'rename', 'start']],
    ['double', { fail: { start: () => true } }, {}, 'rollback_failed', ['stop', 'rename', 'createContainer', 'connectNetwork', 'start', 'remove', 'rename', 'start']],
  ];
  for (const [label, o, patch, code, expected] of cases) {
    const w = editWorld(o);
    await assert.rejects(w.run(patch), { code }, label);
    assert.deepEqual(w.names(), expected, label);
  }
  const w = editWorld({ fail: { createContainer: () => true } });
  await w.run().catch(() => {});
  assert.deepEqual(w.calls.filter((c) => c[0] === 'rename').at(-1), ['rename', OLD_ID, 'app']);
});

test('modification : refus avant toute action', async () => {
  const cases = [
    [{}, { name: 'other' }, 'CONFLICT'],
    [{}, { ports: [{ hostPort: 7000, containerPort: 80 }] }, 'port_conflict'],
    [{}, { volumes: [{ source: '/etc', target: '/host' }] }, 'bind_mount_forbidden'],
    [{}, { networkMode: 'host' }, 'host_network_forbidden'],
    [{}, { env: [{ key: 'UNKNOWN', value: V.MASK }] }, 'invalid_env'],
    [{ host: { AutoRemove: true } }, {}, 'edit_unsupported'],
    [{ fail: { dependents: true } }, {}, 'edit_has_dependents'],
  ];
  for (const [o, patch, code] of cases) {
    const w = editWorld(o);
    await assert.rejects(w.run(patch), { code }, code);
    assert.deepEqual(w.names(), [], code);
  }
});

test('modification : conteneur à accès étendu réservé aux admins', async () => {
  process.env.DEPLOY_VERIFY_MS = '0';
  for (const o of [{ host: { Privileged: true } }, { host: { PidMode: 'host' } }, { host: { CapAdd: ['SYS_ADMIN'] } }, { mounts: [{ Type: 'bind', Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock', RW: true }] }]) {
    const w = editWorld(o);
    await assert.rejects(w.get(), { code: 'edit_requires_admin' });
    await assert.rejects(w.run(), { code: 'edit_requires_admin' });
    assert.deepEqual(w.names(), []);
    assert.equal((await w.run({}, 'admin')).ok, true);
  }
});

test('modification : conteneur d\'une stack enregistrée → renvoi vers la stack', async () => {
  const w = editWorld({ labels: { 'com.docker.compose.project': 'demo', 'ologicos.managed': 'true' } });
  w.ctx.db = { forInstance: () => ({ collection: () => ({ findOne: async () => ({ stackName: 'demo', composeYaml: 'x', env: [] }) }) }) };
  assert.equal((await w.get()).savedStack, 'demo');
  await assert.rejects(RC.planUpdate(w.ctx, w.inst, 'app', {}, { role: 'admin' }), { code: 'edit_in_stack' });
});

test('modification HTTP : RBAC et 202', async () => {
  process.env.DEPLOY_VERIFY_MS = '0';
  const { call, id, op, viewer, dock } = await setup();
  const orig = dock.client; const calls = [];
  dock.client = (t) => ({ ...orig(t), inspect: async (x) => ({ ...INSPECT(x), Mounts: [] }), rename: async (...a) => { calls.push(a); } });
  assert.equal((await call('GET', `/${id}/containers/web/config`, viewer)).statusCode, 403);
  const cfg = await call('GET', `/${id}/containers/web/config`, op);
  assert.equal(cfg.statusCode, 200, cfg.body);
  assert.ok(!cfg.body.includes('hunter2') && !cfg.body.includes('p4ss'));
  const body = { name: 'web', image: 'nginx:1.27', env: cfg.json().env };
  assert.equal((await call('POST', `/${id}/containers/web/update`, viewer, body)).statusCode, 403);
  assert.equal((await call('POST', `/${id}/containers/web/update`, op, { ...body, image: 'bad image!' })).statusCode, 400);
  assert.equal((await call('POST', `/${id}/containers/web/update`, op, body)).statusCode, 202);
  await wait(200);
  assert.ok(calls.length >= 1);
});

test('déploiement : conteneur qui ne reste pas démarré → événement final « error » avec code (conteneur et stack)', async () => {
  process.env.DEPLOY_VERIFY_MS = '0';
  const { startDeploy } = await import('../../../modules/docker-manager/backend/deployer.js');
  for (const [kind, input] of [['container', { name: 'crashy', image: 'busybox' }], ['stack', { stackName: 'demo', composeYaml: 'services:\n  a:\n    image: busybox\n' }]]) {
    const dock = fakeConnector(); const orig = dock.client;
    dock.client = (t) => ({ ...orig(t), inspect: async (id) => ({ ...INSPECT(id), State: { Running: false, Status: 'exited', ExitCode: 1 } }) });
    const emitted = [];
    const ctx = { connectors: { docker: dock }, db: null, events: { emit() {} }, realtime: { emitToUser: (u, t, p) => emitted.push(p) } };
    const inst = { id: `crash-${kind}`, config: { connectionType: 'ssh', host: 'h', username: 'u', privateKey: 'k' } };
    const r = await startDeploy(ctx, inst, kind, input, { userId: 'u1' }).done;
    assert.deepEqual([r.ok, r.code], [false, 'not_running'], kind);
    const errors = emitted.filter((p) => p.phase === 'error');
    assert.deepEqual(errors.map((p) => p.code), [undefined, 'not_running'], kind); // erreur de service (non finale), puis événement final
    assert.equal(emitted.at(-1), errors.at(-1), kind);
  }
});

test('ports : plages 50000-50100 dépliées (hôte et conteneur), erreurs sur plages incohérentes', async () => {
  const { normContainerSpec } = await import('../../../modules/docker-manager/backend/deploy-validate.js');
  const spec = normContainerSpec({ name: 'a', image: 'nginx', ports: [{ hostPort: '50000-50100', containerPort: '50000-50100', protocol: 'udp' }, { hostPort: 80, containerPort: 8080 }] }, {});
  assert.equal(spec.ports.length, 102);
  assert.deepEqual([spec.ports[0].hostPort, spec.ports[100].containerPort, spec.ports[100].protocol], [50000, 50100, 'udp']);
  for (const [h, c] of [['50100-50000', '50000-50100'], ['50000-50100', '80'], ['abc', '80'], ['1-2000', '1-2000']]) {
    assert.throws(() => normContainerSpec({ name: 'a', image: 'nginx', ports: [{ hostPort: h, containerPort: c }] }, {}), (e) => e.code === 'invalid_port', `${h}→${c}`);
  }
});

test('épuration automatique : désactivée par défaut, échéance, reports, échec sans relance', async () => {
  const AP = await import('../../../modules/docker-manager/backend/autoprune.js');
  const docs = [];
  const col = {
    findOne: async () => (docs[0] ? { ...docs[0] } : null),
    updateOne: async (_f, u) => { docs[0] = { ...docs[0], ...u.$set }; },
    insertOne: async () => {},
  };
  const dock = fakeConnector();
  const events = [];
  const ctx = { db: { forInstance: () => ({ collection: () => col }) }, connectors: { docker: dock }, logger: null, events: { emit: (type, payload, o) => events.push({ type, payload, ...o }) } };
  const inst = { id: 'auto-1', name: 'h', config: { connectionType: 'tcp-proxy', host: '10.0.0.7' } };
  const H = 3_600_000;
  const t0 = Date.parse('2026-01-01T00:00:00Z');
  const prunes = () => dock.w.calls.filter((c) => c[0] === 'pruneImages').map((c) => c[1]);

  assert.equal((await AP.getPolicy(ctx, inst)).mode, 'off');
  assert.equal(await AP.runDueAutoPrune(ctx, inst, { now: t0 }), false);
  await AP.savePolicy(ctx, inst, { mode: 'unused', intervalHours: 24, minAgeDays: 7 }, t0);
  stateOf(inst.id).snapshot = { status: 'ok', ts: new Date().toISOString() };
  assert.equal(await AP.runDueAutoPrune(ctx, inst, { now: t0 + 23 * H }), false); // jamais avant l'échéance
  stateOf(inst.id).snapshot = { status: 'down', ts: new Date().toISOString() };
  assert.equal(await AP.runDueAutoPrune(ctx, inst, { now: t0 + 25 * H }), false); // reportée
  stateOf(inst.id).snapshot = { status: 'ok', ts: new Date().toISOString() };
  assert.equal(await AP.runDueAutoPrune(ctx, { ...inst, config: { ...inst.config, host: '10.0.0.8' } }, { now: t0 + 25 * H }), false); // autre hôte
  assert.deepEqual(prunes(), []);

  assert.equal(await AP.runDueAutoPrune(ctx, inst, { now: t0 + 25 * H }), true);
  assert.deepEqual(prunes(), [{ all: true, olderThanHours: 168 }]);
  assert.deepEqual((await AP.getPolicy(ctx, inst)).lastResult, { ok: true, deleted: 2, reclaimedBytes: 57 });
  assert.equal(events.find((e) => e.type === 'docker-manager.prune-done').payload.auto, true);
  assert.equal(await AP.runDueAutoPrune(ctx, inst, { now: t0 + 26 * H }), false);

  const failing = { ...ctx, connectors: { docker: { client: () => ({ pruneImages: async () => { throw Object.assign(new Error('x'), { code: 'TIMEOUT' }); } }) } } };
  stateOf(inst.id).snapshot = { status: 'ok', ts: new Date().toISOString() };
  assert.equal(await AP.runDueAutoPrune(failing, inst, { now: t0 + 50 * H }), true);
  const fail = events.find((e) => e.type === 'docker-manager.prune-failed');
  assert.deepEqual([fail.severity, fail.payload.reason], ['warning', 'TIMEOUT']);
  assert.equal(await AP.runDueAutoPrune(failing, inst, { now: t0 + 51 * H }), false);
});

test('épuration automatique : réglage réservé à l’administrateur, bornes validées', async () => {
  const { call, id, admin, op, viewer } = await setup();
  const body = { mode: 'dangling', intervalHours: 24, minAgeDays: 7 };
  for (const who of [op, viewer]) assert.equal((await call('PUT', `/${id}/autoprune`, who, body)).statusCode, 403);
  assert.equal((await call('PUT', `/${id}/autoprune`, admin, { ...body, intervalHours: 1 })).statusCode, 400);
  assert.equal((await call('PUT', `/${id}/autoprune`, admin, { ...body, mode: 'volumes' })).statusCode, 400);
  assert.equal((await call('GET', `/${id}/autoprune`, viewer)).json().mode, 'off');
});

test('stack liée à un dépôt Gitea : chargement, liaison vérifiée, redéploiement avec les variables conservées', async () => {
  process.env.DEPLOY_VERIFY_MS = '0';
  const token = 'f'.repeat(40);
  let yaml = YAML_OK;
  const rest = { request: async ({ url }) => {
    const p = new URL(url).pathname.replace('/api/v1/', '');
    const reply = (body) => ({ status: 200, ok: true, headers: {}, body });
    if (p === 'repos/o/r') return reply({ default_branch: 'main' });
    if (p === 'repos/o/r/commits') return reply([{ sha: 'c'.repeat(40) }]);
    if (p === 'repos/o/r/contents/deploy/compose.yaml') return reply({ type: 'file', encoding: 'base64', size: yaml.length, content: Buffer.from(yaml).toString('base64') });
    return { status: 404, ok: false, headers: {}, body: {} };
  } };
  const rows = new Map();
  const col = (name) => {
    if (!rows.has(name)) rows.set(name, []);
    const list = rows.get(name);
    const match = (f = {}) => (r) => Object.entries(f).every(([k, v]) => r[k] === v);
    return {
      collectionName: name, createIndex: async () => {}, insertOne: async (d) => { list.push({ ...d }); },
      find: (f) => ({ toArray: async () => list.filter(match(f)) }), findOne: async (f) => list.find(match(f)) ?? null,
      updateOne: async (f, u, opts) => { const r = list.find(match(f)); if (r) Object.assign(r, u.$set); else if (opts?.upsert) list.push({ ...f, ...u.$set }); },
      deleteOne: async (f) => { const i = list.findIndex(match(f)); if (i >= 0) list.splice(i, 1); },
    };
  };
  const { app, call, id, admin, op, dock } = await setup({ rest, db: { collection: col } });
  const made = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'gitea', name: 'Forge', config: { instanceName: 'Forge', baseUrl: 'http://forge.lan', token } } });
  const source = `gitea:${made.json().id}`;
  const link = { source, repo: 'o/r', path: 'deploy/compose.yaml' };

  const loaded = (await call('POST', `/${id}/stacks/load-repository`, op, link)).json();
  assert.equal(loaded.composeYaml, YAML_OK);
  assert.equal((await call('POST', `/${id}/stacks/load-repository`, op, { ...link, path: '../x' })).statusCode, 400);
  assert.equal((await call('POST', `/${id}/stacks/deploy`, op, { stackName: 'demo', composeYaml: YAML_OK, repository: { ...link, source: 'gitea:inconnue' } })).statusCode, 404);
  const deploy = { stackName: 'demo', composeYaml: loaded.composeYaml, repository: link, envVars: [{ key: 'PW', value: 'DB-PASSWORD-1', isSecret: true }] };
  assert.equal((await call('POST', `/${id}/stacks/deploy`, op, deploy)).statusCode, 202);
  await wait(200);
  const saved = async () => (await call('GET', `/${id}/stacks/saved/demo`, op)).json();
  assert.deepEqual((await saved()).repository, { ...link, ref: 'main', sha: 'c'.repeat(40) });

  yaml = YAML_OK.replace('8088', '8099');
  dock.w.calls.length = 0;
  assert.equal((await call('POST', `/${id}/stacks/saved/demo/redeploy`, op)).statusCode, 202);
  await wait(200);
  assert.match((await saved()).composeYaml, /8099/);
  assert.ok(dock.w.calls.some((c) => c[0] === 'createContainer' && c[1].Env.includes('POSTGRES_PASSWORD=DB-PASSWORD-1')));
  assert.ok(!JSON.stringify([...rows.values()]).includes(token));

  // Un YAML saisi sans liaison détache la stack : plus de redéploiement depuis le dépôt.
  assert.equal((await call('POST', `/${id}/stacks/deploy`, op, { stackName: 'demo', composeYaml: YAML_OK, envVars: deploy.envVars })).statusCode, 202);
  await wait(200);
  assert.equal((await call('POST', `/${id}/stacks/saved/demo/redeploy`, op)).statusCode, 409);
});
