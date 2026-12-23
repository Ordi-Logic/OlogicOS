// Module plex : chargé par le loader réel, face à un faux Plex Media Server HTTP (X-Plex-Token).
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
import * as P from '../backend/parse.js';
import { baseUrlOf } from '../backend/client.js';
import { transitions } from '../backend/collect.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const TOKEN = 'PLEX-very-secret-token';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const sess = (over) => ({ sessionKey: '1', type: 'movie', title: 'Dune', year: 2021, thumb: '/library/metadata/1/thumb/9', viewOffset: 600_000, duration: 1_200_000,
  User: { title: 'alice', thumb: 'https://plex.tv/users/x/avatar' }, Player: { product: 'Plex Web', platform: 'Chrome', address: '192.168.1.20', local: true, state: 'playing' },
  Session: { id: 'sess-1', bandwidth: 20000 }, Media: [{ videoResolution: '4k', videoCodec: 'hevc', audioCodec: 'eac3', Part: [{ Stream: [{ streamType: 1, colorTrc: 'smpte2084' }] }] }], ...over });
const freshWorld = () => ({
  sessions: [
    sess(),
    sess({ sessionKey: '2', type: 'episode', title: 'Pilot', grandparentTitle: 'Severance', parentIndex: 1, index: 4, grandparentThumb: '/library/metadata/2/thumb/3', Player: { product: 'Plex for Android', platform: 'Android', address: '84.1.2.3', local: false, state: 'paused' },
      Session: { id: 'sess-2', bandwidth: 8000 }, Media: [{ videoResolution: '1080', videoCodec: 'h264' }],
      TranscodeSession: { videoDecision: 'transcode', audioDecision: 'transcode', sourceVideoCodec: 'hevc', videoCodec: 'h264', transcodeHwRequested: true, transcodeHwEncoding: 'nvenc', speed: 2.1 } }),
    sess({ sessionKey: '3', Session: { id: 'sess-3', bandwidth: 5000 }, Media: [{ videoResolution: '720', videoCodec: 'h264' }], TranscodeSession: { videoDecision: 'transcode', audioDecision: 'copy', sourceVideoCodec: 'h264', videoCodec: 'h264' } }),
  ],
  sections: [{ key: '1', title: 'Films', type: 'movie', refreshing: false, scannedAt: 1_700_000_000 }, { key: '2', title: 'Séries', type: 'show', refreshing: true, scannedAt: 1_700_000_100 }],
  totals: { 1: { all: 120 }, 2: { all: 30, eps: 900 } },
  version: '1.40.0.7998-c29d4c0c8', update: [], down: false, calls: [],
});

async function fakePlex({ world = freshWorld() } = {}) {
  const s = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    world.calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), token: req.headers['x-plex-token'] });
    const send = (code, data, type = 'application/json') => { res.statusCode = code; res.setHeader('content-type', type); res.end(Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data)); };
    if (req.headers['x-plex-token'] !== TOKEN) return send(401, 'Unauthorized', 'text/plain');
    if (world.down) return send(500, 'boom', 'text/plain');
    const mc = (c) => send(200, { MediaContainer: c });
    const p = url.pathname; const m = `${req.method} ${p}`;
    if (m === 'GET /') return mc({ friendlyName: 'Plex-Main', version: world.version, platform: 'Linux', platformVersion: 'Debian', myPlex: true, myPlexMappingState: 'mapped', myPlexSubscription: true });
    if (m === 'GET /identity') return mc({ machineIdentifier: 'abc', version: world.version });
    if (m === 'GET /updater/status') return mc({ checkedAt: 1_700_000_000, Release: world.update });
    if (m === 'GET /status/sessions') return mc({ size: world.sessions.length, Metadata: world.sessions });
    if (m === 'GET /library/sections') return mc({ Directory: world.sections });
    let r = p.match(/^\/library\/sections\/(\d+)\/all$/);
    if (req.method === 'GET' && r) { const t = world.totals[r[1]]; return mc({ totalSize: url.searchParams.get('type') === '4' ? t.eps : t.all, size: 0 }); }
    if (m === 'GET /library/recentlyAdded') return mc({ Metadata: [{ ratingKey: '9', type: 'movie', title: 'Arrival', year: 2016, thumb: '/library/metadata/9/thumb/1', addedAt: 1_700_000_000, Media: [{ videoResolution: '4k' }] }] });
    if (m === 'GET /statistics/resources') return mc({ StatisticsResources: [{ hostCpuUtilization: 10, hostMemoryUtilization: 40, processCpuUtilization: 3.456, processMemoryUtilization: 5 }, { hostCpuUtilization: 12.34, hostMemoryUtilization: 41, processCpuUtilization: 4, processMemoryUtilization: 6 }] });
    if (m === 'GET /butler') return mc({ ButlerTasks: { ButlerTask: [{ name: 'BackupDatabase', title: 'Backup database', interval: 3, enabled: true }] } });
    if (m === 'GET /hubs/search') return mc({ Hub: [{ type: 'movie', Metadata: [{ ratingKey: '9', type: 'movie', title: 'Arrival', year: 2016, Media: [{ videoResolution: '4k' }] }] }] });
    if (m === 'GET /photo/:/transcode') return send(200, PNG, 'image/png');
    if (m === 'GET /status/sessions/terminate' || /^GET \/library\/sections\/(all|\d+)\/refresh$/.test(m) || /^PUT \/library\/sections\/\d+\/emptyTrash$/.test(m) || m === 'PUT /library/optimize') return send(200, '', 'text/plain');
    return send(404, 'nf', 'text/plain');
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { s.closeAllConnections?.(); s.close(r); }));
  return { port: s.address().port, world };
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
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'plex', name, config: { instanceName: name, baseUrl: `http://127.0.0.1:${port}`, plexToken: TOKEN, ignoreSslErrors: true, pollingIntervalSec: 5, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/plex/instances/${inst.id}${path}`, headers, payload });
  return { app, repos, admin, viewer, mk, client, call };
}
const out = (r) => JSON.parse(r.content[0].text);

test('validation : sections, sessions, raison, chemin de jaquette, URL de base', () => {
  assert.equal(V.sectionId('all'), 'all'); assert.equal(V.sectionId(12), '12');
  for (const bad of ['1/../x', 'a', '', '-1', '1;2']) assert.throws(() => V.sectionId(bad), { code: 'invalid_input' }, bad);
  assert.throws(() => V.sessionId('a b'), { code: 'invalid_input' });
  assert.throws(() => V.reason('x\nY'), { code: 'invalid_input' }); assert.throws(() => V.reason('x'.repeat(201)), { code: 'invalid_input' });
  assert.equal(V.reason('Maintenance serveur'), 'Maintenance serveur');
  assert.equal(V.artPath('/library/metadata/1/thumb/9'), '/library/metadata/1/thumb/9');
  for (const bad of ['http://evil/x', '//evil/x', '/library/../etc', '/other/x', '/library/a?x=1', 'library/x', '/library//x']) assert.throws(() => V.artPath(bad), { code: 'invalid_input' }, bad);
  assert.equal(baseUrlOf({ baseUrl: 'http://10.0.0.1:32400' }), 'http://10.0.0.1:32400/');
  for (const bad of ['ftp://x', 'http://u:p@x', 'http://x/?a=1', 'nope', '']) assert.throws(() => baseUrlOf({ baseUrl: bad }), { code: 'invalid_target' }, bad);
});

test('normalisation : modes de lecture, HW, qualité, épisode, bande passante', () => {
  const w = freshWorld();
  const [movie, ep, cpu] = w.sessions.map(P.sessionOf);
  assert.equal(movie.stream.mode, 'directplay'); assert.equal(movie.quality, '4K HDR'); assert.equal(movie.progressPct, 50); assert.equal(movie.device.local, true);
  assert.equal(ep.code, 'S01E04'); assert.equal(ep.title, 'Severance'); assert.equal(ep.stream.mode, 'transcode-hw'); assert.equal(ep.stream.hw, true); assert.equal(ep.state, 'paused'); assert.equal(ep.thumb, '/library/metadata/2/thumb/3');
  assert.equal(cpu.stream.mode, 'transcode-cpu'); assert.equal(cpu.quality, '720p');
  assert.equal(P.playbackMode({ videoDecision: 'copy', audioDecision: 'transcode' }).mode, 'directstream');
  assert.equal(P.playbackMode({ videoDecision: 'transcode', videoEncoder: 'h264_vaapi' }).mode, 'transcode-hw');
  const c = P.countsOf([movie, ep, cpu]);
  assert.deepEqual([c.total, c.directPlay, c.transcodeHw, c.transcodeCpu, c.transcode, c.paused], [3, 1, 1, 1, 2, 1]);
  assert.deepEqual(P.bandwidthOf([movie, ep, cpu]), { totalMbps: 33, localMbps: 25, remoteMbps: 8 });
  assert.equal(JSON.stringify([movie, ep, cpu]).includes('plex.tv'), false); // aucun avatar externe
  assert.equal(P.sessionOf({}).user, '—'); // champs absents tolérés
  assert.equal(P.updateOf({ Release: [{ version: '1.41.0.1-aaa', state: 'available' }] }, '1.40.0.7998-c29d4c0c8').available, true);
  assert.equal(P.updateOf({ Release: [{ version: '1.40.0.7998-zzz', state: 'available' }] }, '1.40.0.7998-c29d4c0c8').available, false);
});

test('alertes : transcodage élevé, mise à jour (une fois par version)', () => {
  const events = []; const ctx = { events: { emit: (type, payload) => events.push({ type, payload }) } };
  const st = { highLoad: false, updateNotified: null };
  const snap = (n, upd) => ({ counts: { transcode: n, transcodeHw: n, transcodeCpu: 0 }, server: { version: '1' }, update: upd });
  transitions(snap(3, { available: true, version: '2' }), ctx, { id: 'i' }, st, { transcodeAlertThreshold: 3 });
  transitions(snap(4, { available: true, version: '2' }), ctx, { id: 'i' }, st, { transcodeAlertThreshold: 3 });
  transitions(snap(1, { available: true, version: '2' }), ctx, { id: 'i' }, st, { transcodeAlertThreshold: 3 });
  assert.deepEqual(events.map((e) => e.type), ['plex.transcode.high_load', 'plex.update.available', 'plex.transcode.recovered']);
});

test('collecte, droits, jaquette proxy et secrets', async () => {
  const { port, world } = await fakePlex();
  const { mk, call, viewer, admin, app, repos } = await setup();
  const inst = await mk('Plex-1', port);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const { snapshot: s } = (await call(inst, 'GET', '/latest')).json();
  assert.equal(s.server.name, 'Plex-Main'); assert.equal(s.server.plexPass, true); assert.equal(s.server.remoteAccess, true);
  assert.equal(s.counts.total, 3); assert.equal(s.counts.transcodeHw, 1); assert.equal(s.bandwidth.totalMbps, 33);
  assert.deepEqual(s.libraries.map((l) => [l.id, l.count, l.episodes, l.refreshing]), [['1', 120, null, false], ['2', 30, 900, true]]);
  assert.equal(s.recent[0].title, 'Arrival'); assert.equal(s.resources.hostCpu, 12.3);
  assert.equal(JSON.stringify(s).includes(TOKEN), false);
  assert.ok(world.calls.every((c) => c.token === TOKEN));
  assert.equal((await call(inst, 'POST', '/refresh', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/latest', viewer)).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/api/instances/${inst.id}`, headers: admin })).json().config.plexToken, '********');
  // jaquette : JSON data-URI, jeton transmis uniquement à Plex, chemins hostiles refusés
  const art = await call(inst, 'GET', `/art?path=${encodeURIComponent('/library/metadata/1/thumb/9')}&w=200&h=300`, viewer);
  assert.equal(art.statusCode, 200); assert.ok(art.json().dataUrl.startsWith('data:image/png;base64,')); assert.equal(art.body.includes(TOKEN), false);
  const tr = world.calls.filter((c) => c.path === '/photo/:/transcode').at(-1);
  assert.equal(tr.query.url, '/library/metadata/1/thumb/9'); assert.equal(tr.query.width, '200');
  for (const bad of ['http://evil/x', '/library/../x', '//evil']) assert.equal((await call(inst, 'GET', `/art?path=${encodeURIComponent(bad)}`)).statusCode, 400, bad);
  assert.equal((await call(inst, 'GET', '/butler')).json().tasks[0].name, 'BackupDatabase');
  // instance d'un autre module / inconnue → 404
  assert.equal((await app.inject({ method: 'GET', url: '/api/modules/plex/instances/inconnue/latest', headers: admin })).statusCode, 404);
  // serveur injoignable : 2 échecs → down + alerte ; retour → recovered
  world.down = true;
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'down');
  world.down = false;
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const types = repos.events._all.map((e) => e.type);
  assert.ok(types.includes('plex.server.offline') && types.includes('plex.server.recovered') && types.includes('plex.transcode.high_load') === false);
  assert.equal(JSON.stringify(repos.events._all).includes(TOKEN), false);
});

test('actions : arrêt de session, scan, corbeille, optimisation, test de connexion', async () => {
  const { port, world } = await fakePlex();
  const { mk, call, viewer, admin, app, repos } = await setup();
  const inst = await mk('Plex-1', port);
  assert.equal((await call(inst, 'POST', '/sessions/sess-2/terminate', viewer, { reason: 'x' })).statusCode, 403);
  const t = await call(inst, 'POST', '/sessions/sess-2/terminate', admin, { reason: 'Maintenance serveur en cours' });
  assert.equal(t.statusCode, 200, t.body);
  const term = world.calls.find((c) => c.path === '/status/sessions/terminate');
  assert.deepEqual(term.query, { sessionId: 'sess-2', reason: 'Maintenance serveur en cours' });
  assert.equal((await call(inst, 'POST', '/sessions/sess-2/terminate', admin, { reason: 'a\nb' })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/libraries/1/scan')).statusCode, 200);
  assert.equal((await call(inst, 'POST', '/libraries/all/scan')).statusCode, 200);
  assert.equal((await call(inst, 'POST', '/libraries/1;rm/scan')).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/libraries/2/empty-trash')).statusCode, 200);
  assert.equal((await call(inst, 'POST', '/libraries/all/empty-trash')).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/optimize')).statusCode, 200);
  const paths = world.calls.map((c) => `${c.method} ${c.path}`);
  for (const p of ['GET /library/sections/1/refresh', 'GET /library/sections/all/refresh', 'PUT /library/sections/2/emptyTrash', 'PUT /library/optimize']) assert.ok(paths.includes(p), p);
  await new Promise((r) => setTimeout(r, 50));
  const ev = repos.events._all;
  assert.ok(ev.some((e) => e.type === 'plex.session.terminated') && ev.some((e) => e.type === 'plex.action'));
  assert.equal(JSON.stringify(ev).includes('Maintenance serveur'), false); // message libre jamais journalisé
  // test de connexion : admin seul ; jeton masqué → réutilise celui de l'instance, mais pas vers une autre cible
  const body = { baseUrl: `http://127.0.0.1:${port}`, plexToken: '********', instanceId: inst.id };
  assert.equal((await app.inject({ method: 'POST', url: '/api/modules/plex/test-connection', headers: viewer, payload: body })).statusCode, 403);
  const ok = (await app.inject({ method: 'POST', url: '/api/modules/plex/test-connection', headers: admin, payload: body })).json();
  assert.deepEqual([ok.ok, ok.friendlyName, ok.version, ok.platform, ok.plexPass], [true, 'Plex-Main', '1.40.0.7998-c29d4c0c8', 'Linux', true]);
  const other = (await app.inject({ method: 'POST', url: '/api/modules/plex/test-connection', headers: admin, payload: { ...body, baseUrl: 'http://127.0.0.1:1' } })).json();
  assert.deepEqual([other.ok, other.error], [false, 'token_required']);
  const bad = (await app.inject({ method: 'POST', url: '/api/modules/plex/test-connection', headers: admin, payload: { baseUrl: `http://127.0.0.1:${port}`, plexToken: 'wrong' } })).json();
  assert.deepEqual([bad.ok, bad.error], [false, 'AUTH']);
});

test('MCP : outils, drapeaux readOnly/destructive, exécution', async () => {
  const { port, world } = await fakePlex();
  const { mk, client } = await setup();
  const inst = await mk('Plex-1', port);
  const c = await client();
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('plex_'));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['plex_get_active_sessions', 'plex_list_libraries', 'plex_scan_library', 'plex_search_media', 'plex_terminate_session']);
  const hint = (n) => tools.find((t) => t.name === n).annotations;
  assert.equal(hint('plex_get_active_sessions').readOnlyHint, true); assert.equal(hint('plex_terminate_session').destructiveHint, true);
  assert.equal(hint('plex_scan_library').destructiveHint, false); assert.equal(hint('plex_scan_library').readOnlyHint, false);
  const a = out(await c.callTool({ name: 'plex_get_active_sessions', arguments: { instanceId: inst.id } }));
  assert.equal(a.sessions.length, 3); assert.equal(a.sessions[1].episode, 'S01E04'); assert.equal(a.sessions[1].hardwareTranscode, true); assert.equal(JSON.stringify(a).includes(TOKEN), false);
  const l = out(await c.callTool({ name: 'plex_list_libraries', arguments: { instanceId: inst.id } }));
  assert.deepEqual(l.totals, { movies: 120, shows: 30, episodes: 900 });
  const s = out(await c.callTool({ name: 'plex_search_media', arguments: { instanceId: inst.id, query: 'arrival' } }));
  assert.equal(s.results[0].quality, '4K');
  assert.equal(out(await c.callTool({ name: 'plex_scan_library', arguments: { instanceId: inst.id, sectionId: 'all' } })).ok, true);
  assert.equal((await c.callTool({ name: 'plex_scan_library', arguments: { instanceId: inst.id, sectionId: '1/../x' } }).catch((e) => ({ isError: true, e }))).isError, true);
  assert.equal(out(await c.callTool({ name: 'plex_terminate_session', arguments: { instanceId: inst.id, sessionId: 'sess-3', reason: 'Merci de passer en Direct Play' } })).ok, true);
  assert.equal(world.calls.find((x) => x.path === '/status/sessions/terminate').query.sessionId, 'sess-3');
});
