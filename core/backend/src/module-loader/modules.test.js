import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { loadModules } from './index.js';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { createScopedDb } from './scoped-db.js';
import { validateConfig } from '../instances/validate.js';
import { moduleUrl, needs } from '../test-module-paths.js';

// ---------- Modules fictifs ----------
const manifest = (id, extra = {}) => ({
  id, version: '1.0.0', apiVersion: 1, category: 'test', name: id,
  instanceConfig: {
    schema: [
      { key: 'endpoint', type: 'url', required: true },
      { key: 'apiToken', type: 'secret', encrypted: true, required: true },
      { key: 'retries', type: 'number', min: 0, max: 5, default: 1 },
    ],
  },
  ...extra,
});
const backend = `
export async function register(ctx) {
  ctx.router.get('/ping', async () => ({ pong: ctx.moduleId }));
  ctx.router.get('/token/:id', async (req) => ({ token: (await ctx.getInstance(req.params.id)).config.apiToken }));
  return { jobs: { collect: async () => {} }, mcp: { status: async () => ({}) } };
}`;
let dir;
async function addModule(name, man, code = backend) {
  const d = path.join(dir, name);
  await mkdir(path.join(d, 'backend'), { recursive: true });
  await writeFile(path.join(d, 'module.json'), typeof man === 'string' ? man : JSON.stringify(man));
  if (code) await writeFile(path.join(d, 'backend', 'index.js'), code);
}

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ologicos-mods-'));
  const full = { jobs: [{ id: 'collect', handler: 'collect' }], events: ['good.up'], mcp: { tools: [{ name: 'good_status', description: 'd', readOnly: true, handler: 'status' }] } };
  await addModule('good', manifest('good', full));
  await addModule('_template', manifest('_template')); // ignoré (préfixe _)
  await addModule('broken-json', '{ pas du json', null);
  await addModule('bad-schema', { id: 'bad-schema', version: 'x' }, null);
  await addModule('wrong-id', manifest('autre-id'), null);
  await addModule('bad-tool', manifest('bad-tool', { mcp: { tools: [{ name: 'oops_status', description: 'd', readOnly: true, handler: 'status' }] } }), backend);
  await addModule('no-handler', manifest('no-handler', { jobs: [{ id: 'x', handler: 'absent' }] }), backend);
  await addModule('crashing', manifest('crashing'), 'export async function register(ctx) { ctx.router.get("/x", async () => ({ leaked: true })); throw new Error("boom"); }');
});
after(() => rm(dir, { recursive: true, force: true }));

// ---------- Repos en mémoire ----------
function memRepos() {
  const users = [];
  const insts = [];
  let n = 0;
  const match = (i, f) => Object.entries(f).every(([k, v]) => i[k] === v);
  return {
    users: {
      count: async () => users.length,
      findByEmail: async (e) => users.find((u) => u.email === e) ?? null,
      findById: async (id) => users.find((u) => String(u._id) === String(id)) ?? null,
      create: async (d) => { const u = { _id: `u${++n}`, tokenVersion: 0, locale: 'fr', theme: 't', ...d }; users.push(u); return u; },
      touchLogin: async () => {}, bumpTokenVersion: async () => {},
    },
    refreshTokens: { insert: async () => {}, consume: async () => null, deleteByHash: async () => {}, deleteAllForUser: async () => {} },
    instances: {
      newId: () => `i${++n}`,
      insert: async (d) => { insts.push(structuredClone(d)); },
      findById: async (id) => insts.find((i) => i._id === id) ?? null,
      findByName: async (m, name) => insts.find((i) => i.moduleId === m && i.name === name) ?? null,
      list: async (f = {}) => insts.filter((i) => match(i, f)),
      update: async (id, { set, unset }) => {
        const i = insts.find((x) => x._id === id);
        for (const [k, v] of Object.entries(set)) { const [a, b] = k.split('.'); b ? (i[a][b] = v) : (i[a] = v); }
        for (const k of Object.keys(unset)) { const [a, b] = k.split('.'); delete i[a][b]; }
        return structuredClone(i);
      },
      delete: async (id) => { insts.splice(insts.findIndex((x) => x._id === id), 1); },
      _all: insts,
    },
    moduleDefinitions: { replaceAll: async (d) => { memRepos.defs = d; } },
  };
}

async function setup() {
  const repos = memRepos();
  await repos.users.create({ email: 'admin@x.io', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: await hashPassword('correct-horse'), role: 'viewer' });
  const cryptoSvc = createCrypto({ masterKey: 'c'.repeat(64) });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MODULES_DIR: dir });
  const app = await buildServer({ withDb: false, repos, config, crypto: cryptoSvc });
  const tok = async (email) => (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken;
  const h = async (email) => ({ authorization: `Bearer ${await tok(email)}` });
  return { app, repos, admin: await h('admin@x.io'), viewer: await h('viewer@x.io') };
}

// ---------- Tests ----------
test('découverte : seul "good" est chargé, les autres sont en erreur, _template ignoré', async () => {
  const { app, admin } = await setup();
  const list = (await app.inject({ url: '/api/modules', headers: admin })).json();
  const byId = Object.fromEntries(list.map((m) => [m.id, m]));
  assert.equal(byId.good.status, 'loaded');
  assert.ok(!('_template' in byId));
  for (const id of ['broken-json', 'bad-schema', 'wrong-id', 'bad-tool', 'no-handler', 'crashing']) {
    assert.equal(byId[id]?.status, 'error', `${id} devrait être en erreur`);
    assert.ok(byId[id].error);
  }
  assert.match(byId['bad-tool'].error, /good_|bad_tool_/);
  assert.match(byId['wrong-id'].error, /dossier/);
  assert.equal(memRepos.defs.find((d) => d.moduleId === 'good').status, 'loaded');
});

test('routes du module montées sous /api/modules/<id> et protégées par JWT', async () => {
  const { app, admin } = await setup();
  assert.equal((await app.inject({ url: '/api/modules/good/ping' })).statusCode, 401);
  const r = await app.inject({ url: '/api/modules/good/ping', headers: admin });
  assert.deepEqual(r.json(), { pong: 'good' });
  // module planté : routes coupées
  assert.equal((await app.inject({ url: '/api/modules/crashing/x', headers: admin })).statusCode, 503);
});

test('CRUD instances : secrets chiffrés en base, masqués en réponse', async () => {
  const { app, repos, admin } = await setup();
  const res = await app.inject({
    method: 'POST', url: '/api/instances', headers: admin,
    payload: { moduleId: 'good', name: 'Prod', config: { endpoint: 'https://a.example', apiToken: 'SUPER-SECRET' } },
  });
  assert.equal(res.statusCode, 201);
  const inst = res.json();
  assert.equal(inst.config.apiToken, '********');
  assert.equal(inst.config.retries, 1); // défaut appliqué
  assert.ok(!JSON.stringify(res.json()).includes('SUPER-SECRET'));

  const stored = repos.instances._all[0];
  assert.ok(!JSON.stringify(stored).includes('SUPER-SECRET'));
  assert.deepEqual(Object.keys(stored.secrets.apiToken).sort(), ['ct', 'iv', 'tag', 'v']);
  assert.ok(!('apiToken' in stored.config));

  const got = await app.inject({ url: `/api/instances/${inst.id}`, headers: admin });
  assert.equal(got.json().config.apiToken, '********');
  assert.ok(!JSON.stringify((await app.inject({ url: '/api/instances', headers: admin })).json()).includes('SUPER-SECRET'));

  // Le module lit le secret en clair via ctx.getInstance (backend uniquement)
  const viaModule = await app.inject({ url: `/api/modules/good/token/${inst.id}`, headers: admin });
  assert.equal(viaModule.json().token, 'SUPER-SECRET');
});

test('update : secret inchangé si masque/vide, remplacé si nouvelle valeur', async () => {
  const { app, admin } = await setup();
  const { id } = (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'good', name: 'A', config: { endpoint: 'https://a.example', apiToken: 'one' } } })).json();
  const patch = (config) => app.inject({ method: 'PATCH', url: `/api/instances/${id}`, headers: admin, payload: { config } });
  const token = async () => (await app.inject({ url: `/api/modules/good/token/${id}`, headers: admin })).json().token;

  assert.equal((await patch({ apiToken: '********', retries: 3 })).json().config.retries, 3);
  assert.equal(await token(), 'one');
  await patch({ apiToken: '' });
  assert.equal(await token(), 'one');
  await patch({ apiToken: 'two' });
  assert.equal(await token(), 'two');
});

test('validation : champs requis, inconnus, bornes, doublon de nom', async () => {
  const { app, admin } = await setup();
  const post = (payload) => app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload });
  const base = { moduleId: 'good', name: 'N', config: { endpoint: 'https://a.example', apiToken: 't' } };
  assert.equal((await post({ ...base, config: {} })).statusCode, 400);
  assert.equal((await post({ ...base, config: { ...base.config, evil: 1 } })).statusCode, 400);
  assert.equal((await post({ ...base, config: { ...base.config, retries: 99 } })).statusCode, 400);
  assert.equal((await post({ ...base, config: { ...base.config, endpoint: 'ftp://x' } })).statusCode, 400);
  assert.equal((await post({ ...base, moduleId: 'crashing' })).statusCode, 409);
  assert.equal((await post({ ...base, moduleId: 'nope' })).statusCode, 404);
  assert.equal((await post(base)).statusCode, 201);
  assert.equal((await post(base)).statusCode, 409);
});

test('rôles : un viewer lit mais ne crée/supprime pas', async () => {
  const { app, admin, viewer } = await setup();
  const payload = { moduleId: 'good', name: 'V', config: { endpoint: 'https://a.example', apiToken: 't' } };
  assert.equal((await app.inject({ method: 'POST', url: '/api/instances', headers: viewer, payload })).statusCode, 403);
  const { id } = (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload })).json();
  assert.equal((await app.inject({ url: `/api/instances/${id}`, headers: viewer })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/instances/${id}`, headers: viewer })).statusCode, 403);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/instances/${id}`, headers: admin })).statusCode, 200);
  assert.equal((await app.inject({ url: `/api/instances/${id}`, headers: admin })).statusCode, 404);
});

test('getInstance : un module ne lit pas l\'instance d\'un autre module', async () => {
  const { app, admin } = await setup();
  const { id } = (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'good', name: 'X', config: { endpoint: 'https://a.example', apiToken: 't' } } })).json();
  await assert.rejects(app.modules.service.getDecrypted(id, 'autre'), /introuvable/);
});

test('secret déplacé vers une autre instance : déchiffrement refusé (AAD)', async () => {
  const { app, repos, admin } = await setup();
  const mk = async (name) => (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'good', name, config: { endpoint: 'https://a.example', apiToken: 't' } } })).json().id;
  const a = await mk('A'); const b = await mk('B');
  const ia = repos.instances._all.find((i) => i._id === a);
  const ib = repos.instances._all.find((i) => i._id === b);
  ib.secrets.apiToken = ia.secrets.apiToken; // attaque : copie du chiffré
  await assert.rejects(app.modules.service.getDecrypted(b, 'good'));
});

test('scoped-db : préfixe imposé et filtre instanceId forcé', async () => {
  const calls = [];
  const fakeCol = new Proxy({}, { get: (_, op) => (...args) => calls.push([op, ...args]) });
  const names = [];
  const db = { collection: (n) => (names.push(n), fakeCol) };
  const sdb = createScopedDb(db, 'ping-monitor');
  sdb.forInstance('i1').collection('samples').find({ ok: true });
  sdb.forInstance('i1').collection('samples').find({ instanceId: 'AUTRE' }); // tentative de contournement
  sdb.forInstance('i1').collection('samples').insertOne({ v: 1, instanceId: 'AUTRE' });
  assert.equal(names[0], 'mod_ping_monitor_samples');
  assert.deepEqual(calls[0][1], { ok: true, instanceId: 'i1' });
  assert.equal(calls[1][1].instanceId, 'i1');
  assert.equal(calls[2][1].instanceId, 'i1');
  assert.throws(() => sdb.collection('../users'), /invalide/);
});

test('validateConfig : durée et select', () => {
  const m = { instanceConfig: { schema: [{ key: 'i', type: 'duration' }, { key: 's', type: 'select', options: ['a', 'b'] }] } };
  assert.equal(validateConfig(m, { i: '30s', s: 'a' }).errors.length, 0);
  assert.equal(validateConfig(m, { i: 'vite', s: 'c' }).errors.length, 2);
});

test('cycle de vie : le module est prévenu de la désactivation et de la suppression de SES instances', async () => {
  globalThis.__lifecycle = [];
  await addModule('cycle', manifest('cycle'), `
export async function register() {
  const log = (e) => (id) => globalThis.__lifecycle.push([e, id]);
  return { onInstanceDisabled: log('disabled'), onInstanceRemoved: log('removed') };
}`);
  try {
    const { app, admin } = await setup();
    const make = async (moduleId) => (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId, name: 'A', config: { endpoint: 'https://a.example', apiToken: 't' } } })).json().id;
    const id = await make('cycle'); const other = await make('good');
    const patch = (i, payload) => app.inject({ method: 'PATCH', url: `/api/instances/${i}`, headers: admin, payload });
    assert.equal((await patch(id, { name: 'B' })).statusCode, 200);
    assert.deepEqual(globalThis.__lifecycle, []);
    assert.equal((await patch(id, { enabled: false })).statusCode, 200);
    assert.equal((await patch(other, { enabled: false })).statusCode, 200);
    assert.deepEqual(globalThis.__lifecycle, [['disabled', id]]);
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/instances/${id}`, headers: admin })).statusCode, 200);
    assert.deepEqual(globalThis.__lifecycle, [['disabled', id], ['removed', id]]);
  } finally { await rm(path.join(dir, 'cycle'), { recursive: true, force: true }); }
});

test('cycle de vie : home-assistant ferme sa session, les modules à état purgent le leur', needs('home-assistant', 'adguard-home', 'mongodb-manager', 'opnsense'), async () => {
  const modUrl = (id, rel) => moduleUrl(id, rel);
  const ctx = { router: new Proxy({}, { get: () => () => () => {} }), events: { on() {} }, realtime: { onClientMessage() {}, onSocketDisconnect() {} }, logger: { warn() {}, info() {}, child() { return this; } } };
  const ha = await (await import(modUrl('home-assistant', 'backend/index.js'))).register(ctx);
  const state = await import(modUrl('home-assistant', 'backend/state.js'));
  assert.equal(ha.onInstanceDisabled, state.forgetSession);
  assert.equal(ha.onInstanceRemoved, state.forgetInstance);
  for (const id of ['adguard-home', 'backup-monitor', 'cisco-mobility-express', 'docker-manager', 'jellyfin', 'linux-host-monitor', 'mongodb-manager', 'mysql-manager', 'network-devices', 'network-scanner', 'opnsense', 'ping-monitor', 'plex', 'postgres-manager', 'printers', 'proxmox-ve', 'qbittorrent', 'server-oob', 'sqlserver-manager', 'truenas', 'voip-ms', 'windows']) {
    const reg = await (await import(modUrl(id, 'backend/index.js'))).register(ctx);
    assert.equal(reg.onInstanceRemoved, (await import(modUrl(id, 'backend/state.js'))).forget, id);
  }
});

test('minCoreVersion et interactions : cœur trop ancien ou interaction incohérente = module en erreur, backend non importé', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ologicos-mincore-'));
  const boom = 'throw new Error("importé");';
  const note = { fr: 'a', en: 'b' };
  for (const [id, extra, code] of [
    ['futur', { minCoreVersion: '99.0.0' }, boom],
    ['actuel', { minCoreVersion: '1.2.0', interactions: [{ module: 'traefik', note }] }, null],
    ['soi-meme', { interactions: [{ module: 'soi-meme', note }] }, null],
    ['doublon', { interactions: [{ module: 'traefik', note }, { module: 'traefik', note }] }, null],
  ]) {
    await mkdir(path.join(root, id, 'backend'), { recursive: true });
    await writeFile(path.join(root, id, 'module.json'), JSON.stringify(manifest(id, extra)));
    if (code) await writeFile(path.join(root, id, 'backend', 'index.js'), code);
  }
  const app = Fastify();
  const registry = await loadModules({ app, modulesDir: root, coreVersion: '1.2.0' });
  assert.equal(registry.get('actuel').status, 'loaded');
  assert.match(registry.get('futur').error, /99\.0\.0 requis/);
  assert.match(registry.get('soi-meme').error, /lui-même/);
  assert.match(registry.get('doublon').error, /en double/);
  await app.close();
  await rm(root, { recursive: true, force: true });
});
