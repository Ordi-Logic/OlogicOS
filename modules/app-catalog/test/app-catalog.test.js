// Catalogue d'applications : recettes livrées, droits (REST et MCP) sur le vrai chargeur, recettes personnalisées, garde-fous, historique.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import { createDeploymentsFacade } from '../../../core/backend/src/instances/deploy-facade.js';
import { createInstanceDeployer } from '../../../core/backend/src/instances/deploy.js';
import { createComposeDeployer } from '../../docker-manager/backend/compose-deployer.js';
import { BUILTIN_RECIPES, MODULE_RECIPES, createCatalog } from '../backend/catalog.js';
import { checkRecipe } from '../backend/recipe-check.js';
import { createService } from '../backend/service.js';
import { createStore } from '../backend/store.js';

const REAL = fileURLToPath(new URL('..', import.meta.url));
const L = { fr: 'Port', en: 'Port' };
const port = { key: 'port', type: 'number', label: L, default: 8080, min: 1, max: 65535 };
const simple = (o = {}) => ({ docker: { image: 'nginx', tag: 'stable', ports: [{ container: 80, key: 'port' }], ready: { type: 'tcp', portKey: 'port' } }, params: [port], ...o });

// ---------- Moteur réel, machines simulées ----------
function fakeDb() {
  const cols = new Map();
  const ok = (d, q) => Object.entries(q).every(([k, v]) => (v && typeof v === 'object' && '$in' in v ? v.$in.includes(d[k]) : d[k] === v));
  const collection = (n) => {
    if (!cols.has(n)) cols.set(n, []);
    const rows = cols.get(n);
    return {
      find: (q, o = {}) => ({ toArray: async () => { const [[k, dir]] = Object.entries(o.sort ?? { _id: 1 }); return rows.filter((d) => ok(d, q)).sort((a, b) => (a[k] > b[k] ? dir : -dir)).slice(o.skip ?? 0, (o.skip ?? 0) + (o.limit ?? 1e9)).map((d) => structuredClone(d)); } }),
      findOne: async (q) => structuredClone(rows.find((d) => ok(d, q)) ?? null),
      insertOne: async (d) => { rows.push(structuredClone(d)); },
      updateOne: async (q, u, o = {}) => { const d = rows.find((x) => ok(x, q)); if (d) Object.assign(d, structuredClone(u.$set)); else if (o.upsert) rows.push({ ...q, ...structuredClone(u.$set) }); return { matchedCount: d ? 1 : 0 }; },
      updateMany: async (q, u) => rows.filter((x) => ok(x, q)).forEach((d) => Object.assign(d, u.$set)),
      deleteOne: async (q) => { const i = rows.findIndex((d) => ok(d, q)); if (i >= 0) rows.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }; },
      deleteMany: async (q) => { for (const d of rows.filter((x) => ok(x, q))) rows.splice(rows.indexOf(d), 1); },
    };
  };
  return { collection };
}
const gitea = { id: 'gitea', version: '1.0.0', category: 'dev', icon: 'code', instanceConfig: { schema: [{ key: 'instanceName', type: 'string', required: true }, { key: 'baseUrl', type: 'url', required: true }, { key: 'token', type: 'secret', required: true }, { key: 'note', type: 'string' }] }, deploy: simple({ instanceMap: { instanceName: '{{name}}', baseUrl: 'http://{{host}}:{{param.port}}' }, draft: true }) };

function rig({ db = fakeDb(), modules = [gitea], running = true } = {}) {
  const w = { created: [], containers: [], events: [], vault: [] };
  const docker = { ping: async () => {}, listContainers: async () => [], listVolumes: async () => ({ Volumes: [] }), createVolume: async () => {}, removeVolume: async () => {}, remove: async () => {}, pullImage: async () => {}, createContainer: async (s) => { w.containers.push(s); return { id: 'c'.repeat(64) }; }, start: async () => { if (!running) throw new Error('port déjà pris'); }, inspect: async () => ({ State: { Running: running, Status: running ? 'running' : 'exited' } }) };
  const connectors = { docker: { client: () => docker }, ssh: {} };
  const insts = { d1: { id: 'd1', moduleId: 'dm', name: 'dock', ownerId: 'autre', visibility: 'shared' }, d2: { id: 'd2', moduleId: 'dm', name: 'prive', ownerId: 'autre', visibility: 'private' } };
  const registry = new Map([...modules.map((m) => [m.id, { status: 'loaded', moduleId: m.id, dir: '/inexistant', manifest: m }]),
    ['dm', { status: 'loaded', moduleId: 'dm', dir: '/inexistant', manifest: { id: 'dm', federation: { composeDeploy: true, docker: {} } }, handlers: { composeDeployer: createComposeDeployer({}) } }]]);
  const deployer = createInstanceDeployer({
    registry, connectors, probe: async () => running, sleep: async () => {}, log: { warn() {} }, vault: { create: async (_u, b) => { w.vault.push(b); return { id: `v${w.vault.length}` }; }, remove: async () => {} },
    instances: { get: async (id) => insts[id] ?? null, list: async ({ moduleId }) => Object.values(insts).filter((i) => i.moduleId === moduleId), create: async (m, body) => { w.created.push({ m, body }); return { id: 'inst1' }; } },
    sshFederation: { list: async () => [], resolve: async () => null },
    dockerFederation: { list: async () => Object.values(insts).map((i) => ({ sourceInstanceId: i.id, name: i.name, host: '10.0.0.9', sourceModule: 'dm' })), resolve: async () => ({ host: '10.0.0.9' }) },
  });
  const deployments = createDeploymentsFacade({ deployer, registry });
  const ctx = { db, events: { emit: (type, payload, o) => w.events.push({ type, payload, ...o }) } };
  const store = createStore(ctx); const catalog = createCatalog({ deployments, store });
  return { w, db, store, catalog, registry, deployments, service: createService({ ctx, deployments, catalog, store }) };
}
process.env.DEPLOY_VERIFY_MS = '0';
const ADMIN = { _id: 'a', role: 'admin', allowedModules: '*', email: 'a@x.io' };
const OP = { _id: 'o', role: 'operator', allowedModules: ['app-catalog', 'dm'], email: 'o@x.io' };
const TARGET = { kind: 'docker', instanceId: 'd1' };
const settle = async (s, id, u) => { for (let i = 0; i < 400; i++) { const v = await s.service.get(id, u); if (v.status !== 'running') { await new Promise((r) => setTimeout(r, 10)); return s.service.get(id, u); } await new Promise((r) => setTimeout(r, 5)); } throw new Error('timeout'); };
const draft = (s, o = {}) => s.store.createRecipe(s.catalog.prepare({ name: { fr: 'Mon app' }, status: 'published', recipe: simple(), ...o }), 'a@x.io');
const codes = (r, c) => checkRecipe(r, c).errors.map((e) => `${e.path} ${e.code}`);

test('recettes livrées : toutes valides et cohérentes, sans doublon', () => {
  const { deployments } = rig();
  const ids = new Set();
  for (const [id, moduleId, name, r] of [...BUILTIN_RECIPES.map((b) => [`builtin:${b.id}`, null, b.name, b.recipe]), ...MODULE_RECIPES.map((m) => [`module:${m.moduleId}`, m.moduleId, m.name, m.deploy])]) {
    assert.ok(!ids.has(id)); ids.add(id); assert.ok(name.fr && name.en, id);
    assert.deepEqual(deployments.validateRecipe(r), [], id);
    assert.deepEqual(checkRecipe(r, { moduleId }).errors, [], id);
    assert.ok(Object.values(deployments.preview(r)).every(Boolean), id);
    if (r.windows?.installer) assert.match(r.windows.installer.url, /^https:/);
  }
  assert.ok(ids.has('module:plex') && ids.has('module:immich') && ids.has('builtin:grafana'));
});

test('module chargé : son manifeste remplace la copie livrée ; module absent : la copie reste déployable', async () => {
  const s = rig({ modules: [gitea, { ...gitea, id: 'jellyfin', deploy: undefined }, { ...gitea, id: 'immich' }] });
  const list = await s.catalog.list(OP); const by = (id) => list.find((e) => e.id === id);
  assert.equal(by('module:gitea').moduleLoaded, true); assert.equal(by('module:gitea').moduleAllowed, false); // hors de allowedModules
  assert.equal(by('module:jellyfin'), undefined); // le module installé ne propose plus de recette
  assert.deepEqual(by('module:immich').methods, ['docker']); // manifeste, pas la copie Compose
  assert.deepEqual([by('module:plex').moduleLoaded, by('module:plex').manageable], [false, false]);
  assert.deepEqual(by('module:mongodb-manager').platforms, { docker: true, linux: true, lxc: true, windows: true });
  const { deploymentId } = await s.service.launch({ recipeId: 'module:plex', name: 'tv', target: TARGET, params: {}, createInstance: true }, OP);
  const v = await settle(s, deploymentId, OP);
  assert.deepEqual([v.status, v.managed, v.instanceId, v.appName.fr], ['completed', false, null, 'Plex Media Server']); assert.equal(s.w.created.length, 0);
});

test('instance créée si demandée ; module lié hors des droits : refus, mais déploiement sans instance permis', async () => {
  const s = rig();
  const go = async (o, u) => settle(s, (await s.service.launch({ recipeId: 'module:gitea', name: 'forge', target: TARGET, params: {}, ...o }, u)).deploymentId, u);
  assert.equal((await go({}, ADMIN)).instanceId, 'inst1'); assert.equal(s.w.created[0].m, 'gitea');
  await assert.rejects(go({ createInstance: true, name: 'b' }, OP), (e) => [403, 404].includes(e.statusCode));
  const v = await go({ createInstance: false, name: 'c' }, OP);
  assert.deepEqual([v.status, v.instanceId], ['completed', null]); assert.equal(s.w.created.length, 1);
  await assert.rejects(s.service.launch({ recipeId: 'module:gitea', name: 'd', target: { kind: 'docker', instanceId: 'd2' }, params: {}, createInstance: false }, OP), (e) => e.statusCode === 404);
  assert.deepEqual(s.w.events.map((e) => e.type), ['app-catalog.deployed', 'app-catalog.deployed']);
});

test('recette personnalisée : brouillon invisible à l\'opérateur, révision vérifiée, duplication en brouillon', async () => {
  const s = rig();
  const r = await draft(s, { status: 'draft' }); const id = `custom:${r.id}`;
  await assert.rejects(s.catalog.get(id, OP), (e) => e.statusCode === 404);
  assert.ok(!(await s.catalog.list(OP)).some((e) => e.id === id)); assert.ok((await s.catalog.list(ADMIN)).some((e) => e.id === id));
  assert.deepEqual(r.name, { fr: 'Mon app', en: 'Mon app' });
  const p = await s.store.updateRecipe(r.id, 1, { status: 'published' }, 'x'); assert.equal(p.rev, 2);
  await assert.rejects(s.store.updateRecipe(r.id, 1, { status: 'draft' }, 'y'), (e) => e.code === 'RECIPE_CHANGED' && e.statusCode === 409);
  await assert.rejects(s.service.launch({ recipeId: id, rev: 1, name: 'x', target: TARGET, params: {} }, OP), (e) => e.code === 'RECIPE_CHANGED');
  const v = await settle(s, (await s.service.launch({ recipeId: id, rev: 2, name: 'x', target: TARGET, params: { port: 8099 } }, OP)).deploymentId, OP);
  assert.equal(v.status, 'completed'); assert.match(s.w.containers[0].name, /^ologicos-mon-app-x/);
  const c = await s.catalog.duplicate('module:plex', ADMIN, 'a@x.io');
  assert.deepEqual([c.status, c.basedOn, c.moduleId, c.name.fr], ['draft', 'module:plex', 'plex', 'Plex Media Server (copie)']);
  await s.store.removeRecipe(c.id); await assert.rejects(s.store.removeRecipe(c.id), (e) => e.statusCode === 404);
});

test('publication refusée si la recette est invalide, brouillon accepté ; relue au lancement', async () => {
  const s = rig(); const bad = simple({ docker: { image: 'nginx', tag: 'x', env: { A: '{{param.absent}}' } } });
  assert.throws(() => s.catalog.prepare({ name: { en: 'x' }, status: 'published', recipe: bad }), (e) => e.code === 'RECIPE_INVALID' && e.details[0].code === 'unknown_param');
  assert.equal(s.catalog.prepare({ name: { en: 'x' }, status: 'draft', recipe: {} }).status, 'draft');
  assert.throws(() => s.catalog.prepare({ name: { fr: ' ' }, recipe: simple() }), (e) => e.code === 'NAME_REQUIRED');
  const r = await draft(s); await s.store.updateRecipe(r.id, 1, { recipe: bad }, 'x');
  await assert.rejects(s.service.launch({ recipeId: `custom:${r.id}`, name: 'x', target: TARGET, params: {} }, ADMIN), (e) => e.code === 'RECIPE_INVALID');
  assert.equal(s.w.containers.length, 0);
});

test('garde-fous : identifiants de machine, secrets, ports, variables et champs d\'instance', () => {
  const target = { singleton: false, fields: [{ key: 'baseUrl', required: true, secret: false, default: null }, { key: 'token', required: true, secret: true, default: null }] };
  const linked = { moduleId: 'gitea', target };
  const gen = [{ key: 'password', kind: 'password' }];
  assert.deepEqual(codes(simple({ native: { script: { url: 'https://x.io/a' }, setup: ['echo {{ssh.password}}'] } })), ['native/setup/0 ssh_secret_forbidden']);
  assert.deepEqual(codes(simple({ instanceMap: { baseUrl: '{{ssh.privateKey}}', token: '{{ssh.password}}' } }), linked), ['instanceMap/baseUrl secret_in_public_field']);
  assert.deepEqual(codes(simple({ generated: gen, url: 'http://{{host}}/{{secret.password}}' })), ['url secret_forbidden']);
  assert.deepEqual(codes(simple({ docker: { image: 'a', tag: '{{param.port}}', ports: [{ container: 1, key: 'nope' }] } })).sort(), ['docker/ports/0 port_param_required', 'docker/tag tag_param_select']);
  assert.deepEqual(codes(simple({ docker: { image: 'a', tag: 'b', env: { A: '{{foo}}' } } })), ['docker/env/A unknown_placeholder']);
  assert.deepEqual(codes({ compose: { yaml: 'a: {{param.port}}' }, params: [port] }), ['compose/yaml placeholder_in_yaml']);
  assert.deepEqual(codes(simple({ instanceMap: { baseUrl: 'x' } })), ['instanceMap instance_without_module']);
  assert.deepEqual(codes(simple({ instanceMap: { autre: 'x', baseUrl: 'x' } }), linked), ['instanceMap/autre unknown_field', 'instanceMap missing_field']);
  assert.deepEqual(codes(simple({ instanceMap: { baseUrl: 'x' }, draft: true }), linked), []); // secret saisi plus tard
  assert.deepEqual(checkRecipe(simple({ docker: { image: 'a', tag: 'b', env: { DB_PASSWORD: 'motdepasse' } } })).warnings, [{ path: 'docker/env/DB_PASSWORD', code: 'plain_secret', detail: 'DB_PASSWORD' }]);
});

test('historique : cloisonné par utilisateur, sans secret, conservé après redémarrage', async () => {
  const s = rig();
  const a = (await s.service.launch({ recipeId: 'builtin:grafana', name: 'g', target: TARGET, params: {} }, ADMIN)).deploymentId;
  const v = await settle(s, a, ADMIN);
  const pwd = s.w.vault[0].secretPayload.password; assert.ok(pwd);
  assert.equal(v.vault.length, 1); assert.equal(v.access, 'http://10.0.0.9:3000');
  await assert.rejects(s.service.get(a, OP), (e) => e.statusCode === 404); assert.deepEqual(await s.service.list(OP), []);
  const rows = await s.db.collection('deployments').find({}).toArray();
  assert.ok(!JSON.stringify([rows, v, s.w.events, await s.service.list(ADMIN)]).includes(pwd));
  await s.db.collection('deployments').insertOne({ _id: 'vieux', userId: 'o', status: 'running', at: new Date(0) });
  const s2 = rig({ db: s.db }); await s2.store.recover();
  assert.deepEqual([(await s2.service.get('vieux', OP)).code, (await s2.service.get('vieux', OP)).cleanable], ['INTERRUPTED', false]);
  assert.equal((await s2.service.get(a, ADMIN)).status, 'completed'); assert.deepEqual((await s2.service.list(OP)).map((r) => r.id), ['vieux']);
});

test('échec : événement d\'alerte sans secret, nettoyage proposé puis enregistré', async () => {
  const s = rig({ running: false });
  const v = await settle(s, (await s.service.launch({ recipeId: 'builtin:redis', name: 'r', target: TARGET, params: {} }, OP)).deploymentId, OP);
  assert.equal(v.status, 'failed'); assert.equal(v.cleanable, true);
  assert.deepEqual([s.w.events[0].type, s.w.events[0].severity, s.w.events[0].payload.app], ['app-catalog.deploy_failed', 'warning', 'redis']);
  assert.equal((await s.service.cleanup(v.id, OP)).cleanable, false);
});

// ---------- Vrai chargeur ----------
async function boot(t, root = 'modules') {
  const dir = mkdtempSync(path.join(tmpdir(), 'ac-')); mkdirSync(path.join(dir, root)); cpSync(REAL, path.join(dir, root, 'app-catalog'), { recursive: true });
  const repos = memoryRepos();
  for (const role of ['admin', 'operator', 'viewer']) await repos.users.create({ email: `${role}@x.io`, passwordHash: await hashPassword('motdepasse-1234'), role });
  const config = { ...loadConfig({ JWT_SECRET: 'x'.repeat(40), MASTER_ENCRYPTION_KEY: 'e'.repeat(64), LOG_LEVEL: process.env.T_LOG ?? 'silent', MODULES_DIR: path.join(dir, root) }), moduleCatalogOptions: { dataDir: dir, rootDir: dir }, schedulerEnabled: false };
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  t.after(() => app.close());
  const tokens = {};
  const login = async (role) => tokens[role] ??= (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${role}@x.io`, password: 'motdepasse-1234' } })).json().accessToken;
  const call = async (role, method, url, payload) => { const r = await app.inject({ method, url: `/api/modules/app-catalog${url}`, headers: { authorization: `Bearer ${await login(role)}` }, ...(payload ? { payload } : {}) }); return { status: r.statusCode, body: r.body ? r.json() : null }; };
  return { app, call };
}

test('routes : lecture pour tous, déploiement admin/opérateur, écriture des recettes admin', async (t) => {
  const { app, call } = await boot(t);
  assert.equal(app.modules.registry.get('app-catalog').status, 'loaded', app.modules.registry.get('app-catalog').error);
  const list = await call('viewer', 'GET', '/recipes'); assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.ok(list.body.items.some((e) => e.id === 'module:plex' && !e.moduleLoaded)); assert.ok(list.body.items.every((e) => !('recipe' in e)));
  assert.equal((await call('viewer', 'GET', '/recipes/module:plex')).body.recipe.docker.image, 'plexinc/pms-docker');
  const dep = { recipeId: 'module:plex', name: 'x', confirm: true, target: { kind: 'docker', instanceId: 'absent' } };
  const body = { name: { fr: 'x' }, recipe: simple() };
  for (const [m, u, p] of [['GET', '/targets?recipeId=module:plex'], ['GET', '/deployments'], ['POST', '/deployments', dep], ['POST', '/deployments/x/cleanup']]) assert.equal((await call('viewer', m, u, p)).status, 403, `${m} ${u}`);
  for (const role of ['viewer', 'operator']) for (const [m, u, p] of [['GET', '/modules'], ['POST', '/recipes', body], ['POST', '/recipes/validate', { recipe: {} }], ['PUT', '/recipes/builtin:redis', { ...body, rev: 1 }], ['POST', '/recipes/builtin:redis/duplicate'], ['DELETE', '/recipes/builtin:redis']]) assert.equal((await call(role, m, u, p)).status, 403, `${role} ${m} ${u}`);
  assert.deepEqual((await call('operator', 'GET', '/targets?recipeId=module:plex')).body, { items: [] });
  assert.equal((await call('operator', 'POST', '/deployments', dep)).status, 404);
  assert.equal((await call('operator', 'POST', '/deployments', { ...dep, confirm: undefined })).status, 400);
  assert.equal((await call('operator', 'GET', '/recipes/builtin:inconnu')).status, 404);
  assert.deepEqual((await call('admin', 'PUT', '/recipes/builtin:redis', { ...body, rev: 1 })).body, { error: 'RECIPE_READONLY' });
  assert.deepEqual((await call('admin', 'POST', '/recipes', body)).body, { error: 'STORE_UNAVAILABLE' }); // sans base
  const v = await call('admin', 'POST', '/recipes/validate', { recipe: simple({ url: '{{param.no}}' }) });
  assert.deepEqual([v.body.ok, v.body.errors[0].code], [false, 'unknown_param']);
  assert.match((await call('admin', 'POST', '/recipes/validate', { recipe: simple() })).body.preview.docker, /nginx:stable/);
});

test('MCP : lecture pour tous, cibles et déploiement réservés à l\'administrateur', async (t) => {
  const { app } = await boot(t);
  const rt = app.modules.toolRuntime;
  const names = (p) => rt.describeTools(p).map((x) => x.name).filter((n) => n.startsWith('app_catalog_')).sort();
  const base = { type: 'internal', name: 't', modules: ['*'], readOnly: false };
  assert.deepEqual(names({ ...base, role: 'operator' }), ['app_catalog_get', 'app_catalog_list']);
  assert.deepEqual(names({ ...base, role: 'admin', userId: 'u' }), JSON.parse(readFileSync(path.join(REAL, 'module.json'), 'utf8')).mcp.tools.map((x) => x.name).sort());
});

test('permission deployments:manage : refusée à un module d\'une autre racine', async (t) => {
  const { app } = await boot(t, 'modules-pro');
  assert.notEqual(app.modules.registry.get('app-catalog')?.status, 'loaded');
});
