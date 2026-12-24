// Relais entre maîtres : un maître en veille donne accès au maître actif (API, flux, temps réel) ; signature, en-têtes et adresse du client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { request } from 'node:https';
import { io } from 'socket.io-client';
import { buildServer, buildStandbyServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';
import { signRelay, verifyRelay } from './master-relay.js';

const KEY = 'e'.repeat(64);
async function pair(t, { allowed = ['sec1'] } = {}) {
  const repos = memoryRepos();
  await repos.users.create({ email: 'admin@x.io', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  const config = loadConfig({ OLOGICOS_SATELLITE_PORT: '0', JWT_SECRET: 'x'.repeat(40), MASTER_ENCRYPTION_KEY: KEY, LOG_LEVEL: 'silent', SCHEDULER_ENABLED: 'false', MODULES_DIR: '/nonexistent', FRONTEND_DIR: '/nonexistent' });
  const active = { kind: 'primary', id: 'p', state: 'active', enforced: true, mayRelay: async (id) => allowed.includes(id), hold: async () => {}, target: () => null };
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: KEY }), node: active });
  const seen = [];
  app.post('/api/echo', { bodyLimit: 64 * 1024 * 1024 }, async (req) => { seen.push({ ip: req.ip, protocol: req.protocol, headers: req.headers, user: req.currentUser?.email }); return { ip: req.ip, len: JSON.stringify(req.body).length }; });
  app.get('/api/blob', async (_req, reply) => { const b = randomBytes(3_000_000); return reply.type('application/octet-stream').send(b); });
  await app.listen({ host: '127.0.0.1', port: 0 });
  let target = { url: app.satellite.url, fingerprint: app.satellite.fingerprint, kind: 'primary' };
  const standby = await buildStandbyServer({ config, preload: false, node: { kind: 'secondary', id: 'sec1', state: 'standby', target: () => target } });
  await standby.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await standby.close(); await app.close(); });
  return { app, standby, seen, url: `http://127.0.0.1:${standby.server.address().port}`, setTarget: (x) => { target = x; }, target };
}
const login = async (url) => (await (await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@x.io', password: 'correct-horse' }) })).json()).accessToken;

test('un maître en veille donne accès au maître actif : connexion, corps volumineux, téléchargement, temps réel', async (t) => {
  const { url, seen } = await pair(t);
  assert.deepEqual(await (await fetch(`${url}/api/health`)).json(), { status: 'standby' });
  assert.equal((await fetch(`${url}/api/health/active`)).status, 503);
  assert.deepEqual(await (await fetch(`${url}/api/node`)).json(), { role: 'secondary', state: 'standby', switching: false, active: 'primary' });
  assert.equal((await fetch(`${url}/api/system/satellites`)).status, 401);
  const token = await login(url); assert.ok(token);
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const big = 'a'.repeat(5_000_000);
  // En-têtes internes et adresses falsifiés par le navigateur : ignorés.
  const r = await fetch(`${url}/api/echo`, { method: 'POST', headers: { ...auth, 'x-forwarded-for': '6.6.6.6', 'x-ologicos-user': 'zzz' }, body: JSON.stringify({ big }) });
  const j = await r.json(); assert.ok(j.len > 5_000_000); assert.equal(j.ip, '127.0.0.1');
  assert.equal(seen[0].user, 'admin@x.io');
  for (const h of ['x-forwarded-for', 'x-ologicos-user', 'x-ologicos-relay']) assert.equal(seen[0].headers[h], undefined);
  assert.equal((await (await fetch(`${url}/api/blob`, { headers: auth })).arrayBuffer()).byteLength, 3_000_000);
  const s = io(url, { auth: { token }, transports: ['websocket'], reconnection: false }); t.after(() => s.disconnect());
  await new Promise((res, rej) => { s.on('connect', res); s.on('connect_error', rej); });
  assert.deepEqual(await s.emitWithAck('subscribe', { moduleId: 'nope' }), { ok: false, error: 'unknown_module' });
  const poll = io(url, { auth: { token }, transports: ['polling'], reconnection: false }); t.after(() => poll.disconnect());
  await new Promise((res, rej) => { poll.on('connect', res); poll.on('connect_error', rej); });
});

test('pendant une bascule, ou maître au certificat inattendu : 503 MASTER_SWITCHING, aucun jeton envoyé', async (t) => {
  const { url, setTarget, target, seen } = await pair(t);
  const token = await login(url);
  const post = () => fetch(`${url}/api/echo`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' });
  for (const bad of [null, { url: 'https://127.0.0.1:1', fingerprint: target.fingerprint }, { ...target, fingerprint: `sha256:${'0'.repeat(64)}` }]) {
    setTarget(bad); const r = await post();
    assert.deepEqual([r.status, (await r.json()).error], [503, 'MASTER_SWITCHING']);
  }
  assert.equal(seen.length, 0);
  setTarget(target); assert.equal((await post()).status, 200);
});

test('canal TLS : sans signature valide ou depuis un nœud non autorisé, /relay est refusé', async (t) => {
  const { app } = await pair(t, { allowed: ['autre'] });
  const get = (path, headers = {}) => new Promise((res, rej) => request(`${app.satellite.url}${path}`, { rejectUnauthorized: false, headers }, (r) => { r.resume(); res(r.statusCode); }).on('error', rej).end());
  const sig = (o = {}) => signRelay({ masterKey: KEY, nodeId: 'autre', ip: '10.0.0.9', via: 'x', method: 'GET', url: '/api/health', ...o });
  assert.equal(await get('/relay/api/health', { 'x-ologicos-relay': sig() }), 200);
  assert.equal(await get('/relay/api/health'), 404);
  assert.equal(await get('/api/health'), 404);
  assert.equal(await get('/relay/api/health', { 'x-ologicos-relay': sig({ masterKey: 'a'.repeat(64) }) }), 404);
  assert.equal(await get('/relay/api/health', { 'x-ologicos-relay': sig({ url: '/api/system/satellites' }) }), 404); // signature d'une autre URL
  assert.equal(await get('/relay/api/health', { 'x-ologicos-relay': sig({ nodeId: 'sec1' }) }), 404); // désignation retirée
  assert.equal(await get('/relay/index.html', { 'x-ologicos-relay': sig({ url: '/index.html' }) }), 404);
  assert.equal(verifyRelay({ masterKey: KEY, token: sig({ now: Date.now() - 600_000 }), method: 'GET', url: '/api/health' }), null);
  assert.equal(verifyRelay({ masterKey: KEY, token: sig({ ip: 'pas-une-ip' }), method: 'GET', url: '/api/health' }), null);
  assert.deepEqual(verifyRelay({ masterKey: KEY, token: sig(), method: 'GET', url: '/api/health' }), { nodeId: 'autre', ip: '10.0.0.9', via: 'x', proto: 'http' });
  assert.equal(verifyRelay({ masterKey: KEY, token: sig({ proto: 'https' }), method: 'GET', url: '/api/health' }).proto, 'https');
});
