// Intégration du module postgres-manager : loader réel, manifeste, MCP, routes HTTP (JWT, rôles, lecture seule).
// Aucun PostgreSQL : le connecteur `pg` du cœur est remplacé par un faux `withPool` après le démarrage.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const PW = 'SECRET-PG-PW-7';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

async function setup() {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'operator@x.io', passwordHash: pw, role: 'operator' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  // faux connecteur : enregistre les cibles et toutes les requêtes (SQL + mode)
  const seen = { targets: [], queries: [] };
  app.modules.connectors.pg.withPool = async (target, fn) => {
    seen.targets.push(target);
    const rec = (mode) => async (text, a, b) => {
      seen.queries.push({ mode, text, args: a, opts: mode === 'query' ? b : a });
      if (/FROM pg_stat_activity WHERE pid = \$1/.test(text)) return { rows: [{ pid: a[0], backendType: 'client backend', app: 'psql', self: false }], columns: [], truncated: false };
      if (/pg_terminate_backend|pg_cancel_backend/.test(text)) return { rows: [{ ok: true }], columns: ['ok'], truncated: false };
      return { rows: [{ x: 1 }], columns: ['x'], truncated: false };
    };
    return fn({ query: rec('query'), readOnlyQuery: rec('readOnly'), utility: rec('utility') });
  };
  return { app, url, seen, admin: await login('admin@x.io'), operator: await login('operator@x.io'), viewer: await login('viewer@x.io') };
}
const CFG = { instanceName: 'PG-Lab', host: 'pg1.lab', port: 5432, defaultDatabase: 'postgres', username: 'ologicos_monitor', password: PW, sslMode: 'prefer', allowWriteQueries: false };
const BASE = '/api/modules/postgres-manager';
const create = async (app, admin, config = CFG) => { const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'postgres-manager', name: 'PG-Lab', config } }); assert.equal(r.statusCode, 201, r.body); const j = r.json(); return j.id ?? j._id; };
const mcpClient = async (url) => {
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  return c;
};

test('loader réel : manifeste valide, 8 outils postgres_manager_*, terminate destructif, mot de passe chiffré et masqué', async () => {
  const { app, admin, url } = await setup();
  const m = (await app.inject({ url: '/api/modules', headers: admin })).json().find((x) => x.id === 'postgres-manager');
  assert.equal(m?.status, 'loaded', m?.error);
  assert.deepEqual(m.manifest.connectors, ['pg']);
  const c = await mcpClient(url);
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('postgres_manager_'));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['postgres_manager_backup_database', 'postgres_manager_get_active_queries_and_locks', 'postgres_manager_get_backup_status', 'postgres_manager_get_server_health', 'postgres_manager_inspect_schema', 'postgres_manager_run_readonly_query', 'postgres_manager_run_write_query', 'postgres_manager_terminate_session']);
  for (const t of tools) assert.ok(t.inputSchema.properties?.instanceId && t.inputSchema.properties?.instanceIds, `${t.name} : instanceId ou instanceIds injecté par le cœur`);
  const ann = Object.fromEntries(tools.map((t) => [t.name, t.annotations ?? {}]));
  assert.equal(ann.postgres_manager_terminate_session.destructiveHint, true);
  assert.equal(ann.postgres_manager_run_readonly_query.readOnlyHint, true);
  await create(app, admin);
  const list = JSON.stringify((await app.inject({ url: '/api/instances', headers: admin })).json());
  assert.ok(!list.includes(PW), 'mot de passe fuité dans GET /api/instances'); assert.match(list, /\*{8}/);
});

test('MCP : secret déchiffré côté backend, lecture seule forcée même avec allowWriteQueries, 100 lignes, hostiles refusées sans SQL ni fuite', async () => {
  const { app, admin, url, seen } = await setup();
  const id = await create(app, admin, { ...CFG, allowWriteQueries: true });
  const c = await mcpClient(url);
  const ok = await c.callTool({ name: 'postgres_manager_run_readonly_query', arguments: { instanceId: id, database: 'app', sql: 'SELECT 1 AS x' } });
  assert.notEqual(ok.isError, true, JSON.stringify(ok));
  assert.equal(seen.targets.at(-1).password, PW, 'secret déchiffré côté backend uniquement');
  assert.equal(seen.targets.at(-1).database, 'app'); assert.equal(seen.targets.at(-1).host, 'pg1.lab');
  const q = seen.queries.at(-1);
  assert.equal(q.mode, 'readOnly'); assert.equal(q.opts.maxRows, 100); assert.equal(q.text, 'SELECT 1 AS x');
  assert.ok(!JSON.stringify(ok).includes(PW));
  const before = seen.queries.length;
  for (const sql of ['DROP TABLE t', 'SELECT 1; DELETE FROM t', 'COMMIT; DROP TABLE t', 'SELECT pg_terminate_backend(1)', 'set transaction_read_only = off']) {
    const bad = await c.callTool({ name: 'postgres_manager_run_readonly_query', arguments: { instanceId: id, database: 'app', sql } });
    assert.equal(bad.isError, true, sql); assert.ok(!JSON.stringify(bad).includes(PW)); assert.match(bad.content[0].text, /invalid_input/);
  }
  const tpl = await c.callTool({ name: 'postgres_manager_run_readonly_query', arguments: { instanceId: id, database: 'template1', sql: 'SELECT 1' } });
  assert.equal(tpl.isError, true); assert.match(tpl.content[0].text, /FORBIDDEN/);
  assert.equal(seen.queries.length, before, 'aucun SQL émis pour les requêtes refusées');
});

test('MCP : terminate_session — pid validé, requête paramétrée, une seule terminaison', async () => {
  const { app, admin, url, seen } = await setup();
  const id = await create(app, admin);
  const c = await mcpClient(url);
  const r = await c.callTool({ name: 'postgres_manager_terminate_session', arguments: { instanceId: id, pid: 4242 } });
  assert.notEqual(r.isError, true, JSON.stringify(r));
  const term = seen.queries.find((x) => /pg_terminate_backend/.test(x.text));
  assert.deepEqual(term.args, [4242]);
  const bad = await c.callTool({ name: 'postgres_manager_terminate_session', arguments: { instanceId: id, pid: 0 } });
  assert.equal(bad.isError, true);
  assert.equal(seen.queries.filter((x) => /pg_terminate_backend/.test(x.text)).length, 1);
});

test('routes HTTP : JWT exigé, rôles, test-connection admin (mot de passe stocké seulement si la cible ne change pas)', async () => {
  const { app, admin, operator, viewer, seen } = await setup();
  const id = await create(app, admin);
  assert.equal((await app.inject({ url: `${BASE}/instances/${id}/latest` })).statusCode, 401);
  assert.equal((await app.inject({ url: `${BASE}/instances/${id}/latest`, headers: viewer })).statusCode, 200);
  assert.equal((await app.inject({ url: `${BASE}/instances/${id}/sessions`, headers: viewer })).statusCode, 403, 'sessions : opérateurs et admins');
  assert.equal((await app.inject({ url: `${BASE}/instances/${id}/databases/app/schemas`, headers: viewer })).statusCode, 403);
  assert.equal((await app.inject({ url: `${BASE}/instances/${id}/sessions`, headers: operator })).statusCode, 200);
  assert.equal((await app.inject({ url: `${BASE}/instances/inconnue/sessions`, headers: admin })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `${BASE}/test-connection`, headers: operator, payload: { host: 'h', username: 'u', password: 'p' } })).statusCode, 403);
  const t = (await app.inject({ method: 'POST', url: `${BASE}/test-connection`, headers: admin, payload: { instanceId: id, host: 'pg1.lab', username: 'ologicos_monitor', password: '********' } })).json();
  assert.equal(t.ok, true); assert.equal(seen.targets.at(-1).password, PW, 'mot de passe masqué → valeur stockée'); assert.ok(!JSON.stringify(t).includes(PW));
  const n = seen.queries.length;
  const moved = (await app.inject({ method: 'POST', url: `${BASE}/test-connection`, headers: admin, payload: { instanceId: id, host: 'evil.example', username: 'ologicos_monitor', password: '********' } })).json();
  assert.deepEqual(moved, { ok: false, error: 'invalid_input' }, 'hôte modifié : le secret stocké n\'est jamais réutilisé');
  const anon = (await app.inject({ method: 'POST', url: `${BASE}/test-connection`, headers: admin, payload: { host: 'pg1.lab', username: 'u', password: '********' } })).json();
  assert.equal(anon.ok, false); assert.equal(seen.queries.length, n, 'aucune requête pour une cible refusée');
});

test('routes HTTP : console en lecture seule (défaut) — écritures refusées avant tout SQL, SELECT en transaction READ ONLY', async () => {
  const { app, admin, operator, seen } = await setup();
  const id = await create(app, admin);
  const post = (headers, sql, database = 'app') => app.inject({ method: 'POST', url: `${BASE}/instances/${id}/query`, headers, payload: { database, sql } });
  const ok = await post(operator, 'SELECT 1 AS x');
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(seen.queries.at(-1).mode, 'readOnly'); assert.equal(seen.queries.at(-1).opts.maxRows, 500);
  const n = seen.queries.length;
  for (const sql of ['DELETE FROM t', 'COMMIT; DROP TABLE t', 'SELECT 1; SELECT 2', 'SELECT pg_terminate_backend(5)', 'SET ROLE postgres']) {
    const r = await post(admin, sql); // même un admin
    assert.equal(r.statusCode, 400, `${sql} → ${r.body}`);
  }
  assert.equal((await post(admin, 'SELECT 1', 'template0')).statusCode, 403);
  assert.equal(seen.queries.length, n, 'aucun SQL émis');
  const latest = (await app.inject({ url: `${BASE}/instances/${id}/latest`, headers: admin })).json();
  assert.equal(latest.allowWriteQueries, false);
});

test('routes HTTP : allowWriteQueries=true → écriture réservée aux admins, auditée sans le texte SQL', async () => {
  const { app, admin, operator, seen } = await setup();
  const id = await create(app, admin, { ...CFG, allowWriteQueries: true });
  const url = `${BASE}/instances/${id}/query`;
  const sql = "UPDATE secrets SET v = 'top-secret-literal' WHERE id = 1";
  assert.equal((await app.inject({ method: 'POST', url, headers: operator, payload: { database: 'app', sql } })).statusCode, 403, 'opérateur : jamais d\'écriture');
  assert.equal(seen.queries.length, 0);
  const r = await app.inject({ method: 'POST', url, headers: admin, payload: { database: 'app', sql } });
  assert.equal(r.statusCode, 200, r.body);
  const q = seen.queries.at(-1);
  assert.equal(q.mode, 'query'); assert.equal(q.opts.reset, true);
  const ev = (await app.inject({ url: '/api/events?limit=50', headers: admin })).json();
  const text = JSON.stringify(ev);
  assert.match(text, /query\.write/, 'l\'écriture est bien auditée');
  assert.ok(!text.includes('top-secret-literal'), 'le texte SQL n\'est pas audité'); assert.ok(!text.includes(PW));
});

test('routes HTTP : sessions — confirmation obligatoire, pid validé, VACUUM/REINDEX (REINDEX admin seul), audit', async () => {
  const { app, admin, operator, viewer, seen } = await setup();
  const id = await create(app, admin);
  const post = (headers, path, payload) => app.inject({ method: 'POST', url: `${BASE}/instances/${id}/${path}`, headers, payload });
  assert.equal((await post(viewer, 'sessions/terminate', { pid: 4242, confirm: 4242 })).statusCode, 403);
  assert.equal((await post(operator, 'sessions/terminate', { pid: 4242 })).statusCode, 400, 'confirm requis');
  assert.equal((await post(operator, 'sessions/terminate', { pid: 4242, confirm: 1 })).statusCode, 400, 'confirm différent');
  assert.equal((await post(operator, 'sessions/terminate', { pid: -5, confirm: -5 })).statusCode, 400);
  assert.equal(seen.queries.filter((x) => /pg_terminate_backend/.test(x.text)).length, 0, 'aucune terminaison sans confirmation valide');
  assert.equal((await post(operator, 'sessions/cancel', { pid: 4242, confirm: '4242' })).statusCode, 200);
  assert.equal((await post(operator, 'sessions/terminate', { pid: 4242, confirm: 4242 })).statusCode, 200);
  assert.ok(seen.queries.some((x) => /pg_cancel_backend/.test(x.text)) && seen.queries.some((x) => /pg_terminate_backend/.test(x.text)));
  const tb = { database: 'app', schema: 'public', table: 'events' };
  assert.equal((await post(viewer, 'maintenance/vacuum', tb)).statusCode, 403);
  assert.equal((await post(operator, 'maintenance/reindex', tb)).statusCode, 403, 'REINDEX : admin seulement');
  assert.equal((await post(operator, 'maintenance/vacuum', { ...tb, database: 'template1' })).statusCode, 403);
  assert.equal((await post(operator, 'maintenance/vacuum', { ...tb, extra: 1 })).statusCode, 400);
  const ev = JSON.stringify((await app.inject({ url: '/api/events?limit=50', headers: admin })).json());
  assert.match(ev, /session\.terminate/);
});

test('routes HTTP : export pg_dump réservé aux admins, base template refusée, 501 sans binaire, jamais le mot de passe en réponse', async () => {
  const { app, admin, operator, seen } = await setup();
  const id = await create(app, admin);
  const url = (db) => `${BASE}/instances/${id}/databases/${db}/dump`;
  assert.equal((await app.inject({ method: 'POST', url: url('app'), headers: operator, payload: {} })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: url('template1'), headers: admin, payload: {} })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: url('app'), headers: admin, payload: { format: 'tar' } })).statusCode, 400);
  const r = await app.inject({ method: 'POST', url: url('app'), headers: admin, payload: {} });
  assert.ok([501, 200].includes(r.statusCode), r.body); // 501 si pg_dump absent de l'hôte de test
  assert.ok(!r.body.includes(PW));
  assert.equal(seen.queries.length, 0, 'l\'export n\'utilise pas le connecteur SQL');
});
