// Extension navigateur de bout en bout : vrai serveur, dépôts en mémoire.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';
import { hashPassword } from '../auth/password.js';
import { urlMatches, normalizeUrl } from '../vault/urls.js';
import { readProductVersion } from '../satellite/version.js';
import { crc32Fallback } from '../system/zip.js';

const crypto = createCrypto({ masterKey: 'e'.repeat(64) });
const SECRET = 'SENTINELLE-ext-7711';
const PWD = 'correct-horse';
const ORIGIN = 'https://nas.maison.lan';
let app; let repos; let admin; let viewer;

let ip = 0; // une adresse par appel : les plafonds de débit ne sont pas l'objet de ces tests
const call = (headers, method, url, payload) => app.inject({ method, url, headers, remoteAddress: `10.9.${Math.floor(++ip / 250)}.${ip % 250}`, ...(payload !== undefined ? { payload } : {}) });
const setSettings = (security) => { app.systemSettings = { get: () => ({ security }) }; };

async function login(email, role) {
  await repos.users.create({ email, passwordHash: await hashPassword(PWD), role });
  const r = await call({}, 'POST', '/api/auth/login', { email, password: PWD });
  return { authorization: `Bearer ${r.json().accessToken}` };
}
const pairingCode = async (who) => (await call(who, 'POST', '/api/auth/extension/pairing-code')).json().code;
async function pair(who) {
  const r = await call({}, 'POST', '/api/extension/v1/pair', { code: await pairingCode(who), label: 'Firefox' });
  assert.equal(r.statusCode, 201, r.body);
  return { authorization: `Bearer ${r.json().token}` };
}

before(async () => {
  repos = memoryRepos();
  const config = { ...loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' }), schedulerEnabled: false, loginRateLimit: 100 };
  app = await buildServer({ withDb: false, repos, config, crypto });
  admin = await login('admin@t.local', 'admin');
  viewer = await login('lea@t.local', 'viewer');
});
after(() => app.close());

test('correspondance : hôte, port, sous-domaine, schéma', () => {
  assert.ok(urlMatches('https://exemple.fr', 'https://exemple.fr'));
  assert.ok(urlMatches('https://exemple.fr/login', 'https://compte.exemple.fr'));
  assert.ok(urlMatches('http://exemple.fr', 'https://exemple.fr'));
  assert.ok(urlMatches('http://192.168.1.5:8080', 'http://192.168.1.5:8080'));
  for (const [saved, page] of [
    ['https://exemple.fr', 'http://exemple.fr'], ['https://exemple.fr', 'https://exemple.fr.pirate.net'], ['https://exemple.fr', 'https://pirateexemple.fr'],
    ['https://compte.exemple.fr', 'https://exemple.fr'], ['http://192.168.1.5:8080', 'http://192.168.1.5:9090'], ['http://192.168.1.5', 'http://1.192.168.1.5'],
    ['https://lan', 'https://nas.lan'], ['https://exemple.fr', 'null'], ['https://exemple.fr', 'file://exemple.fr'],
  ]) assert.ok(!urlMatches(saved, page), `${saved} ${page}`);
  assert.equal(normalizeUrl('exemple.fr/a?jeton=1#x'), 'https://exemple.fr/a');
  assert.equal(normalizeUrl('https://u:p@exemple.fr'), null);
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
});

test('désactivée par défaut', async () => {
  assert.equal((await call(viewer, 'POST', '/api/auth/extension/pairing-code')).statusCode, 403);
  assert.equal((await call({}, 'POST', '/api/extension/v1/pair', { code: 'aaaa-bbbb-cccc' })).statusCode, 403);
  setSettings({ allowBrowserExtension: true });
});

test('code d\'appairage : usage unique, expiré ou inconnu refusé', async () => {
  const code = await pairingCode(viewer);
  assert.equal((await call({}, 'POST', '/api/extension/v1/pair', { code: code.toUpperCase() })).statusCode, 201);
  assert.equal((await call({}, 'POST', '/api/extension/v1/pair', { code })).statusCode, 401);
  const old = await pairingCode(viewer);
  for (const row of repos.extensionDevices._pairings.values()) row.expiresAt = new Date(Date.now() - 1);
  assert.equal((await call({}, 'POST', '/api/extension/v1/pair', { code: old })).statusCode, 401);
});

test('jeton d\'appareil : rien hors de /api/extension/v1, jeton de session refusé dedans', async () => {
  const dev = await pair(viewer);
  assert.equal((await call(dev, 'GET', '/api/extension/v1/status')).statusCode, 200);
  for (const url of ['/api/vault/credentials', '/api/auth/me', '/api/instances', '/api/auth/extension']) assert.equal((await call(dev, 'GET', url)).statusCode, 401, url);
  assert.equal((await call(viewer, 'GET', '/api/extension/v1/status')).statusCode, 401);
  assert.equal((await call({}, 'GET', `/api/extension/v1/matches?origin=${ORIGIN}`)).statusCode, 401);
});

test('enregistrer, proposer, remplir : origine revérifiée et auditée', async () => {
  const dev = await pair(viewer);
  const created = await call(dev, 'POST', '/api/extension/v1/credentials', { origin: ORIGIN, username: 'lea', password: SECRET });
  assert.equal(created.statusCode, 201, created.body);
  assert.ok(!created.body.includes(SECRET));
  const { id } = created.json();
  const matches = (await call(dev, 'GET', `/api/extension/v1/matches?origin=${encodeURIComponent(ORIGIN)}`)).json();
  assert.deepEqual(matches.map((m) => [m.id, m.username]), [[id, 'lea']]);
  assert.deepEqual((await call(dev, 'GET', '/api/extension/v1/matches?origin=https%3A%2F%2Fpirate.net')).json(), []);
  assert.equal((await call(dev, 'POST', '/api/extension/v1/fill', { id, origin: 'https://pirate.net' })).statusCode, 403);
  const filled = await call(dev, 'POST', '/api/extension/v1/fill', { id, origin: ORIGIN });
  assert.equal(filled.json().password, SECRET);
  assert.equal(filled.headers['cache-control'], 'no-store');
  const log = (await call(admin, 'GET', '/api/vault/audit?action=AUTOFILL')).json();
  assert.ok(log.some((r) => r.outcome === 'success') && log.some((r) => r.reason === 'ORIGIN_MISMATCH'));
  assert.ok(log.every((r) => r.credentialLabel === null && r.origin === null), 'entrée privée : rien pour l\'administrateur');
  // L'extension de l'administrateur ne voit pas l'entrée privée du lecteur.
  const adminDev = await pair(admin);
  assert.deepEqual((await call(adminDev, 'GET', `/api/extension/v1/matches?origin=${encodeURIComponent(ORIGIN)}`)).json(), []);
  assert.equal((await call(adminDev, 'POST', '/api/extension/v1/fill', { id, origin: ORIGIN })).statusCode, 404);
});

test('mise à jour du mot de passe : seulement pour le bon site, TOTP conservé, refusée si liée à une instance', async () => {
  const dev = await pair(viewer);
  const { id } = (await call(viewer, 'POST', '/api/vault/credentials', { type: 'username_password', label: 'otp', urls: ['https://site.example'], secretPayload: { username: 'l', password: 'a' }, totp: { totpSecret: 'JBSWY3DPEHPK3PXP' } })).json();
  assert.equal((await call(dev, 'PUT', `/api/extension/v1/credentials/${id}`, { origin: 'https://pirate.net', password: 'z' })).statusCode, 403);
  assert.equal((await call(dev, 'PUT', `/api/extension/v1/credentials/${id}`, { origin: 'https://site.example', password: 'nouveau' })).statusCode, 200);
  const got = (await call(dev, 'POST', '/api/extension/v1/fill', { id, origin: 'https://site.example' })).json();
  assert.equal(got.password, 'nouveau');
  assert.match(got.totp, /^\d{6}$/);
  assert.equal((await call(dev, 'PUT', `/api/extension/v1/credentials/${id}`, { origin: 'https://autre.example', addUrl: true })).statusCode, 200);
  repos.instances._all.push({ _id: 'i9', moduleId: 'm', name: 'x', vaultBindings: { ssh: id } });
  assert.equal((await call(dev, 'PUT', `/api/extension/v1/credentials/${id}`, { origin: 'https://site.example', password: 'z' })).statusCode, 409);
  repos.instances._all.pop();
});

test('audit indisponible : aucun secret', async () => {
  const dev = await pair(viewer);
  const [m] = (await call(dev, 'GET', `/api/extension/v1/matches?origin=${encodeURIComponent(ORIGIN)}`)).json();
  const { insert } = repos.vaultAudit;
  repos.vaultAudit.insert = async () => { throw new Error('panne'); };
  try {
    const r = await call(dev, 'POST', '/api/extension/v1/fill', { id: m.id, origin: ORIGIN });
    assert.equal(r.statusCode, 503);
    assert.ok(!r.body.includes(SECRET));
  } finally { repos.vaultAudit.insert = insert; }
});

test('2FA exigée à la révélation : l\'appareil doit être déverrouillé', async () => {
  const dev = await pair(viewer);
  const user = await repos.users.findByEmail('lea@t.local');
  await repos.users.update(user._id, { twoFactor: { enabled: true, secretEncrypted: crypto.encrypt('JBSWY3DPEHPK3PXP', `user:${user._id}:totp`) } });
  setSettings({ allowBrowserExtension: true, requireTotpForVaultReveal: true });
  try {
    const [m] = (await call(dev, 'GET', `/api/extension/v1/matches?origin=${encodeURIComponent(ORIGIN)}`)).json();
    assert.equal((await call(dev, 'POST', '/api/extension/v1/fill', { id: m.id, origin: ORIGIN })).statusCode, 423);
    assert.equal((await call(dev, 'POST', '/api/extension/v1/unlock', { totpCode: '000000' })).statusCode, 403);
    const [row] = [...repos.extensionDevices._devices.values()].slice(-1);
    row.unlockedUntil = new Date(Date.now() + 60_000);
    assert.equal((await call(dev, 'POST', '/api/extension/v1/fill', { id: m.id, origin: ORIGIN })).statusCode, 200);
  } finally {
    await repos.users.update(user._id, { twoFactor: { enabled: false } });
    setSettings({ allowBrowserExtension: true });
  }
});

test('révocation : par le titulaire, par l\'administrateur, par changement de jeton de compte, par le réglage', async () => {
  const dev = await pair(viewer);
  const list = (await call(viewer, 'GET', '/api/auth/extension')).json().devices;
  assert.ok(!JSON.stringify(list).includes('tokenHash'));
  assert.equal((await call(admin, 'DELETE', `/api/auth/extension/devices/${list[0].id}`)).statusCode, 404, 'pas l\'appareil d\'un autre');
  assert.equal((await call(viewer, 'DELETE', `/api/auth/extension/devices/${list[0].id}`)).statusCode, 200);
  assert.equal((await call(dev, 'GET', '/api/extension/v1/status')).statusCode, 401);

  const user = await repos.users.findByEmail('lea@t.local');
  const second = await pair(viewer);
  const [d] = (await call(admin, 'GET', `/api/system/users/${user._id}/extension-devices`)).json();
  assert.equal((await call(admin, 'DELETE', `/api/system/users/${user._id}/extension-devices/${d.id}`)).statusCode, 200);
  assert.equal((await call(second, 'GET', '/api/extension/v1/status')).statusCode, 401);

  const third = await pair(viewer);
  setSettings({ allowBrowserExtension: false });
  assert.equal((await call(third, 'GET', '/api/extension/v1/status')).statusCode, 403);
  setSettings({ allowBrowserExtension: true });
  await repos.users.bumpTokenVersion(user._id);
  assert.equal((await call(third, 'GET', '/api/extension/v1/status')).statusCode, 401);
});

test('téléchargement : ZIP à la version du serveur, réservé à une session', async () => {
  setSettings({ allowBrowserExtension: true });
  const version = readProductVersion();
  const who = await login('zip@t.local', 'viewer');
  for (const target of ['chrome', 'firefox']) {
    const r = await call(who, 'GET', `/api/auth/extension/download/${target}`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.headers['content-type'], 'application/zip');
    assert.ok(r.headers['content-disposition'].includes(`ologicos-extension-${target}-${version}.zip`));
    const files = unzip(r.rawPayload);
    const manifest = JSON.parse(files.get('manifest.json'));
    assert.equal(manifest.version, version);
    assert.equal(Boolean(manifest.browser_specific_settings), target === 'firefox');
    for (const f of ['popup.html', 'lib.js', '_locales/fr/messages.json', 'icons/icon-192.png']) assert.ok(files.has(f), f);
    assert.ok(!files.has('package.js'));
  }
  assert.equal((await call({}, 'GET', '/api/auth/extension/download/chrome')).statusCode, 401);
  assert.equal((await call(who, 'GET', '/api/auth/extension/download/safari')).statusCode, 400);
  setSettings({});
  assert.equal((await call(who, 'GET', '/api/auth/extension/download/chrome')).statusCode, 403);
});

test('ZIP : le CRC de repli égale celui de zlib', () => {
  const data = Buffer.from('OlogicOS é');
  assert.equal(crc32Fallback(data), zlib.crc32(data));
});

/** Lecture des entrées non compressées, CRC vérifié. */
function unzip(buffer) {
  const files = new Map();
  for (let at = 0; buffer.readUInt32LE(at) === 0x04034b50;) {
    const size = buffer.readUInt32LE(at + 18); const start = at + 30 + buffer.readUInt16LE(at + 26);
    const data = buffer.subarray(start, start + size);
    assert.equal(buffer.readUInt32LE(at + 14), zlib.crc32(data));
    files.set(buffer.toString('utf8', at + 30, start), data);
    at = start + size;
  }
  return files;
}

