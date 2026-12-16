// Coffre-fort de bout en bout : vrai serveur, vrais manifestes, dépôts en mémoire.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';
import { hashPassword } from '../auth/password.js';
import { base32Decode, generateSecret, hotp } from '../auth/totp.js';
import { classify } from '../../../../modules/incident-center/backend/classify.js';
import { createExpiryWatcher } from './expiryWatcher.js';
import { createMemoryVaultRepo } from './repo.js';

const crypto = createCrypto({ masterKey: 'd'.repeat(64) });
const SECRET = 'SENTINELLE-http-9431';
const PWD = 'correct-horse';
const targets = [];
let app; let repos; let admin; let operator; let viewer; let cred; let blind; let inst;

const as = (headers, method, url, payload) => app.inject({ method, url, headers, ...(payload !== undefined ? { payload } : {}) });
async function login(email, role) {
  await repos.users.create({ email, passwordHash: await hashPassword(PWD), role });
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PWD } });
  return { authorization: `Bearer ${r.json().accessToken}` };
}
const newCred = (label, extra = {}) => as(admin, 'POST', '/api/vault/credentials', { type: 'username_password', label, secretPayload: { username: 'svc_pg', password: SECRET }, ...extra });

before(async () => {
  repos = memoryRepos();
  const config = { ...loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' }), schedulerEnabled: false, loginRateLimit: 100 };
  const pg = {
    withPool: async (t, fn) => { targets.push(t); const q = async () => ({ rows: [] }); return fn({ query: q, readOnlyQuery: q, utility: q }); },
    close: async () => {},
  };
  app = await buildServer({ withDb: false, repos, config, crypto, connectorOverrides: { pg } });
  admin = await login('admin@t.local', 'admin');
  operator = await login('op@t.local', 'operator');
  viewer = await login('viewer@t.local', 'viewer');
  cred = (await newCred('Compte PG')).json();
  blind = (await newCred('Compte PG blind', { accessControl: { allowBlindUseForOperators: true, allowedTargets: ['10.1.0.0/16'] } })).json();
  inst = (await as(admin, 'POST', '/api/instances', { moduleId: 'postgres-manager', name: 'PG-1', config: { instanceName: 'PG-1', host: '10.1.2.3' }, vaultBindings: { auth: cred.id } })).json();
});
after(() => app.close());

test('une instance réelle se crée sans mot de passe local et se résout au runtime', async () => {
  assert.deepEqual(inst.vaultBindings, { auth: cred.id });
  assert.equal(inst.config.username, 'svc_pg');
  const run = await app.modules.service.getDecrypted(inst.id, 'postgres-manager');
  assert.equal(run.config.password, SECRET);
});

test('aucune réponse GET ne contient le secret ni encryptedPayload', async () => {
  for (const url of ['/api/vault/credentials', `/api/vault/credentials/${cred.id}/usage`, '/api/instances', `/api/instances/${inst.id}`, '/api/export', '/api/events', '/api/vault/audit']) {
    const r = await as(admin, 'GET', url);
    assert.equal(r.statusCode, 200, url);
    assert.ok(!r.body.includes(SECRET) && !r.body.includes('encryptedPayload'), url);
  }
});

test('usageCount et liste des instances liées', async () => {
  const list = (await as(admin, 'GET', '/api/vault/credentials')).json();
  assert.equal(list.find((c) => c.id === cred.id).usageCount, 1);
  assert.deepEqual((await as(admin, 'GET', `/api/vault/credentials/${cred.id}/usage`)).json(), [{ instanceId: inst.id, moduleId: 'postgres-manager', name: 'PG-1', enabled: true }]);
});

test('sans JWT : 401 ; viewer : 403 partout', async () => {
  assert.equal((await as({}, 'GET', '/api/vault/credentials')).statusCode, 401);
  for (const [m, url, body] of [['GET', '/api/vault/credentials'], ['POST', `/api/vault/credentials/${cred.id}/reveal`, {}], ['POST', '/api/vault/generate', { kind: 'password' }], ['DELETE', `/api/vault/credentials/${cred.id}`]]) {
    assert.equal((await as(viewer, m, url, body)).statusCode, 403, `${m} ${url}`);
  }
});

test('operator : ne voit que les entrées ouvertes, Blind-Use sans révélation', async () => {
  const list = (await as(operator, 'GET', '/api/vault/credentials')).json();
  assert.deepEqual(list.map((c) => [c.id, c.canReveal, c.canUse]), [[blind.id, false, true]]);
  const r = await as(operator, 'POST', `/api/vault/credentials/${blind.id}/reveal`, {});
  assert.equal(r.statusCode, 403);
  assert.ok(!r.body.includes(SECRET));
  assert.equal((await as(operator, 'POST', `/api/vault/credentials/${cred.id}/reveal`, {})).statusCode, 404);
  assert.equal((await as(operator, 'PUT', `/api/vault/credentials/${blind.id}`, { label: 'pris' })).statusCode, 403);
  assert.equal((await as(operator, 'DELETE', `/api/vault/credentials/${blind.id}`)).statusCode, 403);
  assert.equal((await as(operator, 'GET', '/api/vault/audit')).statusCode, 403);
});

test('operator : peut créer sa propre entrée, pas en fixer les droits', async () => {
  const bad = await as(operator, 'POST', '/api/vault/credentials', { type: 'secure_note', label: 'x', secretPayload: { content: 'c' }, accessControl: { allowedTargets: ['0.0.0.0/0'] } });
  assert.equal(bad.statusCode, 403);
  const own = await as(operator, 'POST', '/api/vault/credentials', { type: 'secure_note', label: 'ma note', secretPayload: { content: 'c' } });
  assert.equal(own.statusCode, 201);
  assert.equal((await as(operator, 'DELETE', `/api/vault/credentials/${own.json().id}`)).statusCode, 200);
});

test('PUT vault-bindings : operator accepté dans la cible autorisée, refusé hors cible, rien d\'autre modifié', async () => {
  const ok = await as(operator, 'PUT', `/api/instances/${inst.id}/vault-bindings`, { vaultBindings: { auth: blind.id }, config: { host: '6.6.6.6' }, name: 'volé' });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().config.host, '10.1.2.3');
  assert.equal(ok.json().name, 'PG-1');
  const out = (await as(admin, 'POST', '/api/instances', { moduleId: 'postgres-manager', name: 'PG-ext', config: { instanceName: 'PG-ext', host: '6.6.6.6', username: 'u', password: 'local' } })).json();
  const denied = await as(operator, 'PUT', `/api/instances/${out.id}/vault-bindings`, { vaultBindings: { auth: blind.id } });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().error, 'VAULT_TARGET_NOT_ALLOWED');
  assert.equal((await as(operator, 'PATCH', `/api/instances/${inst.id}`, { config: { host: '6.6.6.6' } })).statusCode, 403);
  assert.equal((await as(viewer, 'PUT', `/api/instances/${inst.id}/vault-bindings`, { vaultBindings: { auth: blind.id } })).statusCode, 403);
  assert.equal((await as(admin, 'PUT', `/api/instances/${inst.id}/vault-bindings`, { vaultBindings: { auth: cred.id } })).statusCode, 200);
});

test('suppression : 409 CREDENTIAL_IN_USE avec les instances liées', async () => {
  const r = await as(admin, 'DELETE', `/api/vault/credentials/${cred.id}`);
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().error, 'CREDENTIAL_IN_USE');
  assert.equal(r.json().instances[0].name, 'PG-1');
});

test('rotation par PUT : visible au déchiffrement suivant', async () => {
  const r = await as(admin, 'PUT', `/api/vault/credentials/${cred.id}`, { secretPayload: { username: 'svc_pg2', password: `${SECRET}-v2` } });
  assert.equal(r.statusCode, 200);
  assert.ok(!r.body.includes(SECRET));
  const run = await app.modules.service.getDecrypted(inst.id);
  assert.equal(run.config.password, `${SECRET}-v2`);
  assert.equal(run.config.username, 'svc_pg2');
});

test('test-connection : liaison résolue côté serveur pour un admin, refusée aux autres', async () => {
  const body = { host: '10.1.9.9', port: 5432, defaultDatabase: 'postgres', sslMode: 'disable', vaultBindings: { auth: cred.id } };
  targets.length = 0;
  const r = await as(admin, 'POST', '/api/modules/postgres-manager/test-connection', body);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(targets.at(-1)?.password, `${SECRET}-v2`);
  assert.equal(targets.at(-1)?.username, 'svc_pg2');
  assert.ok(!r.body.includes(SECRET));
  targets.length = 0;
  assert.equal((await as(operator, 'POST', '/api/modules/postgres-manager/test-connection', body)).statusCode, 403);
  assert.equal(targets.length, 0);
  assert.ok(repos.vaultAudit._all.some((a) => a.action === 'TEST' && a.credentialId === cred.id));
});

test('révélation admin : secret renvoyé sans cache, audit complet, y compris les refus', async () => {
  const r = await as(admin, 'POST', `/api/vault/credentials/${cred.id}/reveal`, {});
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.json().secretPayload.password, `${SECRET}-v2`);
  const rows = (await as(admin, 'GET', '/api/vault/audit?action=REVEAL')).json();
  assert.ok(rows.some((x) => x.outcome === 'success' && x.username === 'admin@t.local' && x.credentialLabel === 'Compte PG' && x.ipAddress));
  assert.ok(rows.some((x) => x.outcome === 'failure' && x.username === 'op@t.local' && x.reason === 'VAULT_FORBIDDEN'));
  assert.ok(!JSON.stringify(repos.vaultAudit._all).includes(SECRET));
});

test('révélation : si l\'audit ne peut pas être écrit, le secret n\'est pas renvoyé', async () => {
  const insert = repos.vaultAudit.insert;
  repos.vaultAudit.insert = async () => { throw new Error('mongo indisponible'); };
  try {
    const r = await as(admin, 'POST', `/api/vault/credentials/${cred.id}/reveal`, {});
    assert.equal(r.statusCode, 503);
    assert.ok(!r.body.includes(SECRET));
  } finally { repos.vaultAudit.insert = insert; }
});

test('révélation avec 2FA exigé : sans code, mauvais code, bon code, code rejoué', async () => {
  const user = await repos.users.findByEmail('admin@t.local');
  const secret = generateSecret();
  user.twoFactor = { enabled: true, secretEncrypted: crypto.encrypt(secret, `user:${user._id}:totp`), lastStep: -1, backupCodes: [] };
  assert.equal((await as(admin, 'PATCH', '/api/system/settings', { security: { requireTotpForVaultReveal: true } })).statusCode, 200);
  const reveal = (body) => as(admin, 'POST', `/api/vault/credentials/${cred.id}/reveal`, body);
  assert.equal((await reveal({})).json().error, 'VAULT_TOTP_REQUIRED');
  const code = hotp(base32Decode(secret), Math.floor(Date.now() / 30000));
  const wrong = code === '000000' ? '111111' : '000000';
  assert.equal((await reveal({ totpCode: wrong })).json().error, 'VAULT_TOTP_INVALID');
  assert.equal((await reveal({ totpCode: code })).statusCode, 200);
  assert.equal((await reveal({ totpCode: code })).json().error, 'VAULT_TOTP_INVALID');
});

test('générateur : mot de passe et paire de clés, audités', async () => {
  const p = await as(admin, 'POST', '/api/vault/generate', { kind: 'password', length: 40 });
  assert.equal(p.json().password.length, 40);
  const k = await as(operator, 'POST', '/api/vault/generate', { kind: 'ssh_key', algorithm: 'ed25519' });
  assert.match(k.json().publicKey, /^ssh-ed25519 /);
  assert.equal(repos.vaultAudit._all.filter((a) => a.action === 'GENERATE').length, 2);
});

test('expiration : événement persisté dès la modification, sans secret', async () => {
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString();
  assert.equal((await as(admin, 'PUT', `/api/vault/credentials/${cred.id}`, { expiresAt: soon })).statusCode, 200);
  const ev = repos.events._all.find((e) => e.type === 'core.vault.credential_expiring');
  assert.equal(ev.payload.entity.id, cred.id);
  assert.equal(ev.severity, 'warning');
  assert.ok(!JSON.stringify(repos.events._all).includes(SECRET));
});

test('expiration : une seule émission par état, redémarrage compris ; rétablissement après renouvellement', async () => {
  const repo = createMemoryVaultRepo();
  const events = []; const bus = { emit: (e) => events.push(e) };
  let t = Date.parse('2030-01-01');
  const day = 86_400_000;
  await repo.insert({ id: 'c1', label: 'Cert', expiresAt: new Date(t + 30 * day), rotationReminderDays: null, notified: null });
  const w = () => createExpiryWatcher({ repo, bus, now: () => t });
  await w().tick(); assert.deepEqual(events, []);
  t += 17 * day; await w().tick(); await w().tick();
  t += 20 * day; await w().tick();
  await repo.update('c1', { expiresAt: new Date(t + 365 * day) }); await w().tick();
  assert.deepEqual(events.map((e) => [e.type, e.severity]), [
    ['core.vault.credential_expiring', 'warning'], ['core.vault.credential_expired', 'critical'], ['core.vault.credential_restored', 'info'],
  ]);
  const c = events.map((e) => classify(e));
  assert.deepEqual(c.map((x) => [x.kind, x.ruleKey, x.entityId]), [['alert', 'vault-credential', 'c1'], ['alert', 'vault-credential', 'c1'], ['recovery', 'vault-credential', 'c1']]);
});
