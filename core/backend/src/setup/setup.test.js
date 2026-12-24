import { test } from 'node:test';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { KEY_PREFIX, b64urlEncode, signingInput } from '../licensing/format.js';
import { overridePublicKeyForTests } from '../licensing/publicKey.js';
import { createMemoryLicenseRepo } from '../repos/license.js';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { setupRoutes } from '../routes/setup.js';
import { markSetupCompleted } from './state.js';
import { buildServer, buildSetupServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';
import { ensureDataDir } from '../bootstrap/paths.js';

const masterKey = 'e'.repeat(64);
const crypto = createCrypto({ masterKey });
const SECRET_PW = 'Sup3r-Secret-Pass!';

function modulesDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'olo-mods-'));
  const m = path.join(dir, 'dummy'); mkdirSync(path.join(m, 'backend'), { recursive: true });
  writeFileSync(path.join(m, 'module.json'), JSON.stringify({ id: 'dummy', version: '1.0.0', apiVersion: 1, name: 'n', description: 'd', icon: 'x', category: 'other', connectors: ['rest'],
    instanceConfig: { autoGenerateFromSchema: true, schema: [{ key: 'host', type: 'string', label: 'h', required: true }, { key: 'token', type: 'secret', label: 't', encrypted: true }] } }));
  writeFileSync(path.join(m, 'backend', 'index.js'), 'export function register() {}\n');
  return dir;
}

async function boot({ withAdmin = false } = {}) {
  const repos = memoryRepos();
  if (withAdmin) await repos.users.create({ email: 'old@x.io', passwordHash: await hashPassword('whatever-123'), role: 'admin' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MODULES_DIR: modulesDir(), SCHEDULER_ENABLED: 'false', LOGIN_RATE_LIMIT: '1000' });
  const dataDir = ensureDataDir(mkdtempSync(path.join(tmpdir(), 'olo-data-')));
  const app = await buildServer({ withDb: false, repos, config, crypto, setup: { dataDir, masterKey, setupToken: 'tok-for-tests-123', reload: async () => {}, mongoEnvLocked: () => false } });
  const call = (method, url, payload, headers = {}) => app.inject({ method, url, payload, headers });
  return { app, repos, call, config };
}
const payload = (over = {}) => ({ organizationName: 'Maison', language: 'en', deploymentProfile: 'smb', timezone: 'America/Toronto', admin: { displayName: 'Ada', email: 'Ada@Example.com', password: SECRET_PW }, ...over });
const REMOTE = { 'x-forwarded-for': '203.0.113.7' };

test('status : public, non initialisé, chemin tronqué pour un client distant', async () => {
  const { app, call } = await boot();
  const r = await call('GET', '/api/system/setup/status', undefined, REMOTE);
  assert.equal(r.statusCode, 200);
  const b = r.json();
  assert.equal(b.isInitialized, false); assert.equal(b.mongoConnected, true); assert.equal(b.deploymentMode, 'native'); assert.equal(b.setupTokenRequired, true);
  assert.match(b.dataDir, /^…\//);
  assert.equal((await call('GET', '/api/system/setup/status')).json().setupTokenRequired, false);
  await app.close();
});

test('routes sensibles : jeton requis hors connexion locale', async () => {
  const { app, call } = await boot();
  assert.equal((await call('POST', '/api/system/setup/complete', payload(), REMOTE)).statusCode, 403);
  assert.equal((await call('POST', '/api/system/setup/complete', payload(), REMOTE)).json().error, 'setup_token_required');
  assert.equal((await call('GET', '/api/system/setup/recovery-key', undefined, REMOTE)).statusCode, 403);
  assert.equal((await call('GET', '/api/system/setup/recovery-key', undefined, { ...REMOTE, 'x-setup-token': 'tok-for-tests-123' })).statusCode, 200);
  await app.close();
});

test('complete : crée admin + réglages + instance chiffrée, renvoie une session valide, puis tout /setup/* → 403', async () => {
  const { app, repos, call } = await boot();
  const r = await call('POST', '/api/system/setup/complete', payload({ instances: [{ moduleId: 'dummy', name: 'Box', config: { host: '10.0.0.5', token: 'TOPSECRET-TOKEN' } }] }));
  assert.equal(r.statusCode, 200, r.body);
  const b = r.json();
  assert.ok(b.accessToken); assert.equal(b.user.role, 'admin'); assert.equal(b.user.email, 'ada@example.com'); assert.equal(b.user.locale, 'en');
  assert.ok(!r.body.includes(SECRET_PW) && !r.body.includes('TOPSECRET-TOKEN') && !r.body.includes('passwordHash'));
  assert.ok(String(r.headers['set-cookie']).includes('ologicos_refresh'));
  const me = await call('GET', '/api/auth/me', undefined, { authorization: `Bearer ${b.accessToken}` });
  assert.equal(me.statusCode, 200);
  const inst = repos.instances._all.find((i) => i.moduleId === 'dummy');
  assert.equal(inst.config.host, '10.0.0.5'); assert.ok(inst.secrets.token.ct); assert.ok(!JSON.stringify(inst).includes('TOPSECRET-TOKEN'));
  const s = (await call('GET', '/api/system/settings', undefined, { authorization: `Bearer ${b.accessToken}` })).json().settings;
  assert.equal(s.general.instanceName, 'Maison'); assert.equal(s.general.deploymentProfile, 'smb'); assert.equal(s.general.defaultLanguage, 'en'); assert.equal(s.scheduler.maxConcurrentJobs, 12);
  const st = (await call('GET', '/api/system/setup/status')).json();
  assert.equal(st.isInitialized, true);
  for (const [m, u] of [['POST', '/api/system/setup/complete'], ['POST', '/api/system/setup/test-mongo'], ['POST', '/api/system/setup/network-scan'], ['GET', '/api/system/setup/recovery-key'], ['GET', '/api/system/setup/catalog']]) {
    assert.equal((await call(m, u, m === 'POST' ? payload({ admin: { displayName: 'X', email: 'x@y.io', password: SECRET_PW } }) : undefined)).statusCode, 403, `${m} ${u}`);
  }
  assert.equal(repos.users._all?.length ?? (await repos.users.list()).length, 1);
  await app.close();
});

test('complete : mot de passe faible, instance invalide → rien n\'est créé (rollback) et le verrou est relâché', async () => {
  const { app, repos, call } = await boot();
  assert.equal((await call('POST', '/api/system/setup/complete', payload({ admin: { displayName: 'A', email: 'a@b.io', password: 'short' } }))).json().error, 'weak_password');
  const bad = await call('POST', '/api/system/setup/complete', payload({ instances: [{ moduleId: 'dummy', name: 'Box', config: {} }] })); // host requis manquant
  assert.equal(bad.statusCode, 400); assert.equal(bad.json().error, 'instance_invalid');
  assert.equal((await repos.users.list()).length, 0); assert.equal(repos.instances._all.length, 0);
  assert.equal((await call('GET', '/api/system/setup/status')).json().isInitialized, false);
  assert.equal((await call('POST', '/api/system/setup/complete', payload())).statusCode, 200, 'une nouvelle tentative réussit');
  await app.close();
});

test('complete : module inconnu refusé ; appels concurrents → un seul administrateur', async () => {
  const { app, repos, call } = await boot();
  assert.equal((await call('POST', '/api/system/setup/complete', payload({ instances: [{ moduleId: 'nope', name: 'x' }] }))).json().error, 'unknown_module');
  const rs = await Promise.all([1, 2, 3].map((i) => call('POST', '/api/system/setup/complete', payload({ admin: { displayName: `A${i}`, email: `a${i}@x.io`, password: SECRET_PW } }))));
  assert.equal(rs.filter((r) => r.statusCode === 200).length, 1, rs.map((r) => r.statusCode).join());
  assert.equal((await repos.users.list()).length, 1);
  await app.close();
});

test('installation existante (admin déjà présent, ex. ADMIN_EMAIL) : assistant jamais proposé', async () => {
  const { app, call } = await boot({ withAdmin: true });
  assert.equal((await call('GET', '/api/system/setup/status')).json().isInitialized, true);
  assert.equal((await call('POST', '/api/system/setup/complete', payload())).statusCode, 403);
  await app.close();
});

test('serveur setup-only (Mongo absent) : santé 200, statut non initialisé, complete → 503, test-mongo → code générique sans URI', async () => {
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', FRONTEND_DIR: '' });
  const dataDir = ensureDataDir(mkdtempSync(path.join(tmpdir(), 'olo-data-')));
  const app = await buildSetupServer({ config, setup: { dataDir, masterKey, setupToken: 'tok-for-tests-123', reload: async () => {}, mongoEnvLocked: () => false } });
  assert.equal((await app.inject({ method: 'GET', url: '/api/health' })).statusCode, 200);
  const st = (await app.inject({ method: 'GET', url: '/api/system/setup/status' })).json();
  assert.equal(st.isInitialized, false); assert.equal(st.mongoConnected, false);
  assert.equal((await app.inject({ method: 'POST', url: '/api/system/setup/complete', payload: payload() })).statusCode, 503);
  const t = await app.inject({ method: 'POST', url: '/api/system/setup/test-mongo', payload: { uri: 'mongodb://user:SECRETPW@127.0.0.1:1/?serverSelectionTimeoutMS=300' } });
  assert.equal(t.json().ok, false); assert.ok(['TIMEOUT', 'AUTH', 'UNKNOWN'].includes(t.json().code)); assert.ok(!t.body.includes('SECRETPW'));
  assert.equal((await app.inject({ method: 'POST', url: '/api/system/setup/test-mongo', payload: { uri: 'http://evil' } })).statusCode, 400);
  await app.close();
});

// ── Verrou indépendant de MongoDB : une base en panne ne doit jamais rouvrir l'assistant ──
async function setupOnly(prepare = () => {}) {
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', FRONTEND_DIR: '' });
  const dataDir = ensureDataDir(mkdtempSync(path.join(tmpdir(), 'olo-data-')));
  prepare(dataDir);
  return buildSetupServer({ config, setup: { dataDir, masterKey, setupToken: 'tok-for-tests-123', reload: async () => {}, mongoEnvLocked: () => false } });
}
const keys = (dir) => writeFileSync(path.join(dir, 'secrets', 'keys.json'), JSON.stringify({ masterKey }));
const marker = (name) => (dir) => writeFileSync(path.join(dir, 'config', name), '');
const probe = { method: 'POST', url: '/api/system/setup/test-mongo', payload: { uri: 'mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300' } };

for (const [label, prepare] of [
  ['installation terminée (marqueur)', (d) => { keys(d); marker('setup-completed')(d); }],
  ['installation antérieure aux marqueurs (keys.json seul)', keys],
]) {
  test(`Mongo en panne, ${label} : assistant verrouillé, clé maître jamais servie`, async (t) => {
    const app = await setupOnly(prepare);
    t.after(() => app.close());
    for (const req of [{ method: 'GET', url: '/api/system/setup/recovery-key' }, probe]) {
      for (const headers of [{}, { ...REMOTE, 'x-setup-token': 'tok-for-tests-123' }]) {
        const r = await app.inject({ ...req, headers });
        assert.equal(r.statusCode, 403, `${req.url} → ${r.body}`);
        assert.equal(r.json().error, 'setup_locked');
        assert.ok(!r.body.includes(masterKey));
      }
    }
  });
}

test('Mongo en panne, premier démarrage en cours : test-mongo utilisable, clé maître refusée tant que la base ne répond pas', async (t) => {
  const app = await setupOnly((d) => { keys(d); marker('setup-pending')(d); });
  t.after(() => app.close());
  assert.equal((await app.inject(probe)).statusCode, 200);
  const r = await app.inject({ method: 'GET', url: '/api/system/setup/recovery-key' });
  assert.equal(r.statusCode, 503);
  assert.ok(!r.body.includes(masterKey));
});

test('fin d\'installation : marqueur posé, jeton supprimé, et une base vidée ne rouvre pas l\'assistant', async (t) => {
  const repos = memoryRepos();
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MODULES_DIR: modulesDir(), SCHEDULER_ENABLED: 'false' });
  const dataDir = ensureDataDir(mkdtempSync(path.join(tmpdir(), 'olo-data-')));
  writeFileSync(path.join(dataDir, 'secrets', 'setup-token'), 'tok-for-tests-123\n');
  marker('setup-pending')(dataDir);
  const setup = { dataDir, masterKey, setupToken: 'tok-for-tests-123', reload: async () => {}, mongoEnvLocked: () => false };
  let app = await buildServer({ withDb: false, repos, config, crypto, setup });
  assert.equal((await app.inject({ method: 'POST', url: '/api/system/setup/complete', payload: payload() })).statusCode, 200);
  await app.close();
  assert.ok(existsSync(path.join(dataDir, 'config', 'setup-completed')));
  assert.ok(!existsSync(path.join(dataDir, 'config', 'setup-pending')));
  assert.ok(!existsSync(path.join(dataDir, 'secrets', 'setup-token')));
  app = await buildServer({ withDb: false, repos: memoryRepos(), config, crypto, setup });
  t.after(() => app.close());
  assert.equal((await app.inject({ method: 'GET', url: '/api/system/setup/recovery-key' })).statusCode, 403);
});

/** Faux moteur de catalogue : enregistre les lots demandés, sans réseau ni build. */
function fakeCatalog() {
  const calls = []; let busy = false; let history = [];
  return {
    calls, setBusy: (v) => { busy = v; }, setHistory: (h) => { history = h; },
    init: async () => {}, stop() {}, isBusy: () => busy,
    status: () => ({ running: busy ? { historyId: 'h1', step: 'building', percent: 30 } : null }),
    history: async () => history,
    list: async () => ({
      coreVersion: '0.22.0', blocked: null, running: null, editions: [{ edition: 'homelab', repo: 'o/r', error: null }, { edition: 'pro', repo: 'o/p', error: 'TIMEOUT' }],
      modules: [
        { id: 'file-manager', edition: 'core', required: true },
        { id: 'plex', edition: 'homelab', required: false, name: { fr: 'Plex', en: 'Plex' }, description: { fr: 'd', en: 'd' }, interactions: [], installed: null, local: false, compatible: true, available: { version: '1.0.0', sha: 'a'.repeat(40) }, instances: 0 },
      ],
    }),
    apply: async (batch, opts) => {
      calls.push({ batch, opts });
      if (batch.install.includes('nope')) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND', statusCode: 404, moduleId: 'nope' });
      return { historyId: 'h1' };
    },
  };
}

async function bootWithCatalog() {
  const catalog = fakeCatalog();
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MODULES_DIR: modulesDir(), SCHEDULER_ENABLED: 'false' });
  const dataDir = ensureDataDir(mkdtempSync(path.join(tmpdir(), 'olo-data-')));
  const app = Fastify();
  const service = { isInitialized: async () => false, complete: async () => { throw new Error('unused'); } };
  await app.register(setupRoutes, { config, dataDir, setupToken: 'tok-for-tests-123', masterKey, service, mongoConnected: () => true, modulesDir: config.modulesDir, moduleCatalog: catalog });
  const call = (method, url, payload, headers = {}) => app.inject({ method, url, payload, headers });
  return { app, call, catalog, dataDir };
}

test('modules : modules du cœur exclus, réponse réduite, présélections par profil', async () => {
  const { app, call } = await bootWithCatalog();
  const b = (await call('GET', '/api/system/setup/modules')).json();
  assert.deepEqual(b.modules.map((m) => m.id), ['plex']);
  assert.equal(b.modules[0].installed, false); assert.equal(b.modules[0].sha, 'a'.repeat(40));
  assert.deepEqual(b.errors, [{ edition: 'pro', code: 'TIMEOUT' }]);
  assert.ok(b.presets.homelab.includes('proxmox-ve') && b.presets.msp.includes('automation-engine'));
  await app.close();
});

test('modules : jeton exigé hors local, corps strict, lot transmis au moteur, verrou après installation', async () => {
  const { app, call, catalog, dataDir } = await bootWithCatalog();
  const body = { install: ['plex'], remove: [], expect: { homelab: 'a'.repeat(40) } };
  for (const [m, u] of [['GET', 'modules'], ['POST', 'modules'], ['GET', 'modules/status']]) assert.equal((await call(m, `/api/system/setup/${u}`, m === 'POST' ? body : undefined, REMOTE)).statusCode, 403, `${m} ${u}`);
  for (const bad of [{ install: ['plex'] }, { install: ['../x'], remove: [] }]) assert.equal((await call('POST', '/api/system/setup/modules', bad)).statusCode, 400);
  const ok = await call('POST', '/api/system/setup/modules', body, { ...REMOTE, 'x-setup-token': 'tok-for-tests-123' });
  assert.deepEqual(ok.json(), { historyId: 'h1' });
  assert.deepEqual(catalog.calls[0], { batch: { install: ['plex'], remove: [] }, opts: { actor: 'setup', expect: body.expect } });
  const ko = await call('POST', '/api/system/setup/modules', { install: ['nope'], remove: [] });
  assert.equal(ko.statusCode, 404); assert.deepEqual(ko.json(), { error: 'NOT_FOUND', details: ['nope'] });
  markSetupCompleted(dataDir);
  assert.equal((await call('POST', '/api/system/setup/modules', body)).json().error, 'setup_locked');
  await app.close();
});

test('modules : suivi sans journal, fin refusée pendant un lot', async () => {
  const { app, call, catalog } = await bootWithCatalog();
  catalog.setHistory([{ id: 'r1', actor: 'system', status: 'running', logs: [] }, { id: 'h1', actor: 'setup', status: 'failed', logs: [{ line: 'chemin /secret' }, { line: 'Échec : BUILD_FAILED' }] }]);
  const r = await call('GET', '/api/system/setup/modules/status');
  assert.deepEqual(r.json(), { running: null, last: { historyId: 'h1', status: 'failed', code: 'BUILD_FAILED' } });
  assert.ok(!r.body.includes('secret'));
  catalog.setBusy(true);
  assert.equal((await call('POST', '/api/system/setup/complete', payload())).json().error, 'modules_busy');
  await app.close();
});

// ── Licence saisie dans l'assistant ──
const signer = generateKeyPairSync('ed25519');
function mint(over = {}) {
  const body = b64urlEncode(JSON.stringify({ licenseId: randomUUID(), licensedTo: 'Clinique', tier: 'pro', maxInstances: 25, features: [],
    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), supportUntil: null, ...over }));
  return `${KEY_PREFIX}.${body}.${b64urlEncode(sign(null, signingInput(body), signer.privateKey))}`;
}
async function bootLicensed(t) {
  overridePublicKeyForTests(signer.publicKey.export({ type: 'spki', format: 'pem' }));
  t.after(() => overridePublicKeyForTests(null));
  const ctx = await boot();
  t.after(() => ctx.app.close());
  return ctx;
}
const boxes = (n) => Array.from({ length: n }, (_, i) => ({ moduleId: 'dummy', name: `Box ${i}`, config: { host: `10.0.0.${i + 1}` } }));

test('licence : vérification sans enregistrement, puis activation avant les instances', async (t) => {
  const { repos, call, app } = await bootLicensed(t);
  const key = mint();
  assert.equal((await call('POST', '/api/system/setup/license', { key }, REMOTE)).statusCode, 403);
  const seen = await call('POST', '/api/system/setup/license', { key });
  assert.equal(seen.statusCode, 200, seen.body);
  assert.equal(seen.json().edition, 'pro'); assert.equal(seen.json().maxInstances, 25);
  assert.equal(await repos.license.get(), null);
  const r = await call('POST', '/api/system/setup/complete', payload({ licenseKey: key, instances: boxes(6) }));
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(!r.body.includes(key));
  assert.equal(app.license.getStatus().edition, 'pro');
  assert.equal((await call('POST', '/api/system/setup/license', { key })).statusCode, 403);
});

test('licence : clé invalide ou expirée → code générique, rien n\'est créé', async (t) => {
  const { repos, call } = await bootLicensed(t);
  const old = new Date(Date.now() - 60 * 86_400_000).toISOString();
  for (const [key, code] of [['nope', 'INVALID_LICENSE_FORMAT'], [mint({ expiresAt: old }), 'LICENSE_EXPIRED']]) {
    assert.equal((await call('POST', '/api/system/setup/license', { key })).json().error, code);
    assert.equal((await call('POST', '/api/system/setup/complete', payload({ licenseKey: key }))).json().error, code);
  }
  assert.equal((await repos.users.list()).length, 0);
});

test('licence : échec ultérieur → licence retirée ; sans clé, dépassement du quota → 402', async (t) => {
  const { repos, call, app } = await bootLicensed(t);
  const bad = await call('POST', '/api/system/setup/complete', payload({ licenseKey: mint(), instances: [{ moduleId: 'dummy', name: 'Box', config: {} }] }));
  assert.equal(bad.json().error, 'instance_invalid');
  assert.equal(await repos.license.get(), null);
  assert.equal(app.license.getStatus().edition, 'community');
  const over = await call('POST', '/api/system/setup/complete', payload({ instances: boxes(6) }));
  assert.equal(over.statusCode, 402, over.body);
  assert.equal(over.json().error, 'LICENSE_INSTANCE_LIMIT_REACHED');
  assert.equal((await repos.users.list()).length, 0); assert.equal(repos.instances._all.length, 0);
});
