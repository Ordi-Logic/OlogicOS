// Satellites : verrou enterprise, enrôlement à usage unique, session par jeton, révocation, aucune fuite de jeton.
import { overridePublicKeyForTests } from '../licensing/publicKey.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';
import { KEY_PREFIX, b64urlEncode, signingInput } from '../licensing/format.js';
import { createSatelliteAgent, checkMasterUrl } from '../satellite/agent.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
overridePublicKeyForTests(publicKey.export({ type: 'spki', format: 'pem' }));
const mint = (tier, features = ['satellites']) => {
  const now = Date.now();
  const b = b64urlEncode(JSON.stringify({ licenseId: randomUUID(), licensedTo: 'T', tier, maxInstances: 25, features,
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 86_400_000).toISOString(), supportUntil: null }));
  return `${KEY_PREFIX}.${b}.${b64urlEncode(sign(null, signingInput(b), privateKey))}`;
};

async function setup() {
  const repos = memoryRepos();
  await repos.users.create({ email: 'admin@x.io', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  await repos.users.create({ email: 'op@x.io', passwordHash: await hashPassword('correct-horse'), role: 'operator' });
  const config = loadConfig({ OLOGICOS_SATELLITE_PORT: '0', JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', SCHEDULER_ENABLED: 'false', MODULES_DIR: '/nonexistent' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  const login = async (email) => (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken;
  const admin = await login('admin@x.io'); const op = await login('op@x.io');
  const call = (method, url, payload, token = admin) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sat-'));
  await app.listen({ host: '127.0.0.1', port: 0 });
  const url = app.satellite.url; const fingerprint = app.satellite.fingerprint;
  return { app, call, op, url, fingerprint, dataDir, repos };
}
const until = async (fn, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

test('satellites : refusés hors édition enterprise (402), même avec la fonctionnalité dans une clé pro', async (t) => {
  const { app, call } = await setup(); t.after(() => app.close());
  let r = await call('POST', '/api/system/satellites', { name: 'Lyon' });
  assert.deepEqual([r.statusCode, r.json().feature], [402, 'satellites']);
  await call('POST', '/api/system/license/activate', { key: mint('pro') });
  r = await call('POST', '/api/system/satellites', { name: 'Lyon' });
  assert.equal(r.statusCode, 402);
  assert.equal((await call('GET', '/api/system/satellites')).json().available, false);
});

test('satellites : opérateur interdit ; enterprise crée et obtient les commandes de déploiement', async (t) => {
  const { app, call, op } = await setup(); t.after(() => app.close());
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  assert.equal((await call('GET', '/api/system/satellites', undefined, op)).statusCode, 403);
  assert.equal((await call('POST', '/api/system/satellites', { name: 'Lyon' }, op)).statusCode, 403);
  const r = await call('POST', '/api/system/satellites', { name: 'Lyon', siteLabel: 'Agence', masterUrl: 'https://master.example.com/' });
  assert.equal(r.statusCode, 201);
  const b = r.json();
  assert.match(b.enrollToken, /^olenr_/);
  assert.match(b.deploy.script, /install\.sh --mode systemd --role satellite --master-url 'https:\/\/master\.example\.com' --master-fingerprint 'sha256:[0-9a-f]{64}' --enroll-token 'olenr_/);
  assert.match(b.deploy.compose, /OLOGICOS_MASTER_FINGERPRINT='sha256:/);
  // Sans masterUrl : URL du canal dédié (jamais le port web) ; `pin: false` (CA publique) : pas d'empreinte.
  const d = (await call('POST', `/api/system/satellites/${b.satellite.id}/enroll-token`, {})).json().deploy.script;
  assert.match(d, new RegExp(`--master-url 'https://[^']+:${app.satellite.port}'`));
  assert.doesNotMatch((await call('POST', `/api/system/satellites/${b.satellite.id}/enroll-token`, { masterUrl: 'https://m.example.com', pin: false })).json().deploy.script, /--master-fingerprint/);
  assert.equal((await call('POST', `/api/system/satellites/${b.satellite.id}/enroll-token`, { masterUrl: 'http://m.example.com' })).statusCode, 400);
  assert.match(b.deploy.docker, /--mode docker --role satellite/);
  assert.match(b.deploy.compose, /docker-compose\.satellite\.yml/);
  assert.equal((await call('POST', '/api/system/satellites', { name: 'Lyon' })).statusCode, 409);
  assert.equal((await call('POST', '/api/system/satellites', { name: 'X', masterUrl: 'javascript:alert(1)' })).statusCode, 400);
  const list = (await call('GET', '/api/system/satellites')).json();
  assert.equal(list.items[0].status, 'pending');
  assert.ok(!JSON.stringify(list).includes('olenr_') && !JSON.stringify(list).includes('Hash'));
});

test('satellites : état obsolète d\'une installation précédente → repli sur le jeton d\'enrôlement', async (t) => {
  const { app, call, url, dataDir } = await setup(); t.after(() => { app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site B' })).json();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sat-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'secrets'), { recursive: true });
  writeFileSync(path.join(dir, 'secrets', 'satellite.json'), JSON.stringify({ masterUrl: new URL(url).origin, token: 'olsat_mort.invalide' }));
  const agent = createSatelliteAgent({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir: dir, log: {}, heartbeatMs: 100 }).start();
  t.after(() => agent.stop());
  assert.ok(await until(() => agent.status.connected && agent.status.enrolled));
  assert.match(JSON.parse(readFileSync(path.join(dir, 'secrets', 'satellite.json'), 'utf8')).token, /^olsat_[^.]+\./);
  assert.notEqual(JSON.parse(readFileSync(path.join(dir, 'secrets', 'satellite.json'), 'utf8')).token, 'olsat_mort.invalide');
});

test('satellites : enrôlement à usage unique, session par jeton, reconnexion, révocation', async (t) => {
  const { app, call, url, dataDir } = await setup(); t.after(() => { app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json();

  const agent = createSatelliteAgent({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir, version: '0.5.0', log: {}, heartbeatMs: 100 }).start();
  t.after(() => agent.stop());
  assert.ok(await until(() => agent.status.connected && agent.status.enrolled));
  const file = path.join(dataDir, 'secrets', 'satellite.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(JSON.parse(readFileSync(file, 'utf8')).token, /^olsat_/);
  assert.ok(await until(async () => (await call('GET', '/api/system/satellites')).json().items[0].status === 'online'));
  assert.ok(await until(async () => (await call('GET', '/api/system/satellites')).json().items[0].version === '0.5.0'));
  const row = (await call('GET', '/api/system/satellites')).json().items[0];
  assert.equal(row.version, '0.5.0'); assert.ok(row.hostInfo.hostname);
  assert.equal(row.outdated, row.version !== (await import('../satellite/version.js')).readProductVersion()); // dérive de version signalée

  // Le jeton d'enrôlement est consommé : un second satellite ne peut pas le rejouer.
  const dir2 = mkdtempSync(path.join(os.tmpdir(), 'sat-')); t.after(() => rmSync(dir2, { recursive: true, force: true }));
  const replay = createSatelliteAgent({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir: dir2, log: {} }).start(); t.after(() => replay.stop());
  assert.ok(await until(() => replay.status.lastError === 'unauthorized'));
  assert.equal(replay.status.connected, false);

  // Reconnexion avec le jeton de session seul.
  agent.stop();
  const again = createSatelliteAgent({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, dataDir, log: {}, heartbeatMs: 100 }).start(); t.after(() => again.stop());
  assert.ok(await until(() => again.status.connected));

  // Révocation : session coupée et reconnexion refusée.
  assert.equal((await call('POST', `/api/system/satellites/${satellite.id}/revoke`)).json().status, 'revoked');
  assert.ok(await until(() => !again.status.connected));
  const refused = createSatelliteAgent({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, dataDir, log: {} }).start(); t.after(() => refused.stop());
  assert.ok(await until(() => refused.status.lastError === 'unauthorized'));
  assert.equal((await call('POST', `/api/system/satellites/${satellite.id}/enroll-token`, {})).statusCode, 409);
  assert.equal((await call('DELETE', `/api/system/satellites/${satellite.id}`)).statusCode, 204);
});

test('agent : TLS exigé hors réseau privé, jeton obligatoire', () => {
  assert.equal(checkMasterUrl('https://ologicos.example.com'), 'https://ologicos.example.com');
  assert.throws(() => checkMasterUrl('http://192.168.1.10:3001'), /https/); // plus de http://, même en réseau privé
  assert.throws(() => checkMasterUrl('http://ologicos.example.com'), /https/);
  assert.throws(() => checkMasterUrl('ftp://x'), /http/);
  assert.throws(() => createSatelliteAgent({ masterUrl: 'https://m.example.com', dataDir: os.tmpdir(), log: {} }).start(), /jeton/i);
});

test('dérive de version signalée (outdated)', async () => {
  const { toPublic } = await import('./service.js');
  const row = { _id: 'x', name: 'n', status: 'online', version: '0.4.0', createdAt: new Date() };
  assert.equal(toPublic(row, { online: true, masterVersion: '0.5.0' }).outdated, true);
  assert.equal(toPublic({ ...row, version: '0.5.0' }, { online: true, masterVersion: '0.5.0' }).outdated, false);
  assert.equal(toPublic({ ...row, version: null }, { online: false, masterVersion: '0.5.0' }).outdated, false);
});

test('licence enterprise émise avant la fonctionnalité (sans « satellites » dans la clé) : accordée d\'office ; pro : jamais', async (t) => {
  const { app, call } = await setup(); t.after(() => app.close());
  await call('POST', '/api/system/license/activate', { key: mint('enterprise', ['ai-copilot', 'report-builder']) });
  const st = (await call('GET', '/api/system/license')).json();
  assert.ok(st.features.includes('satellites'));
  assert.equal((await call('POST', '/api/system/satellites', { name: 'Lyon' })).statusCode, 201);
});

test('mise à jour pilotée : demande au satellite (tag de la version du maître), erreurs génériques, état conservé, audit', async (t) => {
  const { app, call, op, url, dataDir, repos } = await setup(); t.after(() => { app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site A' })).json();
  const masterVersion = (await import('../satellite/version.js')).readProductVersion();
  const upd = (token) => call('POST', `/api/system/satellites/${satellite.id}/update`, undefined, token);

  assert.equal((await upd()).statusCode, 503, 'hors ligne');
  const agent = createSatelliteAgent({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir, version: '0.0.1', log: {}, heartbeatMs: 100 });
  let asked = null; let fail = null;
  agent.handle('selfUpdate', async (msg) => { asked = msg; if (fail) throw Object.assign(new Error(fail), { code: fail }); return { ok: true, result: { tag: msg.tag, version: masterVersion } }; });
  agent.start(); t.after(() => agent.stop());
  assert.ok(await until(async () => (await call('GET', '/api/system/satellites')).json().items[0].version === '0.0.1'));

  assert.equal((await upd(op)).statusCode, 403, 'admin uniquement');
  const ok = await upd();
  assert.equal(ok.statusCode, 202, ok.body);
  assert.deepEqual(asked, { tag: `v${masterVersion}` }, 'le maître ne désigne que sa propre version');
  fail = 'UPDATE_IN_PROGRESS';
  const busy = await upd(); assert.deepEqual([busy.statusCode, busy.json().error], [409, 'UPDATE_IN_PROGRESS']);
  fail = 'CHECKSUM_MISMATCH';
  const bad = await upd(); assert.deepEqual([bad.statusCode, bad.json().error], [502, 'CHECKSUM_MISMATCH']);
  assert.ok(!/stack|\n/.test(bad.body));

  // État renvoyé par le satellite (borné) : exposé dans la liste, jamais de texte libre.
  agent.send('updateStatus', { step: 'restarting', status: 'running', percent: 90, to: masterVersion, message: 'secret détaillé' });
  assert.ok(await until(async () => (await call('GET', '/api/system/satellites')).json().items[0].update?.percent === 90));
  const row = (await call('GET', '/api/system/satellites')).json().items[0];
  assert.deepEqual([row.update.status, row.update.step, row.update.to, row.update.code], ['running', 'restarting', masterVersion, null]);
  agent.send('updateStatus', { step: 'rolled_back', status: 'rolled_back', percent: 0, to: masterVersion, code: 'HEALTHCHECK_FAILED' });
  assert.ok(await until(async () => (await call('GET', '/api/system/satellites')).json().items[0].update?.status === 'rolled_back'));

  // Déjà à la version du maître : refusé sans solliciter le satellite.
  agent.stop(); asked = null;
  const same = createSatelliteAgent({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, dataDir, version: masterVersion, log: {}, heartbeatMs: 100 });
  same.handle('selfUpdate', async (msg) => { asked = msg; return { ok: true, result: {} }; });
  same.start(); t.after(() => same.stop());
  assert.ok(await until(async () => (await call('GET', '/api/system/satellites')).json().items[0].version === masterVersion));
  const same409 = await upd(); assert.deepEqual([same409.statusCode, same409.json().error], [409, 'ALREADY_UP_TO_DATE']);
  assert.equal(asked, null);
  assert.deepEqual(repos.audit._all.filter((a) => a.action === 'satellite.update').map((a) => a.outcome), ['failure', 'success', 'failure', 'failure']); // hors ligne, ok, 2 refus du satellite
});

test('canal satellite : TLS sur port dédié, rien sur le port web, empreinte erronée refusée avant tout jeton', async (t) => {
  const { app, call, url, fingerprint, dataDir } = await setup(); t.after(() => { app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site TLS' })).json();
  assert.notEqual(app.satellite.port, app.server.address().port);
  // Le port web n'expose pas l'espace de noms /satellite (connexion refusée, jeton jamais traité).
  const webUrl = `http://127.0.0.1:${app.server.address().port}`;
  const { io } = await import('socket.io-client');
  const onWeb = io(`${webUrl}/satellite`, { path: '/socket.io', auth: { enrollToken }, transports: ['websocket'], reconnection: false });
  t.after(() => onWeb.disconnect());
  const webErr = await new Promise((res) => { onWeb.on('connect', () => res('connected')); onWeb.on('connect_error', (e) => res(e.message)); });
  assert.notEqual(webErr, 'connected');
  // Le port dédié ne sert que le WebSocket : HTTP → 404.
  const https = await import('node:https');
  const status = await new Promise((res, rej) => https.get(`${url}/api/health`, { rejectUnauthorized: false }, (r) => { r.resume(); res(r.statusCode); }).on('error', rej));
  assert.equal(status, 404);
  // Empreinte erronée : l'agent n'atteint jamais le hub, donc aucun jeton d'enrôlement n'est présenté.
  const bad = createSatelliteAgent({ masterUrl: url, masterFingerprint: `sha256:${'0'.repeat(64)}`, enrollToken, dataDir, log: {}, heartbeatMs: 100 }).start(); t.after(() => bad.stop());
  assert.ok(await until(() => bad.status.lastError === 'fingerprint_mismatch'));
  assert.equal(bad.status.connected, false);
  assert.equal((await call('GET', '/api/system/satellites')).json().items[0].status, 'pending'); // jeton intact
  // Sans empreinte, un certificat auto-signé est refusé par la validation standard.
  const noPin = createSatelliteAgent({ masterUrl: url, enrollToken, dataDir, log: {}, heartbeatMs: 100 }).start(); t.after(() => noPin.stop());
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(noPin.status.connected, false);
  // Bonne empreinte : connecté.
  const good = createSatelliteAgent({ masterUrl: url, masterFingerprint: fingerprint, enrollToken, dataDir, log: {}, heartbeatMs: 100 }).start(); t.after(() => good.stop());
  assert.ok(await until(() => good.status.connected && good.status.enrolled));
});

test('hôte Docker lié : admin seulement, hôte inconnu refusé, retrait permis ; MANUAL_REQUIRED sans lien reste 409', async (t) => {
  const { app, call, op, url, dataDir } = await setup(); t.after(() => { app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  await call('POST', '/api/system/license/activate', { key: mint('enterprise') });
  const { satellite, enrollToken } = (await call('POST', '/api/system/satellites', { name: 'Site D' })).json();
  const link = (body, token) => call('PUT', `/api/system/satellites/${satellite.id}/docker-host`, body, token);
  assert.equal((await link({ dockerHostId: null }, op)).statusCode, 403);
  const unknown = await link({ dockerHostId: 'nope' });
  assert.deepEqual([unknown.statusCode, unknown.json().error], [400, 'INVALID_DOCKER_HOST']);
  const cleared = await link({ dockerHostId: null });
  assert.equal(cleared.statusCode, 200); assert.equal(cleared.json().dockerHostId, null);

  const agent = createSatelliteAgent({ masterUrl: url, masterFingerprint: app.satellite.fingerprint, enrollToken, dataDir, version: '0.0.1', log: {}, heartbeatMs: 100 });
  agent.handle('selfUpdate', async () => { throw Object.assign(new Error('MANUAL_REQUIRED'), { code: 'MANUAL_REQUIRED' }); });
  agent.start(); t.after(() => agent.stop());
  assert.ok(await until(async () => (await call('GET', '/api/system/satellites')).json().items[0].version === '0.0.1'));
  const r = await call('POST', `/api/system/satellites/${satellite.id}/update`);
  assert.deepEqual([r.statusCode, r.json().error], [409, 'MANUAL_REQUIRED'], 'non lié : pas de repli');
});
