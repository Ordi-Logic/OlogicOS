// Intégration du module mysql-manager : loader réel, manifeste, MCP, routes HTTP (JWT, rôles, lecture seule).
// Aucun MySQL : le connecteur `mysql` du cœur est remplacé par un faux `withPool` après le démarrage.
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
const PW = 'SECRET-MY-PW-7';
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
  const seen = { targets: [], queries: [], kills: [] };
  app.modules.connectors.mysql.withPool = async (target, fn) => {
    seen.targets.push(target);
    const rec = (mode) => async (text, a, b) => {
      const opts = mode === 'query' ? b : a;
      seen.queries.push({ mode, text, args: mode === 'query' ? a : undefined, opts });
      if (/^SELECT VERSION\(\)/.test(text)) return { rows: [{ version: '11.4.2-MariaDB-ubu2404', flavor: 'mariadb.org binary distribution', hostname: 'db1', readOnly: 0 }], columns: [], truncated: false };
      if (/FROM information_schema\.PROCESSLIST WHERE ID = \?/.test(text)) {
        const id = Number(a[0]);
        return { rows: id === 404 ? [] : [id === 5 ? { id, user: 'system user', command: 'Daemon', time: 9 } : id === 6 ? { id, user: 'event_scheduler', command: 'Daemon', time: 9 } : { id, user: 'bob', command: 'Query', time: 9 }], columns: [], truncated: false };
      }
      if (/FROM information_schema\.TABLES WHERE TABLE_SCHEMA = \? AND TABLE_NAME = \?/.test(text) && !/DATA_FREE AS/.test(text)) return { rows: [{ db: a[0], name: a[1], type: 'BASE TABLE', engine: 'InnoDB' }], columns: [], truncated: false };
      if (/^SHOW GLOBAL STATUS LIKE/.test(text)) return { rows: [{ Variable_name: 'Uptime', Value: '1234' }], columns: [], truncated: false };
      if (/FROM information_schema\.SCHEMATA WHERE SCHEMA_NAME NOT IN/.test(text)) return { rows: [{ name: 'app' }, { name: 'wp' }], columns: [], truncated: false };
      if (mode === 'userQuery') return { rows: [{ x: 1 }], columns: ['x'], truncated: false };
      return { rows: [], columns: [], truncated: false };
    };
    return fn({
      query: rec('query'), userQuery: rec('userQuery'),
      utility: async (text) => { seen.queries.push({ mode: 'utility', text }); return { rows: [{ Msg_type: 'status', Msg_text: 'OK' }], columns: [], truncated: false }; },
      kill: async (id, type) => { seen.kills.push({ id, type }); return { ok: true }; },
      ownThreadIds: () => [99], quote: (s) => `\`${s}\``,
    });
  };
  return { app, url, seen, admin: await login('admin@x.io'), operator: await login('operator@x.io'), viewer: await login('viewer@x.io') };
}
const CFG = { instanceName: 'Maria-Lab', host: 'db1.lab', port: 3306, username: 'ologicos_monitor', password: PW, sslEnabled: false, ignoreSslErrors: true, allowWriteQueries: false };
const BASE = '/api/modules/mysql-manager';
const create = async (app, admin, config = CFG) => { const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'mysql-manager', name: 'Maria-Lab', config } }); assert.equal(r.statusCode, 201, r.body); const j = r.json(); return j.id ?? j._id; };
const mcpClient = async (url) => {
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  return c;
};

test('loader réel : manifeste valide, 8 outils mysql_manager_*, kill destructif, mot de passe chiffré et masqué', async () => {
  const { app, admin, url } = await setup();
  const m = (await app.inject({ url: '/api/modules', headers: admin })).json().find((x) => x.id === 'mysql-manager');
  assert.equal(m?.status, 'loaded', m?.error);
  assert.deepEqual(m.manifest.connectors, ['mysql']);
  const c = await mcpClient(url);
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('mysql_manager_'));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['mysql_manager_backup_database', 'mysql_manager_get_active_processes_and_locks', 'mysql_manager_get_backup_status', 'mysql_manager_get_server_health', 'mysql_manager_inspect_schema', 'mysql_manager_kill_process', 'mysql_manager_run_readonly_query', 'mysql_manager_run_write_query']);
  for (const t of tools) assert.ok(t.inputSchema.properties?.instanceId && t.inputSchema.properties?.instanceIds, `${t.name} : instanceId ou instanceIds injecté par le cœur`);
  const ann = Object.fromEntries(tools.map((t) => [t.name, t.annotations ?? {}]));
  assert.equal(ann.mysql_manager_kill_process.destructiveHint, true);
  assert.equal(ann.mysql_manager_run_readonly_query.readOnlyHint, true);
  assert.equal(ann.mysql_manager_get_server_health.readOnlyHint, true);
  await create(app, admin);
  const list = JSON.stringify((await app.inject({ url: '/api/instances', headers: admin })).json());
  assert.ok(!list.includes(PW), 'mot de passe fuité dans GET /api/instances'); assert.match(list, /\*{8}/);
});

test('MCP : secret déchiffré côté backend, lecture seule forcée même avec allowWriteQueries, 100 lignes, hostiles refusées sans SQL ni fuite', async () => {
  const { app, admin, url, seen } = await setup();
  const id = await create(app, admin, { ...CFG, allowWriteQueries: true });
  const c = await mcpClient(url);
  const ok = await c.callTool({ name: 'mysql_manager_run_readonly_query', arguments: { instanceId: id, database: 'app', sql: 'SELECT 1 AS x' } });
  assert.notEqual(ok.isError, true, JSON.stringify(ok));
  assert.equal(seen.targets.at(-1).password, PW, 'secret déchiffré côté backend uniquement');
  assert.equal(seen.targets.at(-1).host, 'db1.lab');
  const q = seen.queries.at(-1);
  assert.equal(q.mode, 'userQuery'); assert.equal(q.opts.readOnly, true); assert.equal(q.opts.maxRows, 100); assert.equal(q.opts.database, 'app'); assert.equal(q.text, 'SELECT 1 AS x');
  assert.ok(!JSON.stringify(ok).includes(PW));
  const before = seen.queries.length;
  for (const sql of ['DROP TABLE t', 'SELECT 1; DELETE FROM t', 'COMMIT; DROP TABLE t', 'SELECT SLEEP(30)', 'SET TRANSACTION READ WRITE', '/*!50000 DROP TABLE t */ SELECT 1', 'SELECT * FROM t INTO OUTFILE \'/tmp/x\'', 'SELECT LOAD_FILE(\'/etc/passwd\')']) {
    const bad = await c.callTool({ name: 'mysql_manager_run_readonly_query', arguments: { instanceId: id, database: 'app', sql } });
    assert.equal(bad.isError, true, sql); assert.ok(!JSON.stringify(bad).includes(PW)); assert.match(bad.content[0].text, /invalid_input/);
  }
  const badDb = await c.callTool({ name: 'mysql_manager_run_readonly_query', arguments: { instanceId: id, database: 'a`b', sql: 'SELECT 1' } });
  assert.equal(badDb.isError, true);
  assert.equal(seen.queries.length, before, 'aucun SQL émis pour les requêtes refusées');
});

test('MCP : kill_process — id validé, threads système refusés, une seule exécution, type contrôlé', async () => {
  const { app, admin, url, seen } = await setup();
  const id = await create(app, admin);
  const c = await mcpClient(url);
  const r = await c.callTool({ name: 'mysql_manager_kill_process', arguments: { instanceId: id, processId: 4242, killType: 'query' } });
  assert.notEqual(r.isError, true, JSON.stringify(r));
  assert.deepEqual(seen.kills, [{ id: 4242, type: 'query' }]);
  const conn = await c.callTool({ name: 'mysql_manager_kill_process', arguments: { instanceId: id, processId: 4243, killType: 'connection' } });
  assert.notEqual(conn.isError, true);
  assert.deepEqual(seen.kills.at(-1), { id: 4243, type: 'connection' });
  for (const args of [{ processId: 0, killType: 'query' }, { processId: 5, killType: 'query' }, { processId: 6, killType: 'connection' }, { processId: 99, killType: 'connection' }, { processId: 404, killType: 'query' }, { processId: 7, killType: 'all' }]) {
    const bad = await c.callTool({ name: 'mysql_manager_kill_process', arguments: { instanceId: id, ...args } });
    assert.equal(bad.isError, true, JSON.stringify(args));
  }
  assert.equal(seen.kills.length, 2, 'aucun KILL pour system user / event_scheduler / thread du pool / inconnu');
});

test('MCP : get_server_health — détection MariaDB, aucune fuite de secret', async () => {
  const { app, admin, url } = await setup();
  const id = await create(app, admin);
  const c = await mcpClient(url);
  const r = await c.callTool({ name: 'mysql_manager_get_server_health', arguments: { instanceId: id } });
  assert.notEqual(r.isError, true, JSON.stringify(r));
  const out = JSON.parse(r.content[0].text);
  assert.equal(out.flavor, 'mariadb'); assert.equal(out.engine, 'MariaDB'); assert.equal(out.version, '11.4.2');
  assert.ok(!r.content[0].text.includes(PW));
});

test('routes HTTP : JWT exigé, rôles, test-connection admin (mot de passe stocké seulement si la cible ne change pas)', async () => {
  const { app, admin, operator, viewer, seen } = await setup();
  const id = await create(app, admin);
  assert.equal((await app.inject({ url: `${BASE}/instances/${id}/latest` })).statusCode, 401);
  assert.equal((await app.inject({ url: `${BASE}/instances/${id}/latest`, headers: viewer })).statusCode, 200);
  assert.equal((await app.inject({ url: `${BASE}/instances/${id}/sessions`, headers: viewer })).statusCode, 403, 'processus : opérateurs et admins');
  assert.equal((await app.inject({ url: `${BASE}/instances/${id}/databases/app/objects`, headers: viewer })).statusCode, 403);
  assert.equal((await app.inject({ url: `${BASE}/instances/${id}/sessions`, headers: operator })).statusCode, 200);
  assert.equal((await app.inject({ url: `${BASE}/instances/inconnue/sessions`, headers: admin })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `${BASE}/test-connection`, headers: operator, payload: { host: 'h', username: 'u', password: 'p' } })).statusCode, 403);
  const t = (await app.inject({ method: 'POST', url: `${BASE}/test-connection`, headers: admin, payload: { instanceId: id, host: 'db1.lab', username: 'ologicos_monitor', password: '********' } })).json();
  assert.equal(t.ok, true); assert.equal(t.flavor, 'mariadb'); assert.equal(t.engine, 'MariaDB'); assert.equal(t.version, '11.4.2'); assert.equal(t.hostname, 'db1'); assert.equal(t.readOnly, false);
  assert.equal(t.uptimeSec, 1234); assert.deepEqual(t.databases, ['app', 'wp']);
  assert.equal(seen.targets.at(-1).password, PW, 'mot de passe masqué → valeur stockée'); assert.ok(!JSON.stringify(t).includes(PW));
  const n = seen.queries.length;
  const moved = (await app.inject({ method: 'POST', url: `${BASE}/test-connection`, headers: admin, payload: { instanceId: id, host: 'evil.example', username: 'ologicos_monitor', password: '********' } })).json();
  assert.deepEqual(moved, { ok: false, error: 'invalid_input' }, 'hôte modifié : le secret stocké n\'est jamais réutilisé');
  const anon = (await app.inject({ method: 'POST', url: `${BASE}/test-connection`, headers: admin, payload: { host: 'db1.lab', username: 'u', password: '********' } })).json();
  assert.equal(anon.ok, false); assert.equal(seen.queries.length, n, 'aucune requête pour une cible refusée');
});

test('routes HTTP : console en lecture seule (défaut) — écritures refusées avant tout SQL, SELECT en transaction READ ONLY', async () => {
  const { app, admin, operator, seen } = await setup();
  const id = await create(app, admin);
  const post = (headers, sql, database = 'app') => app.inject({ method: 'POST', url: `${BASE}/instances/${id}/query`, headers, payload: { database, sql } });
  const ok = await post(operator, 'SELECT 1 AS x');
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(seen.queries.at(-1).mode, 'userQuery'); assert.equal(seen.queries.at(-1).opts.readOnly, true); assert.equal(seen.queries.at(-1).opts.maxRows, 500); assert.equal(seen.queries.at(-1).opts.timeoutMs, 15000);
  const n = seen.queries.length;
  for (const sql of ['DELETE FROM t', 'COMMIT; DROP TABLE t', 'SELECT 1; SELECT 2', 'SELECT GET_LOCK(\'a\', 10)', 'SET SESSION TRANSACTION READ WRITE', 'USE mysql']) {
    const r = await post(admin, sql); // même un admin
    assert.equal(r.statusCode, 400, `${sql} → ${r.body}`);
  }
  assert.equal((await post(admin, 'SELECT 1', 'a`b')).statusCode, 400);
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
  assert.equal(q.mode, 'userQuery'); assert.equal(q.opts.readOnly, false);
  const ev = (await app.inject({ url: '/api/events?limit=50', headers: admin })).json();
  const text = JSON.stringify(ev);
  assert.match(text, /query\.write/, 'l\'écriture est bien auditée');
  assert.ok(!text.includes('top-secret-literal'), 'le texte SQL n\'est pas audité'); assert.ok(!text.includes(PW));
});

test('routes HTTP : processus — confirmation obligatoire, threads système refusés, ANALYZE (operator) / OPTIMIZE (admin), audit', async () => {
  const { app, admin, operator, viewer, seen } = await setup();
  const id = await create(app, admin);
  const post = (headers, path, payload) => app.inject({ method: 'POST', url: `${BASE}/instances/${id}/${path}`, headers, payload });
  assert.equal((await post(viewer, 'sessions/terminate', { processId: 4242, confirm: 4242 })).statusCode, 403);
  assert.equal((await post(operator, 'sessions/terminate', { processId: 4242 })).statusCode, 400, 'confirm requis');
  assert.equal((await post(operator, 'sessions/terminate', { processId: 4242, confirm: 1 })).statusCode, 400, 'confirm différent');
  assert.equal((await post(operator, 'sessions/terminate', { processId: -5, confirm: -5 })).statusCode, 400);
  assert.equal(seen.kills.length, 0, 'aucun KILL sans confirmation valide');
  assert.equal((await post(operator, 'sessions/terminate', { processId: 5, confirm: 5 })).statusCode, 403, 'system user');
  assert.equal((await post(operator, 'sessions/cancel', { processId: 6, confirm: 6 })).statusCode, 403, 'event_scheduler');
  assert.equal((await post(operator, 'sessions/cancel', { processId: 99, confirm: 99 })).statusCode, 403, 'thread du pool de supervision');
  assert.equal((await post(operator, 'sessions/cancel', { processId: 404, confirm: 404 })).statusCode, 404);
  assert.equal(seen.kills.length, 0);
  assert.equal((await post(operator, 'sessions/cancel', { processId: 4242, confirm: '4242' })).statusCode, 200);
  assert.equal((await post(operator, 'sessions/terminate', { processId: 4242, confirm: 4242 })).statusCode, 200);
  assert.deepEqual(seen.kills, [{ id: 4242, type: 'query' }, { id: 4242, type: 'connection' }]);
  const tb = { database: 'app', table: 'events' };
  assert.equal((await post(viewer, 'maintenance/analyze', tb)).statusCode, 403);
  assert.equal((await post(operator, 'maintenance/optimize', tb)).statusCode, 403, 'OPTIMIZE : admin seulement');
  assert.equal((await post(operator, 'maintenance/analyze', { database: 'app' })).statusCode, 400, 'table requise');
  assert.equal((await post(operator, 'maintenance/analyze', { database: 'a`b', table: 'x' })).statusCode, 400);
  const a = await post(operator, 'maintenance/analyze', tb);
  assert.equal(a.statusCode, 200, a.body);
  assert.equal((await post(admin, 'maintenance/optimize', tb)).statusCode, 200);
  const utils = seen.queries.filter((x) => x.mode === 'utility').map((x) => x.text);
  assert.deepEqual(utils, ['ANALYZE TABLE `app`.`events`', 'OPTIMIZE TABLE `app`.`events`']);
  const ev = JSON.stringify((await app.inject({ url: '/api/events?limit=50', headers: admin })).json());
  assert.match(ev, /process\.kill-connection/); assert.match(ev, /table\.optimize/);
});

test('routes HTTP : export mysqldump réservé aux admins, nom de base validé, 501 sans binaire, jamais le mot de passe en réponse', async () => {
  const { app, admin, operator, seen } = await setup();
  const id = await create(app, admin);
  const url = (db) => `${BASE}/instances/${id}/databases/${encodeURIComponent(db)}/dump`;
  assert.equal((await app.inject({ method: 'POST', url: url('app'), headers: operator, payload: {} })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: url('a`b'), headers: admin, payload: {} })).statusCode, 400);
  const r = await app.inject({ method: 'POST', url: url('app'), headers: admin, payload: {} });
  assert.ok([501, 200].includes(r.statusCode), r.body); // 501 si mysqldump / mariadb-dump absent de l'hôte de test
  assert.ok(!r.body.includes(PW));
  assert.equal(seen.queries.length, 0, 'l\'export n\'utilise pas le connecteur SQL');
});
