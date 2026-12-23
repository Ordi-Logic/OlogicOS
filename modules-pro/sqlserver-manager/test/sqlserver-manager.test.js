// Intégration du module sqlserver-manager : loader réel, manifeste, MCP, routes HTTP (JWT, rôles, lecture seule).
// Aucun SQL Server : le connecteur `mssql` du cœur est remplacé par un faux `withPool` après le démarrage.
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
const PW = 'SECRET-SQL-PW-7';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

async function setup() {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  // faux connecteur : enregistre les cibles et les requêtes
  const seen = { targets: [], queries: [] };
  app.modules.connectors.mssql.withPool = async (target, fn) => {
    seen.targets.push(target);
    return fn({ query: async (text, params, opts) => { seen.queries.push({ text, params, opts });
      if (/FROM sys\.databases WHERE name = @name/.test(text)) return { rows: [{ name: params.name, state: 0, readOnly: 0, id: 5 }], columns: [], truncated: false };
      return { rows: [{ x: 1 }], columns: ['x'], truncated: false }; } });
  };
  return { app, url, seen, admin: await login('admin@x.io'), viewer: await login('viewer@x.io') };
}
const CFG = { instanceName: 'SQL-Lab', host: 'sql1.lab', port: 1433, username: 'ologicos_monitor', password: PW, readOnlyMode: true };

test('loader réel : manifeste valide, outils MCP sqlserver_manager_* (kill + écriture destructifs), mot de passe chiffré et masqué', async () => {
  const { app, admin, url } = await setup();
  const m = (await app.inject({ url: '/api/modules', headers: admin })).json().find((x) => x.id === 'sqlserver-manager');
  assert.equal(m?.status, 'loaded', m?.error);
  assert.deepEqual(m.manifest.connectors, ['mssql']);
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('sqlserver_manager_'));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['sqlserver_manager_backup_database', 'sqlserver_manager_check_blocking_sessions', 'sqlserver_manager_get_backup_status', 'sqlserver_manager_get_failed_jobs', 'sqlserver_manager_get_index_fragmentation', 'sqlserver_manager_get_instance_health', 'sqlserver_manager_kill_session', 'sqlserver_manager_run_readonly_select', 'sqlserver_manager_run_write_query']);
  assert.deepEqual(tools.filter((t) => t.annotations?.destructiveHint === true).map((t) => t.name), ['sqlserver_manager_run_write_query', 'sqlserver_manager_kill_session']);
  for (const t of tools) assert.ok(t.inputSchema.properties?.instanceId && t.inputSchema.properties?.instanceIds, `${t.name} : instanceId ou instanceIds injecté par le cœur`);

  const mk = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'sqlserver-manager', name: 'SQL-Lab', config: CFG } });
  assert.equal(mk.statusCode, 201, mk.body);
  const list = JSON.stringify((await app.inject({ url: '/api/instances', headers: admin })).json());
  assert.ok(!list.includes(PW), 'mot de passe fuité dans GET /api/instances'); assert.match(list, /\*{8}/);
});

test('MCP : le secret déchiffré atteint le connecteur, SELECT plafonné à 50 en lecture seule, écriture refusée sans fuite', async () => {
  const { app, admin, url, seen } = await setup();
  const mk = (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'sqlserver-manager', name: 'SQL-Lab', config: { ...CFG, readOnlyMode: false } } })).json();
  const id = mk.id ?? mk._id;
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  const ok = await c.callTool({ name: 'sqlserver_manager_run_readonly_select', arguments: { instanceId: id, databaseName: 'app', query: 'SELECT 1 AS x' } });
  assert.notEqual(ok.isError, true, JSON.stringify(ok));
  assert.equal(seen.targets.at(-1).password, PW, 'secret déchiffré côté backend uniquement');
  assert.equal(seen.queries.at(-1).opts.maxRows, 50); assert.equal(seen.queries.at(-1).opts.rollback, true);
  const before = seen.queries.length;
  const bad = await c.callTool({ name: 'sqlserver_manager_run_readonly_select', arguments: { instanceId: id, databaseName: 'app', query: 'DELETE FROM t' } });
  assert.equal(bad.isError, true); assert.ok(!JSON.stringify(bad).includes(PW)); assert.match(bad.content[0].text, /read_only/);
  assert.equal(seen.queries.length, before, 'aucun SQL émis');
  const sys = await c.callTool({ name: 'sqlserver_manager_run_readonly_select', arguments: { instanceId: id, databaseName: 'master', query: 'SELECT 1' } });
  assert.equal(sys.isError, true); assert.match(sys.content[0].text, /FORBIDDEN/);
});

test('routes HTTP : JWT exigé, test-connection réservé aux admins, écritures refusées en lecture seule', async () => {
  const { app, admin, viewer, seen } = await setup();
  const mk = (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'sqlserver-manager', name: 'SQL-Lab', config: CFG } })).json();
  const id = mk.id ?? mk._id;
  const base = '/api/modules/sqlserver-manager';
  assert.equal((await app.inject({ url: `${base}/instances/${id}/latest` })).statusCode, 401);
  assert.equal((await app.inject({ url: `${base}/instances/${id}/latest`, headers: viewer })).statusCode, 200);
  assert.equal((await app.inject({ url: `${base}/instances/${id}/sessions`, headers: viewer })).statusCode, 403, 'données de sessions : opérateurs et admins');
  assert.equal((await app.inject({ method: 'POST', url: `${base}/test-connection`, headers: viewer, payload: { host: 'h', username: 'u', password: 'p' } })).statusCode, 403);
  const t = (await app.inject({ method: 'POST', url: `${base}/test-connection`, headers: admin, payload: { instanceId: id, host: CFG.host, username: CFG.username, password: '********' } })).json();
  assert.equal(t.ok, true); assert.equal(seen.targets.at(-1).password, PW, 'mot de passe masqué → valeur stockée');
  assert.ok(!JSON.stringify(t).includes(PW));
  const n = seen.queries.length;
  const kill = await app.inject({ method: 'POST', url: `${base}/instances/${id}/sessions/kill`, headers: admin, payload: { spid: 77, confirm: 77 } });
  assert.equal(kill.statusCode, 403, kill.body);
  const idx = await app.inject({ method: 'POST', url: `${base}/instances/${id}/databases/app/indexes/maintenance`, headers: admin, payload: { schema: 'dbo', table: 't', action: 'rebuild' } });
  assert.equal(idx.statusCode, 403);
  const job = await app.inject({ method: 'POST', url: `${base}/instances/${id}/jobs/start`, headers: admin, payload: { jobId: 'aaaaaaaa-0000-0000-0000-000000000001' } });
  assert.equal(job.statusCode, 403);
  assert.equal(seen.queries.length, n, 'aucune requête SQL pour les écritures refusées');
  assert.equal((await app.inject({ url: `${base}/instances/inconnue/sessions`, headers: admin })).statusCode, 404);
});

test('MCP kill_session : refusé en lecture seule, session système ou de supervision ; KILL seulement après préflight', async () => {
  const { app, admin, url } = await setup();
  let preflight = [];
  const sql = [];
  app.modules.connectors.mssql.withPool = async (_target, fn) => fn({ query: async (text) => {
    sql.push(text);
    return { rows: /dm_exec_sessions s WHERE s.session_id = @spid/.test(text) ? preflight : [], columns: [], truncated: false };
  } });
  const mk = async (name, readOnlyMode) => {
    const r = (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'sqlserver-manager', name, config: { ...CFG, instanceName: name, readOnlyMode } } })).json();
    return r.id ?? r._id;
  };
  const ro = await mk('SQL-RO', true); const rw = await mk('SQL-RW', false);
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  const call = (instanceId, spid) => c.callTool({ name: 'sqlserver_manager_kill_session', arguments: { instanceId, spid } }).catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
  const refused = async (id, spid, code) => {
    const r = await call(id, spid);
    assert.equal(r.isError, true); if (code) assert.match(r.content[0].text, code);
    assert.ok(!sql.some((q) => /^KILL/.test(q)), 'aucun KILL émis');
  };
  sql.length = 0;
  await refused(ro, 77, /read_only/);
  assert.deepEqual(sql, [], 'lecture seule : aucune requête');
  await refused(rw, 12);
  await refused(rw, 77, /NOT_FOUND/);
  preflight = [{ spid: 77, isUser: 0, isSelf: 0 }]; await refused(rw, 77, /FORBIDDEN/);
  preflight = [{ spid: 77, isUser: 1, isSelf: 1 }]; await refused(rw, 77, /FORBIDDEN/);
  preflight = [{ spid: 77, isUser: 1, isSelf: 0 }];
  const ok = await call(rw, 77);
  assert.notEqual(ok.isError, true, JSON.stringify(ok));
  assert.deepEqual(sql.filter((q) => /^KILL/.test(q)), ['KILL 77']);
});
