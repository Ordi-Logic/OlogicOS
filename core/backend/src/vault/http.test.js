// Coffre-fort de bout en bout : vrai serveur, vrais manifestes, dépôts en mémoire.
import { after, before, test as nodeTest } from 'node:test';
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
import { needs } from '../test-module-paths.js';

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

// Tout le scénario repose sur une instance postgres-manager (module d'une édition optionnelle).
const test = (name, fn) => nodeTest(name, needs('postgres-manager'), fn);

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

test('sans JWT : 401 ; viewer : rien des entrées d\'autrui', async () => {
  assert.equal((await as({}, 'GET', '/api/vault/credentials')).statusCode, 401);
  assert.deepEqual((await as(viewer, 'GET', '/api/vault/credentials')).json(), []);
  for (const [status, m, url, body] of [[404, 'POST', `/api/vault/credentials/${cred.id}/reveal`, {}], [404, 'DELETE', `/api/vault/credentials/${cred.id}`],
    [403, 'GET', `/api/vault/credentials/${cred.id}/usage`], [403, 'GET', '/api/vault/audit'], [403, 'POST', '/api/vault/generate', { kind: 'ssh_key' }]]) {
    assert.equal((await as(viewer, m, url, body)).statusCode, status, `${m} ${url}`);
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

// ── MCP ──────────────────────────────────────────────────────────────────────────────────────────────────
const key = { type: 'key', name: 'claude', modules: ['*'], readOnly: false };
const call = (principal, name, args = {}) => app.modules.toolRuntime.callTool(principal, name, args);

test('MCP vault_list_references : champs publics exacts, aucun secret', async () => {
  const r = await call(key, 'vault_list_references');
  assert.equal(r.isError, false);
  // Une clé API n'est personne : aucune entrée privée, même celles de l'administrateur.
  assert.ok(r.value.some((c) => c.id === blind.id));
  assert.ok(!r.value.some((c) => c.id === cred.id));
  for (const row of r.value) assert.deepEqual(Object.keys(row).sort(), ['expiresAt', 'folder', 'id', 'label', 'type', 'usageCount', 'usernamePreview']);
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test('MCP vault_list_references : operator borné, viewer et clé restreinte refusés', async () => {
  const op = await call({ ...key, role: 'operator' }, 'vault_list_references');
  assert.ok(op.value.some((c) => c.id === blind.id));
  assert.ok(!op.value.some((c) => c.id === cred.id));
  assert.equal((await call({ ...key, role: 'viewer' }, 'vault_list_references')).isError, true);
  assert.equal((await call({ ...key, modules: ['postgres-manager'] }, 'vault_list_references')).isError, true);
});

test('MCP : aucun outil cœur ne révèle, ne génère ni n\'écrit dans le coffre', () => {
  const names = app.modules.toolRuntime.describeTools(key).filter((t) => t.moduleId === null && /vault/.test(t.name));
  assert.deepEqual(names.map((t) => [t.name, t.readOnly]), [['vault_list_references', true]]);
});

test('MCP core_create_instance : liaison activée seulement vers une cible autorisée', async () => {
  const create = (name, host) => call(key, 'core_create_instance', { moduleId: 'postgres-manager', name, config: { host }, vaultBindings: { auth: blind.id } });
  const ok = await create('PG-mcp-ok', '10.1.9.9');
  assert.equal(ok.isError, false, ok.message);
  assert.equal(ok.value.enabled, true);
  const out = await create('PG-mcp-out', '203.0.113.7');
  assert.equal(out.isError, false, out.message);
  assert.equal(out.value.enabled, false);
  assert.match(out.value.next, /hors des cibles autorisées/);
  assert.ok(!JSON.stringify([ok, out]).includes(SECRET));
  const rows = await repos.vaultAudit.list({ action: 'ATTACH', username: 'mcp:claude' });
  assert.equal(rows.length, 2);
});

test('MCP core_create_instance : id inconnu et clé restreinte refusés', async () => {
  const args = { moduleId: 'postgres-manager', name: 'PG-mcp-bad', config: { host: '10.1.9.9' } };
  const bad = await call(key, 'core_create_instance', { ...args, vaultBindings: { auth: 'nexiste-pas' } });
  assert.equal(bad.isError, true);
  assert.match(bad.message, /CREDENTIAL_NOT_FOUND/);
  const scoped = await call({ ...key, modules: ['postgres-manager'] }, 'core_create_instance', { ...args, vaultBindings: { auth: blind.id } });
  assert.equal(scoped.isError, true);
});

test('MCP core_get_module_schema : expose les emplacements d\'identifiants', async () => {
  const r = await call(key, 'core_get_module_schema', { moduleId: 'postgres-manager' });
  assert.deepEqual(r.value.credentialSlots.map((s) => [s.id, s.types]), [['auth', ['username_password']]]);
});

test('code TOTP : Blind-Use autorisé et audité, clé jamais renvoyée, 404 / 403 sinon', async () => {
  const totpSecret = generateSecret();
  const make = async (extra) => (await as(admin, 'POST', '/api/vault/credentials', { type: 'totp', label: 'otp', secretPayload: { totpSecret }, ...extra })).json();
  const shared = await make({ accessControl: { allowBlindUseForOperators: true } });
  const hidden = await make();
  const r = await as(operator, 'POST', `/api/vault/credentials/${shared.id}/totp`);
  assert.equal(r.statusCode, 200, r.body);
  assert.match(r.json().code, /^\d{6}$/);
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.ok(!r.body.includes(totpSecret));
  assert.equal((await as(operator, 'POST', `/api/vault/credentials/${hidden.id}/totp`)).statusCode, 404);
  assert.equal((await as(viewer, 'POST', `/api/vault/credentials/${shared.id}/totp`)).statusCode, 404);
  const rows = (await as(admin, 'GET', '/api/vault/audit?action=TOTP_CODE')).json();
  assert.deepEqual(rows.map((x) => x.outcome).sort(), ['failure', 'failure', 'success']); // opérateur réussi, opérateur et viewer refusés
  const insert = repos.vaultAudit.insert;
  repos.vaultAudit.insert = async () => { throw new Error('panne'); };
  try {
    const down = await as(operator, 'POST', `/api/vault/credentials/${shared.id}/totp`);
    assert.equal(down.statusCode, 503);
    assert.ok(!('code' in down.json()));
  } finally { repos.vaultAudit.insert = insert; }
});

test('coffre personnel : le viewer a le sien, fermé à l\'administrateur, journal compris', async () => {
  const base = { type: 'username_password', label: 'Banque de Léa', secretPayload: { username: 'lea', password: SECRET } };
  assert.equal((await as(viewer, 'POST', '/api/vault/credentials', { ...base, visibility: 'shared' })).statusCode, 403);
  assert.equal((await as(viewer, 'POST', '/api/vault/credentials', { ...base, type: 'api_token', secretPayload: { token: 't' } })).statusCode, 403);
  assert.equal((await as(viewer, 'POST', '/api/vault/credentials', { ...base, urls: ['https://u:p@banque.example'] })).statusCode, 400);
  const mine = (await as(viewer, 'POST', '/api/vault/credentials', { ...base, urls: ['banque.example/login?token=abc'] })).json();
  assert.deepEqual([mine.visibility, mine.urls], ['private', ['https://banque.example/login']]);
  assert.equal((await as(viewer, 'POST', `/api/vault/credentials/${mine.id}/reveal`, {})).json().secretPayload.password, SECRET);
  assert.ok(!(await as(admin, 'GET', '/api/vault/credentials')).body.includes('Banque de Léa'));
  assert.equal((await as(admin, 'POST', `/api/vault/credentials/${mine.id}/reveal`, {})).statusCode, 404);
  const log = (await as(admin, 'GET', `/api/vault/audit?credentialId=${mine.id}`)).json();
  assert.ok(log.length >= 2);
  assert.ok(log.every((r) => r.credentialLabel === null && !('privateOwner' in r)), JSON.stringify(log));
  assert.equal((await as(admin, 'PUT', `/api/instances/${inst.id}/vault-bindings`, { vaultBindings: { auth: mine.id } })).statusCode, 404);
});
