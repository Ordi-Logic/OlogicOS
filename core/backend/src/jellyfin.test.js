// Module jellyfin : chargé par le loader réel, face à un faux serveur Jellyfin HTTP (X-Emby-Token).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import * as V from '../../../modules-homelab/jellyfin/backend/validate.js';
import * as P from '../../../modules-homelab/jellyfin/backend/parse.js';
import { baseUrlOf } from '../../../modules-homelab/jellyfin/backend/client.js';
import { transitions } from '../../../modules-homelab/jellyfin/backend/collect.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const KEY = 'JF-very-secret-api-key';
const G = (c) => c.repeat(32);
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const tick = (sec) => sec * 1000 * 10_000;
const media = (bitrate, w, h) => [{ Bitrate: bitrate, MediaStreams: [{ Type: 'Video', Codec: 'hevc', Width: w, Height: h }, { Type: 'Audio', Codec: 'eac3', IsDefault: true, Channels: 6 }] }];
const freshWorld = () => ({
  sessions: [
    { Id: 'sess1', UserName: 'alice', Client: 'Jellyfin Web', DeviceName: 'Chrome', RemoteEndPoint: '192.168.1.20',
      NowPlayingItem: { Id: G('a'), Name: 'Dune', Type: 'Movie', ProductionYear: 2021, RunTimeTicks: tick(1200), MediaSources: media(20_000_000, 3840, 2160) },
      PlayState: { PositionTicks: tick(600), IsPaused: false, PlayMethod: 'DirectPlay' } },
    { Id: 'sess2', UserName: 'bob', Client: 'Jellyfin Android', DeviceName: 'Pixel', RemoteEndPoint: '84.1.2.3',
      NowPlayingItem: { Id: G('b'), Name: 'Pilot', Type: 'Episode', SeriesName: 'Severance', SeriesId: G('c'), ParentIndexNumber: 1, IndexNumber: 4, RunTimeTicks: tick(2400), MediaSources: media(9_000_000, 1920, 1080) },
      PlayState: { PositionTicks: tick(240), IsPaused: true, PlayMethod: 'Transcode' },
      TranscodingInfo: { VideoCodec: 'h264', AudioCodec: 'aac', Bitrate: 8_000_000, Framerate: 47.9, IsVideoDirect: false, IsAudioDirect: false, HardwareAccelerationType: 'vaapi', TranscodeReasons: ['VideoCodecNotSupported'] } },
    { Id: 'sess3', UserName: 'carol', Client: 'Jellyfin TV', DeviceName: 'TV', RemoteEndPoint: '10.0.0.7',
      NowPlayingItem: { Id: G('d'), Name: 'Arrival', Type: 'Movie', RunTimeTicks: tick(7000), MediaSources: media(6_000_000, 1280, 720) },
      PlayState: { PositionTicks: tick(70), PlayMethod: 'Transcode' },
      TranscodingInfo: { VideoCodec: 'h264', AudioCodec: 'aac', Bitrate: 5_000_000, Framerate: 24, IsVideoDirect: false, IsAudioDirect: true } },
    { Id: 'idle', UserName: 'dave', Client: 'Web', DeviceName: 'Idle', PlayState: {} }, // sans NowPlayingItem : filtrée
  ],
  tasks: [
    { Id: G('1'), Key: 'RefreshLibrary', Name: 'Scan media library', Category: 'Library', State: 'Idle', LastExecutionResult: { Status: 'Completed', StartTimeUtc: '2026-01-01T00:00:00Z', EndTimeUtc: '2026-01-01T00:01:00Z', ErrorMessage: 'secret-path /srv/x' } },
    { Id: G('2'), Key: 'OptimizeDatabase', Name: 'Optimize database', Category: 'Maintenance', State: 'Running', CurrentProgressPercentage: 42.4 },
  ],
  counts: { MovieCount: 120, SeriesCount: 30, EpisodeCount: 900, AlbumCount: 12, SongCount: 140 },
  folders: [{ Name: 'Films', ItemId: G('e'), CollectionType: 'movies', RefreshStatus: 'Idle' }, { Name: 'Séries', ItemId: G('f'), CollectionType: 'tvshows', RefreshStatus: 'Active' }],
  version: '10.10.3', hasUpdate: false, down: false, calls: [],
});

async function fakeJellyfin({ world = freshWorld() } = {}) {
  const s = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      world.calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), token: req.headers['x-emby-token'], body: body ? JSON.parse(body) : null });
      const send = (code, data, type = 'application/json') => { res.statusCode = code; res.setHeader('content-type', type); res.end(Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data)); };
      if (req.headers['x-emby-token'] !== KEY) return send(401, 'Unauthorized', 'text/plain');
      if (world.down) return send(500, 'boom', 'text/plain');
      const m = `${req.method} ${url.pathname}`;
      if (m === 'GET /System/Info') return send(200, { ServerName: 'Jellyfin-Main', Version: world.version, OperatingSystem: 'Linux', OperatingSystemDisplayName: 'Debian', SystemArchitecture: 'X64', Id: 'srv', HasUpdateAvailable: world.hasUpdate });
      if (m === 'GET /Sessions') return send(200, world.sessions);
      if (m === 'GET /ScheduledTasks') return send(200, world.tasks);
      if (m === 'GET /Items/Counts') return send(200, world.counts);
      if (m === 'GET /Library/VirtualFolders') return send(200, world.folders);
      if (m === 'GET /Items') {
        if (url.searchParams.get('searchTerm')) return send(200, { Items: [{ Id: G('9'), Name: 'Arrival', Type: 'Movie', ProductionYear: 2016, Width: 3840, Height: 2160 }] });
        return send(200, { Items: [{ Id: G('9'), Name: 'Arrival', Type: 'Movie', ProductionYear: 2016, DateCreated: '2026-01-01T00:00:00Z', Width: 3840, Height: 2160 }] });
      }
      if (/^GET \/Items\/[0-9a-f]{32}\/Images\/Primary$/.test(m)) return send(200, PNG, 'image/png');
      if (/^POST \/Sessions\/[\w-]+\/(Message|Playing\/(Pause|Unpause|Stop))$/.test(m) || m === 'POST /Library/Refresh' || /^POST \/ScheduledTasks\/Running\/[0-9a-f]{32}$/.test(m)) return send(204, '', 'text/plain');
      return send(404, 'nf', 'text/plain');
    });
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
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'jellyfin', name, config: { instanceName: name, baseUrl: `http://127.0.0.1:${port}`, apiKey: KEY, ignoreSslErrors: true, pollingIntervalSec: 5, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/jellyfin/instances/${inst.id}${path}`, headers, payload });
  return { app, repos, admin, viewer, mk, client, call };
}
const out = (r) => JSON.parse(r.content[0].text);

test('validation : sessions, GUID, texte, URL de base', () => {
  assert.equal(V.sessionId('abc-123_X'), 'abc-123_X');
  for (const bad of ['a b', '../x', '', 'x'.repeat(65), 12]) assert.throws(() => V.sessionId(bad), { code: 'invalid_input' }, String(bad));
  assert.equal(V.guid('ABCDEF01-2345-6789-abcd-ef0123456789'), 'abcdef0123456789abcdef0123456789');
  for (const bad of ['1/../x', 'zz', G('a') + '0', '', 'http://evil']) assert.throws(() => V.guid(bad), { code: 'invalid_input' }, bad);
  assert.throws(() => V.text('x\ny'), { code: 'invalid_input' }); assert.throws(() => V.text('x'.repeat(201)), { code: 'invalid_input' });
  assert.equal(baseUrlOf({ baseUrl: 'http://10.0.0.1:8096' }), 'http://10.0.0.1:8096/');
  assert.equal(baseUrlOf({ baseUrl: 'https://h/jellyfin/' }), 'https://h/jellyfin/');
  for (const bad of ['ftp://x', 'http://u:p@x', 'http://x/?a=1', 'nope', '']) assert.throws(() => baseUrlOf({ baseUrl: bad }), { code: 'invalid_target' }, bad);
});

test('normalisation : ticks, modes de lecture, HW, SxxExx, local/distant, bande passante', () => {
  assert.equal(P.ticksToMs(10_000), 1); assert.equal(P.ticksToMs(tick(90)), 90_000); assert.equal(P.ticksToMs(null), null);
  assert.equal(P.progressPct(tick(600), tick(1200)), 50); assert.equal(P.progressPct(tick(5000), tick(1200)), 100); assert.equal(P.progressPct(1, 0), null);
  assert.equal(P.isLocalAddress('192.168.1.5'), true); assert.equal(P.isLocalAddress('::ffff:10.1.2.3'), true); assert.equal(P.isLocalAddress('172.32.0.1'), false);
  assert.equal(P.isLocalAddress('84.1.2.3'), false); assert.equal(P.isLocalAddress('fe80::1'), true); assert.equal(P.isLocalAddress(undefined), null);
  const w = freshWorld();
  const act = P.activeSessions(w.sessions);
  assert.equal(act.length, 3); // la session sans NowPlayingItem est ignorée
  const [movie, ep, cpu] = act.map(P.sessionOf);
  assert.deepEqual([movie.stream.mode, movie.quality, movie.progressPct, movie.positionMs, movie.durationMs, movie.device.local, movie.stream.mbps], ['directplay', '4K', 50, 600_000, 1_200_000, true, 20]);
  assert.deepEqual([ep.code, ep.title, ep.subtitle, ep.stream.mode, ep.stream.hwType, ep.state, ep.device.local, ep.artId], ['S01E04', 'Severance', 'Pilot', 'transcode-hw', 'VAAPI', 'paused', false, G('c')]);
  assert.equal(ep.stream.video.from, 'hevc'); assert.equal(ep.stream.video.to, 'h264'); assert.equal(ep.stream.fps, 47.9);
  assert.equal(cpu.stream.mode, 'transcode-cpu'); assert.equal(cpu.quality, '720p'); assert.equal(cpu.stream.hw, false);
  assert.equal(P.playbackMode('DirectStream').mode, 'directstream');
  assert.equal(P.playbackMode('Transcode', { IsVideoDirect: true }).mode, 'directstream'); // audio seul transcodé
  assert.equal(P.playbackMode('Transcode', { HardwareAccelerationType: 'none' }).mode, 'transcode-cpu');
  assert.equal(P.playbackMode('Transcode', { HardwareAccelerationType: 'nvenc' }).hwType, 'NVENC');
  const c = P.countsOf([movie, ep, cpu]);
  assert.deepEqual([c.total, c.directPlay, c.transcodeHw, c.transcodeCpu, c.transcode, c.paused], [3, 1, 1, 1, 2, 1]);
  assert.deepEqual(P.bandwidthOf([movie, ep, cpu]), { totalMbps: 33, localMbps: 25, remoteMbps: 8 });
  assert.equal(P.sessionOf({ NowPlayingItem: {} }).user, '—'); // champs absents tolérés
});

test('alertes : transcodage élevé, mise à jour (une fois par version)', () => {
  const events = []; const ctx = { events: { emit: (type, payload) => events.push({ type, payload }) } };
  const st = { highLoad: false, updateNotified: null };
  const snap = (n, upd, version = '1') => ({ counts: { transcode: n, transcodeHw: n, transcodeCpu: 0 }, server: { version }, update: upd });
  const cfg = { transcodeAlertThreshold: 3 };
  transitions(snap(3, { available: true }), ctx, { id: 'i' }, st, cfg);
  transitions(snap(4, { available: true }), ctx, { id: 'i' }, st, cfg);
  transitions(snap(1, { available: true }), ctx, { id: 'i' }, st, cfg);
  assert.deepEqual(events.map((e) => e.type), ['jellyfin.transcode.high_load', 'jellyfin.update.available', 'jellyfin.transcode.recovered']);
});

test('collecte, droits, jaquette proxy et secrets', async () => {
  const { port, world } = await fakeJellyfin();
  const { mk, call, viewer, admin, app, repos } = await setup();
  const inst = await mk('Jellyfin-1', port);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const { snapshot: s } = (await call(inst, 'GET', '/latest')).json();
  assert.equal(s.server.name, 'Jellyfin-Main'); assert.equal(s.server.version, '10.10.3');
  assert.equal(s.counts.total, 3); assert.equal(s.counts.transcodeHw, 1); assert.equal(s.bandwidth.totalMbps, 33);
  assert.deepEqual(s.library, { movies: 120, series: 30, episodes: 900, albums: 12, songs: 140, artists: null });
  assert.deepEqual(s.folders.map((f) => [f.name, f.refreshing]), [['Films', false], ['Séries', true]]);
  assert.equal(s.recent[0].title, 'Arrival'); assert.equal(s.tasks.find((t) => t.key === 'RefreshLibrary').important, true);
  const json = JSON.stringify(s);
  assert.equal(json.includes(KEY), false); assert.equal(json.includes('secret-path'), false); // message d'erreur de tâche jamais remonté
  assert.ok(world.calls.every((c) => c.token === KEY));
  assert.equal((await call(inst, 'POST', '/refresh', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/latest', viewer)).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/api/instances/${inst.id}`, headers: admin })).json().config.apiKey, '********');
  // jaquette : JSON data-URI ; clé transmise uniquement à Jellyfin ; identifiants hostiles refusés
  const art = await call(inst, 'GET', `/items/${G('c')}/image?w=200&h=300`, viewer);
  assert.equal(art.statusCode, 200); assert.ok(art.json().dataUrl.startsWith('data:image/png;base64,')); assert.equal(art.body.includes(KEY), false);
  const img = world.calls.filter((c) => c.path === `/Items/${G('c')}/Images/Primary`).at(-1);
  assert.equal(img.query.maxWidth, '200'); assert.equal(img.query.maxHeight, '300');
  for (const bad of ['..%2Fx', 'zz', '1234']) assert.equal((await call(inst, 'GET', `/items/${bad}/image`)).statusCode, 400, bad);
  assert.equal((await call(inst, 'GET', '/tasks')).json().tasks.length, 2);
  assert.equal((await app.inject({ method: 'GET', url: '/api/modules/jellyfin/instances/inconnue/latest', headers: admin })).statusCode, 404);
  // serveur injoignable : 2 échecs → down + alerte ; retour → recovered
  world.down = true;
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'down');
  world.down = false;
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const types = repos.events._all.map((e) => e.type);
  assert.ok(types.includes('jellyfin.server.offline') && types.includes('jellyfin.server.recovered') && !types.includes('jellyfin.transcode.high_load'));
  assert.equal(JSON.stringify(repos.events._all).includes(KEY), false);
});

test('actions : message, pause, arrêt, scan, tâche, test de connexion', async () => {
  const { port, world } = await fakeJellyfin();
  const { mk, call, viewer, admin, app, repos } = await setup();
  const inst = await mk('Jellyfin-1', port);
  assert.equal((await call(inst, 'POST', '/sessions/sess2/stop', viewer, { message: 'x' })).statusCode, 403);
  const m = await call(inst, 'POST', '/sessions/sess1/message', admin, { header: 'Info', text: 'Redémarrage dans 5 min', timeoutMs: 8000 });
  assert.equal(m.statusCode, 200, m.body);
  assert.deepEqual(world.calls.find((c) => c.path === '/Sessions/sess1/Message').body, { Header: 'Info', Text: 'Redémarrage dans 5 min', TimeoutMs: 8000 });
  assert.equal((await call(inst, 'POST', '/sessions/sess1/message', admin, { text: 'a\nb' })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/sessions/sess1/pause')).statusCode, 200);
  assert.equal((await call(inst, 'POST', '/sessions/sess1/unpause')).statusCode, 200);
  const st = await call(inst, 'POST', '/sessions/sess2/stop', admin, { message: 'Maintenance serveur en cours' });
  assert.equal(st.statusCode, 200, st.body);
  assert.equal((await call(inst, 'POST', '/sessions/a b/stop')).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/libraries/scan')).statusCode, 200);
  assert.equal((await call(inst, 'POST', `/tasks/${G('1')}/run`)).statusCode, 200);
  assert.equal((await call(inst, 'POST', '/tasks/1;rm/run')).statusCode, 400);
  const paths = world.calls.map((c) => `${c.method} ${c.path}`);
  for (const p of ['POST /Sessions/sess1/Playing/Pause', 'POST /Sessions/sess1/Playing/Unpause', 'POST /Sessions/sess2/Message', 'POST /Sessions/sess2/Playing/Stop', 'POST /Library/Refresh', `POST /ScheduledTasks/Running/${G('1')}`]) assert.ok(paths.includes(p), p);
  await new Promise((r) => setTimeout(r, 50));
  const ev = repos.events._all;
  assert.ok(ev.some((e) => e.type === 'jellyfin.session.stopped') && ev.some((e) => e.type === 'jellyfin.action'));
  const evJson = JSON.stringify(ev);
  assert.equal(evJson.includes('Maintenance serveur'), false); assert.equal(evJson.includes('Redémarrage'), false); // textes libres jamais journalisés
  // test de connexion : admin seul ; clé masquée → réutilise celle de l'instance, mais pas vers une autre cible
  const body = { baseUrl: `http://127.0.0.1:${port}`, apiKey: '********', instanceId: inst.id };
  assert.equal((await app.inject({ method: 'POST', url: '/api/modules/jellyfin/test-connection', headers: viewer, payload: body })).statusCode, 403);
  const ok = (await app.inject({ method: 'POST', url: '/api/modules/jellyfin/test-connection', headers: admin, payload: body })).json();
  assert.deepEqual([ok.ok, ok.serverName, ok.version, ok.operatingSystem, ok.updateAvailable], [true, 'Jellyfin-Main', '10.10.3', 'Debian', false]);
  const other = (await app.inject({ method: 'POST', url: '/api/modules/jellyfin/test-connection', headers: admin, payload: { ...body, baseUrl: 'http://127.0.0.1:1' } })).json();
  assert.deepEqual([other.ok, other.error], [false, 'token_required']);
  const bad = (await app.inject({ method: 'POST', url: '/api/modules/jellyfin/test-connection', headers: admin, payload: { baseUrl: `http://127.0.0.1:${port}`, apiKey: 'wrong' } })).json();
  assert.deepEqual([bad.ok, bad.error], [false, 'AUTH']);
});

test('MCP : outils, drapeaux readOnly/destructive, exécution', async () => {
  const { port, world } = await fakeJellyfin();
  const { mk, client } = await setup();
  const inst = await mk('Jellyfin-1', port);
  const c = await client();
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('jellyfin_'));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['jellyfin_get_active_sessions', 'jellyfin_get_library_counts', 'jellyfin_scan_libraries', 'jellyfin_search_media', 'jellyfin_stop_session']);
  const hint = (n) => tools.find((t) => t.name === n).annotations;
  assert.equal(hint('jellyfin_get_active_sessions').readOnlyHint, true); assert.equal(hint('jellyfin_stop_session').destructiveHint, true);
  assert.equal(hint('jellyfin_scan_libraries').destructiveHint, false); assert.equal(hint('jellyfin_scan_libraries').readOnlyHint, false);
  const a = out(await c.callTool({ name: 'jellyfin_get_active_sessions', arguments: { instanceId: inst.id } }));
  assert.equal(a.sessions.length, 3); assert.equal(a.sessions[1].episode, 'S01E04'); assert.equal(a.sessions[1].hardwareTranscode, true); assert.equal(a.sessions[1].hardwareAcceleration, 'VAAPI');
  const aj = JSON.stringify(a); assert.equal(aj.includes(KEY), false); assert.equal(aj.includes('84.1.2.3'), false); // IP jamais exposée
  const l = out(await c.callTool({ name: 'jellyfin_get_library_counts', arguments: { instanceId: inst.id } }));
  assert.deepEqual([l.totals.movies, l.totals.series, l.totals.episodes, l.totals.albums], [120, 30, 900, 12]);
  const s = out(await c.callTool({ name: 'jellyfin_search_media', arguments: { instanceId: inst.id, query: 'arrival' } }));
  assert.equal(s.results[0].quality, '4K');
  assert.equal(out(await c.callTool({ name: 'jellyfin_scan_libraries', arguments: { instanceId: inst.id } })).ok, true);
  assert.equal((await c.callTool({ name: 'jellyfin_stop_session', arguments: { instanceId: inst.id, sessionId: 'a b' } }).catch((e) => ({ isError: true, e }))).isError, true);
  assert.equal(out(await c.callTool({ name: 'jellyfin_stop_session', arguments: { instanceId: inst.id, sessionId: 'sess3', message: 'Merci de passer en Direct Play' } })).ok, true);
  assert.ok(world.calls.some((x) => x.path === '/Sessions/sess3/Playing/Stop'));
});
