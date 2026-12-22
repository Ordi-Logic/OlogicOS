// Intégration du module oracle-manager : loader réel, manifeste, MCP, routes HTTP (JWT, rôles, lecture seule), fédération.
// Aucun Oracle : le connecteur `oracle` du cœur est remplacé par un faux `withPool` après le démarrage.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import { checkReadOnly, checkWrite } from '../../../modules-enterprise/oracle-manager/backend/sql.js';
import { buildBlocking } from '../../../modules-enterprise/oracle-manager/backend/ops.js';
import { buildSnapshot } from '../../../modules-enterprise/oracle-manager/backend/collect.js';
import { buildSelect } from '../../../modules-enterprise/oracle-manager/backend/report.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const PW = 'SECRET-ORA-PW-7';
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
  const seen = { targets: [], queries: [], user: [], kills: [] };
  app.modules.connectors.oracle.withPool = async (target, fn) => {
    seen.targets.push(target);
    return fn({
      query: async (text, binds, opts) => {
        seen.queries.push({ text, binds, opts });
        if (/FROM v\$session WHERE sid = :sid/.test(text)) return { rows: binds.sid === 77 ? [{ SID: 77, SERIAL: 4321, USERNAME: 'APP' }] : binds.sid === 5 ? [{ SID: 5, SERIAL: 1, USERNAME: 'OLOGICOS_MONITOR' }] : [], columns: [], truncated: false };
        return { rows: [{ OK: 1 }], columns: ['OK'], truncated: false };
      },
      userQuery: async (text, opts) => { seen.user.push({ text, opts }); return { rows: [{ X: 1 }], columns: ['X'], truncated: false }; },
      kill: async (sid, serial) => { seen.kills.push([sid, serial]); return { ok: true }; },
    });
  };
  return { app, url, seen, admin: await login('admin@x.io'), viewer: await login('viewer@x.io') };
}
const CFG = { instanceName: 'ORA-Lab', host: 'ora1.lab', port: 1521, serviceName: 'FREEPDB1', username: 'ologicos_monitor', password: PW, readOnlyMode: true };
const mcpClient = async (url) => {
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  return c;
};

test('loader réel : manifeste valide, outils MCP oracle_manager_* (kill + écriture destructifs), mot de passe chiffré et masqué', async () => {
  const { app, admin, url } = await setup();
  const m = (await app.inject({ url: '/api/modules', headers: admin })).json().find((x) => x.id === 'oracle-manager');
  assert.equal(m?.status, 'loaded', m?.error);
  assert.deepEqual(m.manifest.connectors, ['oracle']);
  const c = await mcpClient(url);
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('oracle_manager_'));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['oracle_manager_check_blocking_sessions', 'oracle_manager_get_instance_health', 'oracle_manager_get_tablespaces', 'oracle_manager_get_top_sql', 'oracle_manager_kill_session', 'oracle_manager_list_sessions', 'oracle_manager_run_readonly_select', 'oracle_manager_run_write_query']);
  assert.deepEqual(tools.filter((t) => t.annotations?.destructiveHint === true).map((t) => t.name).sort(), ['oracle_manager_kill_session', 'oracle_manager_run_write_query']);
  for (const t of tools) assert.ok(t.inputSchema.properties?.instanceId && t.inputSchema.properties?.instanceIds, `${t.name} : instanceId ou instanceIds injecté par le cœur`);
  const mk = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'oracle-manager', name: 'ORA-Lab', config: CFG } });
  assert.equal(mk.statusCode, 201, mk.body);
  const list = JSON.stringify((await app.inject({ url: '/api/instances', headers: admin })).json());
  assert.ok(!list.includes(PW), 'mot de passe fuité dans GET /api/instances'); assert.match(list, /\*{8}/);
});

test('MCP : le secret déchiffré atteint le connecteur, SELECT plafonné à 50 en lecture seule, écriture refusée sans fuite', async () => {
  const { app, admin, url, seen } = await setup();
  const mk = (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'oracle-manager', name: 'ORA-Lab', config: CFG } })).json();
  const id = mk.id ?? mk._id;
  const c = await mcpClient(url);
  const ok = await c.callTool({ name: 'oracle_manager_run_readonly_select', arguments: { instanceId: id, query: 'SELECT 1 AS x FROM dual;' } });
  assert.notEqual(ok.isError, true, JSON.stringify(ok));
  assert.equal(seen.targets.at(-1).password, PW, 'secret déchiffré côté backend uniquement');
  assert.equal(seen.targets.at(-1).serviceName, 'FREEPDB1');
  assert.equal(seen.user.at(-1).opts.maxRows, 50); assert.equal(seen.user.at(-1).opts.readOnly, true);
  assert.equal(seen.user.at(-1).text, 'SELECT 1 AS x FROM dual');
  const n = seen.user.length;
  const bad = await c.callTool({ name: 'oracle_manager_run_readonly_select', arguments: { instanceId: id, query: 'DELETE FROM t' } });
  assert.equal(bad.isError, true); assert.ok(!JSON.stringify(bad).includes(PW)); assert.match(bad.content[0].text, /invalid_input/);
  const w = await c.callTool({ name: 'oracle_manager_run_write_query', arguments: { instanceId: id, query: 'DELETE FROM t', confirm: true } });
  assert.equal(w.isError, true); assert.match(w.content[0].text, /read_only/);
  assert.equal(seen.user.length, n, 'aucun SQL émis');
});

test('routes HTTP : JWT exigé, test-connection réservé aux admins, kill refusé en lecture seule', async () => {
  const { app, admin, viewer, seen } = await setup();
  const mk = (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'oracle-manager', name: 'ORA-Lab', config: CFG } })).json();
  const id = mk.id ?? mk._id;
  const base = '/api/modules/oracle-manager';
  assert.equal((await app.inject({ url: `${base}/instances/${id}/latest` })).statusCode, 401);
  assert.equal((await app.inject({ url: `${base}/instances/${id}/latest`, headers: viewer })).statusCode, 200);
  assert.equal((await app.inject({ url: `${base}/instances/${id}/sessions`, headers: viewer })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: `${base}/test-connection`, headers: viewer, payload: { host: 'h', username: 'u', password: 'p' } })).statusCode, 403);
  const t = (await app.inject({ method: 'POST', url: `${base}/test-connection`, headers: admin, payload: { instanceId: id, host: CFG.host, username: CFG.username, password: '********' } })).json();
  assert.equal(t.ok, true); assert.equal(seen.targets.at(-1).password, PW, 'mot de passe masqué → valeur stockée');
  assert.ok(!JSON.stringify(t).includes(PW));
  const moved = (await app.inject({ method: 'POST', url: `${base}/test-connection`, headers: admin, payload: { instanceId: id, host: 'autre.lab', username: CFG.username, password: '********' } })).json();
  assert.equal(moved.ok, false, 'hôte modifié : le mot de passe stocké n\'est pas réutilisé');
  const n = seen.queries.length;
  const kill = await app.inject({ method: 'POST', url: `${base}/instances/${id}/sessions/kill`, headers: admin, payload: { sid: 77, confirm: 77 } });
  assert.equal(kill.statusCode, 403, kill.body);
  assert.equal(seen.queries.length, n); assert.deepEqual(seen.kills, []);
  assert.equal((await app.inject({ url: `${base}/instances/inconnue/sessions`, headers: admin })).statusCode, 404);
});

test('MCP kill_session : lecture seule refusée ; session inconnue ou de supervision refusée ; ALTER SYSTEM seulement après préflight', async () => {
  const { app, admin, url, seen } = await setup();
  const mk = async (name, readOnlyMode) => (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'oracle-manager', name, config: { ...CFG, instanceName: name, readOnlyMode } } })).json();
  const ro = await mk('ORA-RO', true); const rw = await mk('ORA-RW', false);
  const c = await mcpClient(url);
  const call = (instanceId, sid) => c.callTool({ name: 'oracle_manager_kill_session', arguments: { instanceId, sid } }).catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
  let r = await call(ro.id ?? ro._id, 77);
  assert.equal(r.isError, true); assert.match(r.content[0].text, /read_only/); assert.deepEqual(seen.kills, []);
  r = await call(rw.id ?? rw._id, 9);
  assert.equal(r.isError, true); assert.match(r.content[0].text, /NOT_FOUND/);
  r = await call(rw.id ?? rw._id, 5);
  assert.equal(r.isError, true); assert.match(r.content[0].text, /FORBIDDEN/); assert.deepEqual(seen.kills, []);
  r = await call(rw.id ?? rw._id, 77);
  assert.notEqual(r.isError, true, JSON.stringify(r));
  assert.deepEqual(seen.kills, [[77, 4321]]);
});

test('analyse SQL : lecture seule stricte, écriture bornée', () => {
  assert.equal(checkReadOnly("SELECT 'a;b' AS x /* ; */ FROM dual;").text, "SELECT 'a;b' AS x   FROM dual");
  assert.equal(checkReadOnly("WITH t AS (SELECT q'[it's;]' c FROM dual) SELECT * FROM t").text.startsWith('WITH'), true);
  for (const bad of ['DELETE FROM t', 'SELECT 1 FROM dual; DROP TABLE t', 'SELECT * FROM t FOR UPDATE', 'SELECT * FROM t@lien', 'SELECT dbms_lock.sleep(5) FROM dual', 'SELECT utl_http.request(\'x\') FROM dual', 'BEGIN null; END;', 'SELECT 1 INTO x FROM dual', '/* x', "SELECT 'x", '', '   ']) {
    assert.throws(() => checkReadOnly(bad), (e) => e.code === 'invalid_input', bad);
  }
  assert.equal(checkWrite('UPDATE t SET a = 1 WHERE b = 2;').text, 'UPDATE t SET a = 1 WHERE b = 2');
  for (const bad of ['ALTER SYSTEM KILL SESSION \'1,2\'', 'ALTER DATABASE OPEN', 'DROP USER x CASCADE', 'GRANT DBA TO x', 'BEGIN null; END;', 'UPDATE t SET a = dbms_random.value', 'UPDATE a SET b = 1; DELETE FROM c']) {
    assert.throws(() => checkWrite(bad), (e) => e.code === 'invalid_input', bad);
  }
});

test('blocage : racines, comptage, cycle, SQL masqué', () => {
  const rows = [
    { SID: 10, SERIAL: 1, USERNAME: 'A', BLOCKED_BY: null, WAIT_S: 0, SQL_TEXT: "UPDATE t SET c = 'secret' WHERE id = 12345" },
    { SID: 11, SERIAL: 2, USERNAME: 'B', BLOCKED_BY: 10, WAIT_S: 30 }, { SID: 12, SERIAL: 3, USERNAME: 'C', BLOCKED_BY: 11, WAIT_S: 12 },
    { SID: 20, SERIAL: 4, USERNAME: 'D', BLOCKED_BY: 21, WAIT_S: 5 }, { SID: 21, SERIAL: 5, USERNAME: 'E', BLOCKED_BY: 20, WAIT_S: 6 },
  ];
  const b = buildBlocking(rows, { redact: true });
  assert.equal(b.count, 4);
  const head = b.heads.find((h) => h.sid === 10);
  assert.equal(head.blockedCount, 2); assert.equal(head.maxWaitSec, 30);
  assert.ok(!head.sql.includes('secret') && !head.sql.includes('12345'));
  assert.ok(b.heads.some((h) => h.cycle === true), 'interblocage détecté');
});

test('snapshot : seuils de tablespace, sessions et blocage → alertes ; bloc en échec → section indisponible', () => {
  const ok = (v) => ({ ok: true, v }); const ko = { ok: false, code: 'PERMISSION' };
  const raw = {
    instance: ok([{ INSTANCE_NAME: 'FREE', VERSION: '23.0.0.0.0', STARTED: new Date(Date.now() - 3600_000), CLUSTERED: 'NO' }]), database: ok([{ NAME: 'FREE', OPEN_MODE: 'READ WRITE', LOG_MODE: 'ARCHIVELOG', ROLE: 'PRIMARY' }]),
    sessions: ok([{ TOTAL: 90, ACTIVE_COUNT: 4 }]), limit: ok([{ CUR: 90, LIM: 100 }]), metrics: ko,
    tablespaces: ok([{ NAME: 'USERS', KIND: 'PERMANENT', USED_MB: 98, SIZE_MB: 100, USED_PCT: 98 }, { NAME: 'SYSAUX', KIND: 'PERMANENT', USED_MB: 10, SIZE_MB: 100, USED_PCT: 10 }]),
    blocking: ok([]),
  };
  const s = buildSnapshot(raw, { cfg: {} });
  assert.equal(s.status, 'degraded');
  assert.deepEqual(s.alerts.map((a) => `${a.kind}:${a.id}:${a.severity}`).sort(), ['sessions-high:sessions:warning', 'tablespace-full:USERS:critical']);
  assert.deepEqual(s.unavailable, [{ section: 'metrics', code: 'PERMISSION' }]);
  assert.ok(s.uptimeSec >= 3599);
});

test('rapport : identifiants prouvés par le catalogue, valeurs liées', () => {
  const known = new Set(['ID', 'NOM', 'CREE_LE']);
  const { text, binds } = buildSelect({ schema: 'APP', name: 'CLIENTS', known, fields: ['ID', 'NOM'], whereFilters: [{ field: 'NOM', op: 'contains', value: "a'b%" }, { field: 'ID', op: 'gt', value: 3 }], periodField: 'CREE_LE', period: { from: '2026-01-01', to: '2026-02-01' } });
  assert.match(text, /^SELECT "ID", "NOM" FROM "APP"\."CLIENTS" WHERE UPPER\(TO_CHAR\("NOM"\)\) LIKE UPPER\(:p0\) ESCAPE '\\' AND "ID" > :p1 AND "CREE_LE" >= :p2 AND "CREE_LE" <= :p3$/);
  assert.equal(binds.p0, "%a'b\\%%"); assert.equal(binds.p1, 3); assert.ok(binds.p2 instanceof Date);
  assert.throws(() => buildSelect({ schema: 'APP', name: 'CLIENTS', known, fields: ['ID"; DROP'] }), (e) => e.code === 'invalid_input');
});
