import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';
import { generateApiKey, isStrongRootKey } from './auth.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const SECRET = 'TOP-SECRET-TOKEN-42';

// ---------- Modules fictifs ----------
const opsManifest = {
  id: 'ops', version: '1.0.0', apiVersion: 1, name: 'ops', connectors: ['rest'],
  instanceConfig: { schema: [{ key: 'host', type: 'string', required: true }, { key: 'token', type: 'secret', required: true }] },
  events: ['ops.did'],
  mcp: {
    tools: [
      { name: 'ops_status', description: 'État', handler: 'status', readOnly: true },
      { name: 'ops_echo', description: 'Echo', handler: 'echo', readOnly: true, inputSchema: { type: 'object', properties: { n: { type: 'integer', minimum: 1 } }, required: ['n'], additionalProperties: false } },
      { name: 'ops_restart', description: 'Redémarre', handler: 'restart', destructive: true, inputSchema: { type: 'object', properties: { force: { type: 'boolean' } } } },
      { name: 'ops_boom', description: 'Plante', handler: 'boom', readOnly: true },
      { name: 'ops_hang', description: 'Bloque', handler: 'hang', readOnly: true },
      { name: 'ops_huge', description: 'Énorme', handler: 'huge', readOnly: true },
    ],
    resources: [
      { uriTemplate: 'ops://{instanceId}/info', name: 'Infos', handler: 'info' },
      { uriTemplate: 'ops://{instanceId}/item/{name}', name: 'Élément', handler: 'item' },
    ],
  },
};
const opsCode = `
export async function register() {
  return { mcp: {
    status: async (a, ctx) => ({ name: ctx.instance.name, host: ctx.instance.config.host, secretOk: ctx.instance.config.token === '${SECRET}', hasSignal: !!ctx.signal }),
    echo: async (a) => ({ n: a.n }),
    restart: async (a, ctx) => ({ restarted: ctx.instance.name, force: a.force === true }),
    boom: async () => { throw new Error('échec simulé du module'); },
    hang: async (a, ctx) => new Promise((_, rej) => ctx.signal.addEventListener('abort', () => rej(new Error('interrompu')))),
    huge: async () => ({ blob: 'x'.repeat(1_200_000) }),
    info: async (p, ctx) => ({ instance: ctx.instance.name, kind: 'info' }),
    item: async (p, ctx) => ({ instance: ctx.instance.name, item: p.name }),
  } };
}`;
const otherManifest = {
  id: 'other', version: '1.0.0', apiVersion: 1, name: 'other',
  instanceConfig: { schema: [{ key: 'host', type: 'string' }] },
  mcp: { tools: [{ name: 'other_ping', description: 'Ping', handler: 'ping', readOnly: true }], resources: [{ uriTemplate: 'other://{instanceId}/info', name: 'Autre', handler: 'info' }] },
};
const otherCode = `export async function register() { return { mcp: { ping: async (a, ctx) => ({ pong: ctx.instance.name }), info: async () => ({ other: true }) } }; }`;
const badResManifest = { ...otherManifest, id: 'badres', mcp: { resources: [{ uriTemplate: 'autre://{instanceId}/x', handler: 'info' }] } };

let dir;
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ologicos-mcp-'));
  for (const [m, c] of [[opsManifest, opsCode], [otherManifest, otherCode], [badResManifest, otherCode]]) {
    await mkdir(path.join(dir, m.id, 'backend'), { recursive: true });
    await writeFile(path.join(dir, m.id, 'module.json'), JSON.stringify(m));
    await writeFile(path.join(dir, m.id, 'backend', 'index.js'), c);
  }
});
after(() => rm(dir, { recursive: true, force: true }));

const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

async function setup(env = {}) {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MODULES_DIR: dir, MCP_API_KEY: ROOT, MCP_TOOL_TIMEOUT_MS: '300', SCHEDULER_ENABLED: 'false', ...env });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io'); const viewer = await login('viewer@x.io');
  const mk = async (moduleId, name, config = {}) => (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId, name, config } })).json();
  const ops1 = await mk('ops', 'Prod', { host: 'h1', token: SECRET });
  const ops2 = await mk('ops', 'Lab', { host: 'h2', token: SECRET });
  const oth = await mk('other', 'Autre1', { host: 'o1' });
  const client = async (key = ROOT) => {
    const c = new Client({ name: 'test', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const newKey = async (payload) => (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload })).json();
  return { app, repos, url, admin, viewer, ops1, ops2, oth, client, newKey, mk };
}
const json = (r) => JSON.parse(r.content[0].text);
const call = (c, name, args) => c.callTool({ name, arguments: args });

// ---------- Tests ----------
test('clé : format, force de la clé racine', () => {
  const k = generateApiKey();
  assert.match(k.key, /^jmcp_[0-9a-f]{8}_[\w-]{32}$/);
  assert.equal(k.keyHash.length, 64);
  assert.notEqual(generateApiKey().key, k.key);
  assert.equal(isStrongRootKey('change-me'), false);
  assert.equal(isStrongRootKey('court'), false);
  assert.equal(isStrongRootKey(ROOT), true);
});

test('/mcp : 401 sans clé / mauvaise clé, 405 en GET, Origin étrangère refusée', async () => {
  const { url } = await setup();
  const post = (headers = {}) => fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  const noKey = await post();
  assert.equal(noKey.status, 401);
  assert.match(noKey.headers.get('www-authenticate'), /Bearer/);
  assert.equal((await post({ authorization: 'Bearer pas-la-bonne-cle-0123456789' })).status, 401);
  assert.equal((await post({ authorization: `Basic ${ROOT}` })).status, 401);
  assert.equal((await post({ authorization: `Bearer ${ROOT}`, origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ authorization: `Bearer ${ROOT}` })).status, 200);
  const get = await fetch(`${url}/mcp`, { headers: { authorization: `Bearer ${ROOT}` } });
  assert.equal(get.status, 405);
});

test('clé racine faible : désactivée, /mcp refuse tout', async () => {
  const { url } = await setup({ MCP_API_KEY: 'change-me' });
  const r = await fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer change-me' }, body: '{}' });
  assert.equal(r.status, 401);
});

test('outils : ologicos_* + outils de modules avec instanceId obligatoire et annotations', async () => {
  const { client } = await setup();
  const c = await client();
  const { tools } = await c.listTools();
  const by = Object.fromEntries(tools.map((t) => [t.name, t]));
  for (const n of ['ologicos_list_modules', 'ologicos_list_instances', 'ologicos_get_instance_status', 'ologicos_get_recent_events', 'ops_status', 'ops_restart', 'other_ping']) assert.ok(by[n], n);
  assert.ok(by.ops_status.inputSchema.required.includes('instanceId'));
  assert.equal(by.ops_echo.inputSchema.additionalProperties, false);
  assert.deepEqual(by.ops_echo.inputSchema.required, ['instanceId', 'n']);
  assert.equal(by.ops_status.annotations.readOnlyHint, true);
  assert.equal(by.ops_restart.annotations.readOnlyHint, false);
  assert.equal(by.ops_restart.annotations.destructiveHint, true);
  assert.ok(!('badres_x' in by));
  const mods = json(await call(c, 'ologicos_list_modules', {}));
  assert.equal(mods.find((m) => m.id === 'badres').status, 'error', 'module à ressource invalide refusé');
  assert.match(mods.find((m) => m.id === 'badres').error, /autre:\/\/|badres:\/\//);
  assert.equal(mods.find((m) => m.id === 'ops').instances, 2);
});

test('instances : listées sans configuration ni secret', async () => {
  const { client, ops1 } = await setup();
  const c = await client();
  const r = await call(c, 'ologicos_list_instances', {});
  assert.ok(!r.content[0].text.includes(SECRET));
  const list = json(r);
  assert.equal(list.length, 3);
  assert.deepEqual(Object.keys(list[0]).sort(), ['enabled', 'instanceId', 'lastSeenAt', 'moduleId', 'name', 'status', 'tags'].sort());
  assert.equal(json(await call(c, 'ologicos_list_instances', { moduleId: 'other' })).length, 1);
  const st = json(await call(c, 'ologicos_get_instance_status', { instanceId: ops1.id }));
  assert.equal(st.name, 'Prod');
  assert.ok(!JSON.stringify(st).includes(SECRET));
});

test('appel d\'outil : le module reçoit l\'instance déchiffrée, jamais renvoyée telle quelle', async () => {
  const { client, ops1, ops2 } = await setup();
  const c = await client();
  const r = await call(c, 'ops_status', { instanceId: ops1.id });
  assert.equal(r.isError, undefined);
  assert.deepEqual(r.structuredContent, { name: 'Prod', host: 'h1', secretOk: true, hasSignal: true });
  assert.equal(json(await call(c, 'ops_status', { instanceId: ops2.id })).host, 'h2');
});

test('validation : instanceId manquant/inconnu/désactivé/autre module, arguments invalides', async () => {
  const { client, ops1, oth, app, admin } = await setup();
  const c = await client();
  const err = async (name, args) => { const r = await call(c, name, args); assert.equal(r.isError, true, JSON.stringify(args)); return r.content[0].text; };
  assert.match(await err('ops_status', {}), /instanceId/);
  assert.match(await err('ops_status', { instanceId: 42 }), /string|instanceId/);
  assert.match(await err('ops_status', { instanceId: 'inconnue' }), /introuvable/);
  assert.match(await err('ops_status', { instanceId: oth.id }), /introuvable/, 'instance d\'un autre module');
  assert.match(await err('ops_echo', { instanceId: ops1.id }), /n/);
  assert.match(await err('ops_echo', { instanceId: ops1.id, n: 0 }), />=|minimum|n/);
  assert.match(await err('ops_echo', { instanceId: ops1.id, n: 1, extra: true }), /additional|extra/);
  await app.inject({ method: 'PATCH', url: `/api/instances/${ops1.id}`, headers: admin, payload: { enabled: false } });
  assert.match(await err('ops_status', { instanceId: ops1.id }), /désactivée/);
  await assert.rejects(call(c, 'outil_inexistant', {}), /inconnu/i);
});

test('erreurs du module, timeout, résultat trop gros : isError, le serveur reste vivant', async () => {
  const { client, ops1 } = await setup();
  const c = await client();
  const boom = await call(c, 'ops_boom', { instanceId: ops1.id });
  assert.equal(boom.isError, true);
  assert.match(boom.content[0].text, /échec simulé/);
  const hang = await call(c, 'ops_hang', { instanceId: ops1.id });
  assert.equal(hang.isError, true);
  assert.match(hang.content[0].text, /délai dépassé/);
  const huge = await call(c, 'ops_huge', { instanceId: ops1.id });
  assert.equal(huge.isError, true);
  assert.match(huge.content[0].text, /trop volumineux/);
  assert.equal((await call(c, 'ops_echo', { instanceId: ops1.id, n: 3 })).structuredContent.n, 3);
});

test('audit : outil non lecture seule journalisé (clés d\'arguments seulement)', async () => {
  const { client, ops1, repos } = await setup();
  const c = await client();
  await call(c, 'ops_status', { instanceId: ops1.id }); // lecture seule : pas d'audit
  const r = await call(c, 'ops_restart', { instanceId: ops1.id, force: true });
  assert.deepEqual(r.structuredContent, { restarted: 'Prod', force: true });
  await new Promise((res) => setTimeout(res, 50));
  const audits = repos.events._all.filter((e) => e.type === 'core.mcp.audit');
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0].payload, { key: 'root', tool: 'ops_restart', destructive: true, outcome: 'ok', durationMs: audits[0].payload.durationMs, argKeys: ['force'] });
  assert.equal(audits[0].moduleId, 'ops');
  assert.equal(audits[0].instanceId, ops1.id);
});

test('gestion des clés : création (clé montrée une fois), liste sans secret, révocation, droits', async () => {
  const { app, admin, viewer, client, repos } = await setup();
  const post = (headers, payload) => app.inject({ method: 'POST', url: '/api/mcp-keys', headers, payload });
  assert.equal((await post(viewer, { name: 'x' })).statusCode, 403);
  assert.equal((await post({}, { name: 'x' })).statusCode, 401);
  assert.equal((await post(admin, { name: 'x', modules: ['inexistant'] })).statusCode, 400);
  assert.equal((await post(admin, { name: '' })).statusCode, 400);

  const created = (await post(admin, { name: 'Claude Desktop' })).json();
  assert.match(created.key, /^jmcp_/);
  assert.equal(created.readOnly, true, 'lecture seule par défaut');
  assert.deepEqual(created.modules, ['*']);
  assert.ok(!JSON.stringify(repos.apiKeys._all).includes(created.key), 'seul le hash est stocké');

  const list = (await app.inject({ url: '/api/mcp-keys', headers: admin })).json();
  assert.ok(!JSON.stringify(list).includes(created.key) && !JSON.stringify(list).includes('keyHash'));

  const c = await client(created.key);
  assert.ok((await c.listTools()).tools.length > 0);
  assert.ok(repos.apiKeys._all[0].lastUsedAt, 'dernière utilisation enregistrée');

  assert.equal((await app.inject({ method: 'DELETE', url: `/api/mcp-keys/${created.id}`, headers: viewer })).statusCode, 403);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/mcp-keys/${created.id}`, headers: admin })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/mcp-keys/${created.id}`, headers: admin })).statusCode, 404);
  await assert.rejects(client(created.key), /-32001|invalide/, 'clé révoquée refusée');
});

test('portée d\'une clé : modules limités et lecture seule', async () => {
  const { client, newKey, ops1, oth, repos } = await setup();
  const scoped = await newKey({ name: 'autre-seulement', modules: ['other'], readOnly: false });
  const c = await client(scoped.key);
  const names = (await c.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('other_ping') && !names.some((n) => n.startsWith('ops_')));
  assert.equal(json(await call(c, 'other_ping', { instanceId: oth.id })).pong, 'Autre1');
  await assert.rejects(call(c, 'ops_status', { instanceId: ops1.id }), /inconnu/i);
  const list = json(await call(c, 'ologicos_list_instances', {}));
  assert.deepEqual(list.map((i) => i.moduleId), ['other'], 'ne voit que ses modules');
  assert.deepEqual(json(await call(c, 'ologicos_list_instances', { moduleId: 'ops' })), []);
  assert.match((await call(c, 'ologicos_get_instance_status', { instanceId: ops1.id })).content[0].text, /introuvable/);
  assert.deepEqual(json(await call(c, 'ologicos_list_modules', {})).map((m) => m.id), ['other']);

  const ro = await newKey({ name: 'lecture', modules: ['ops'] }); // readOnly par défaut
  const r = await client(ro.key);
  const roNames = (await r.listTools()).tools.map((t) => t.name);
  assert.ok(roNames.includes('ops_status') && !roNames.includes('ops_restart'), 'outils d\'écriture masqués');
  const denied = await call(r, 'ops_restart', { instanceId: ops1.id });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /lecture seule/);
  await new Promise((res) => setTimeout(res, 50));
  const ev = repos.events._all.find((e) => e.type === 'core.mcp.denied');
  assert.equal(ev.severity, 'warning');
  assert.equal(ev.payload.key, 'lecture');
});

test('ressources : modèles, ressources concrètes, lecture, portée, inconnues', async () => {
  const { client, newKey, ops1 } = await setup();
  const c = await client();
  const tpls = (await c.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate);
  assert.ok(tpls.includes('ops://{instanceId}/info') && tpls.includes('ops://{instanceId}/item/{name}') && tpls.includes('other://{instanceId}/info'));
  const res = (await c.listResources()).resources;
  assert.ok(res.some((r) => r.uri === `ops://${ops1.id}/info`));
  assert.ok(!res.some((r) => r.uri.includes('/item/')), 'gabarit à plusieurs variables : template seulement');

  const info = await c.readResource({ uri: `ops://${ops1.id}/info` });
  assert.deepEqual(JSON.parse(info.contents[0].text), { instance: 'Prod', kind: 'info' });
  assert.equal(info.contents[0].mimeType, 'application/json');
  const item = await c.readResource({ uri: `ops://${ops1.id}/item/disque%201` });
  assert.deepEqual(JSON.parse(item.contents[0].text), { instance: 'Prod', item: 'disque 1' });

  await assert.rejects(c.readResource({ uri: 'ops://inconnue/info' }), /introuvable/i);
  await assert.rejects(c.readResource({ uri: 'rien://x/y' }), /inconnue/i);

  const scoped = await newKey({ name: 's', modules: ['other'] });
  const s = await client(scoped.key);
  assert.deepEqual((await s.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate), ['other://{instanceId}/info']);
  await assert.rejects(s.readResource({ uri: `ops://${ops1.id}/info` }), /inconnue/i);
});

test('événements et état d\'instance exposés ; limite validée', async () => {
  const { client, ops1, app } = await setup();
  const c = await client();
  app.modules.bus.emit({ type: 'ops.did', moduleId: 'ops', instanceId: ops1.id, severity: 'warning', payload: { why: 'test' } });
  await new Promise((r) => setTimeout(r, 50));
  const ev = json(await call(c, 'ologicos_get_recent_events', { instanceId: ops1.id, limit: 5 }));
  assert.equal(ev[0].type, 'ops.did');
  assert.equal((await call(c, 'ologicos_get_recent_events', { limit: 100 })).isError, true);
  assert.equal((await call(c, 'ologicos_get_recent_events', { instanceId: 'x' })).isError, true);
  assert.equal(json(await call(c, 'ologicos_get_instance_status', { instanceId: ops1.id })).recentEvents[0].type, 'ops.did');
});

test('sans session : clients concurrents indépendants ; limitation de débit', async () => {
  const { client, ops1 } = await setup();
  const [a, b] = await Promise.all([client(), client()]);
  const rs = await Promise.all([call(a, 'ops_echo', { instanceId: ops1.id, n: 1 }), call(b, 'ops_echo', { instanceId: ops1.id, n: 2 })]);
  assert.deepEqual(rs.map((r) => r.structuredContent.n), [1, 2]);

  const { url } = await setup({ MCP_RATE_LIMIT: '3' });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' })).status);
  assert.deepEqual(codes, [401, 401, 401, 429, 429]);
});
