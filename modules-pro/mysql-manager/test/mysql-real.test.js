// Intégration RÉELLE du module mysql-manager contre un vrai MySQL / MariaDB (opt-in).
//   TEST_MYSQL_URI=mysql://root:pw@127.0.0.1:3306 node --test src/mysql-real.test.js
// Sans TEST_MYSQL_URI : tout est ignoré. Ne crée et ne supprime QUE la base `ologicos_test_<aléa>`. Aucune autre base n'est touchée.
// Le compte du URI doit pouvoir créer une base, voir tous les threads (PROCESS) et en tuer (CONNECTION_ADMIN / SUPER).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import { createMysqlConnector } from '../../../core/backend/src/connectors/mysql.js';

const URI = process.env.TEST_MYSQL_URI;
const skip = URI ? false : 'TEST_MYSQL_URI non défini (test MySQL / MariaDB réel opt-in)';
const BASE = '/api/modules/mysql-manager';
const DB = `ologicos_test_${randomBytes(5).toString('hex')}`;
const EVIL = 'evil`; DROP TABLE accounts; --';
const q = (s) => `\`${s.replaceAll('`', '``')}\``;

let admin; let app; let hdr; let id; let idW; let target;
const conns = [];
const api = (method, url, payload) => app.inject({ method, url: `${BASE}${url}`, headers: hdr, payload });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const open = async () => { const c = await mysql.createConnection({ uri: URI, database: DB }); conns.push(c); return c; };

before(async () => {
  if (skip) return;
  const u = new URL(URI);
  target = { host: u.hostname, port: Number(u.port || 3306), username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
  admin = await mysql.createConnection({ uri: URI });
  await admin.query(`CREATE DATABASE ${q(DB)} CHARACTER SET utf8mb4`);
  await admin.query(`CREATE TABLE ${q(DB)}.accounts (id INT PRIMARY KEY, note VARCHAR(100)) ENGINE=InnoDB`);
  await admin.query(`INSERT INTO ${q(DB)}.accounts SELECT seq, CONCAT('n', seq) FROM (SELECT 1 AS seq UNION SELECT 2 UNION SELECT 3) s`);
  await admin.query(`CREATE TABLE ${q(DB)}.orders (id INT AUTO_INCREMENT PRIMARY KEY, account_id INT, total DECIMAL(10,2), KEY ix_total (total), CONSTRAINT fk_acc FOREIGN KEY (account_id) REFERENCES accounts(id)) ENGINE=InnoDB`);
  await admin.query(`CREATE TABLE ${q(DB)}.${q(EVIL)} (a INT)`);

  const repos = memoryRepos();
  await repos.users.create({ email: 'admin@x.io', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: 'root-key-0123456789-abcdefghij', SCHEDULER_ENABLED: 'false' });
  app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  const tok = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@x.io', password: 'correct-horse' } })).json().accessToken;
  hdr = { authorization: `Bearer ${tok}` };
  const mk = async (name, extra) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: hdr, payload: { moduleId: 'mysql-manager', name, config: { instanceName: name, ...target, allowWriteQueries: false, ...extra } } });
    assert.equal(r.statusCode, 201, r.body); const j = r.json(); return j.id ?? j._id;
  };
  id = await mk('My-ro', {}); idW = await mk('My-rw', { allowWriteQueries: true });
});

after(async () => {
  if (skip) return;
  for (const c of conns) await c.end().catch(() => {});
  await admin.query(`DROP DATABASE IF EXISTS ${q(DB)}`).catch(() => {});
  await admin.end().catch(() => {});
  await app?.close();
});

test('test-connection : moteur détecté (MySQL ou MariaDB), version, uptime, base listée', { skip }, async () => {
  const r = (await api('POST', '/test-connection', { host: target.host, port: target.port, username: target.username, password: target.password })).json();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(['mysql', 'mariadb'].includes(r.flavor)); assert.match(r.version, /^\d+\.\d+\.\d+$/); assert.ok(r.uptimeSec > 0); assert.ok(r.databases.includes(DB));
});

test('refresh : catalogue compatible (aucune section indisponible), bases, tables fragmentées', { skip }, async () => {
  const r = (await api('POST', `/instances/${id}/refresh`, {})).json();
  assert.ok(['ok', 'degraded'].includes(r.status), JSON.stringify(r));
  const s = r.snapshot;
  assert.deepEqual(s.unavailable, [], JSON.stringify(s.unavailable));
  assert.ok(s.connections.connected >= 1 && s.connections.max > 0);
  assert.ok(s.databases.some((d) => d.name === DB && d.tables === 3));
  assert.ok(s.innodb.bufferPoolBytes > 0);
});

test('console lecture seule : écritures refusées PAR LE MOTEUR (connecteur direct, sans scanner), table inchangée, session non empoisonnée', { skip }, async () => {
  const c = createMysqlConnector();
  try {
    await c.withPool({ ...target, database: DB }, async ({ userQuery, query }) => {
      for (const sql of [`DELETE FROM accounts`, `DROP TABLE accounts`, `INSERT INTO accounts VALUES (99, 'x')`, `CREATE TABLE t2 (a INT)`]) {
        await assert.rejects(userQuery(sql, { readOnly: true }), (e) => ['READ_ONLY', 'PERMISSION'].includes(e.code), sql);
      }
      assert.equal((await query('SELECT COUNT(*) AS n FROM accounts')).rows[0].n, '3');
      const again = await userQuery('SELECT @@transaction_read_only AS ro', { readOnly: false }); // la session a été remise en lecture/écriture
      assert.equal(String(again.rows[0].ro), '0');
    });
  } finally { await c.close(); }
});

test('console HTTP : lecture seule par défaut, écriture seulement si allowWriteQueries, multi-instructions refusées', { skip }, async () => {
  const ok = await api('POST', `/instances/${id}/query`, { database: DB, sql: 'SELECT COUNT(*) AS n FROM accounts' });
  assert.equal(ok.statusCode, 200, ok.body); assert.equal(ok.json().rows[0].n, '3');
  for (const sql of ['DELETE FROM accounts', 'SELECT 1; DELETE FROM accounts', 'COMMIT; DROP TABLE accounts']) assert.equal((await api('POST', `/instances/${id}/query`, { database: DB, sql })).statusCode, 400, sql);
  const w = await api('POST', `/instances/${idW}/query`, { database: DB, sql: "INSERT INTO accounts VALUES (10, 'w')" });
  assert.equal(w.statusCode, 200, w.body);
  assert.equal((await api('POST', `/instances/${idW}/query`, { database: DB, sql: 'DELETE FROM accounts; DELETE FROM orders' })).statusCode, 400, 'multi-instructions : refusées par le driver');
  assert.equal((await api('POST', `/instances/${id}/query`, { database: DB, sql: 'SELECT COUNT(*) AS n FROM accounts' })).json().rows[0].n, '4');
});

test('timeout : SELECT SLEEP(30) coupé avant 30 s', { skip }, async () => {
  const c = createMysqlConnector();
  try {
    const t0 = Date.now();
    await c.withPool({ ...target, database: DB }, ({ userQuery }) => userQuery('SELECT SLEEP(30)', { readOnly: true, timeoutMs: 2000 })).catch(() => undefined);
    assert.ok(Date.now() - t0 < 10_000, 'interrompu par max_execution_time / max_statement_time');
  } finally { await c.close(); }
});

test('verrou réel : arbre de blocage, refus des threads système, KILL du bloqueur', { skip }, async () => {
  const holder = await open(); const waiter = await open();
  await holder.query('START TRANSACTION'); await holder.query("UPDATE accounts SET note = 'locked' WHERE id = 1");
  const [[hid]] = await holder.query('SELECT CONNECTION_ID() AS id');
  await waiter.query('SET SESSION innodb_lock_wait_timeout = 30');
  const pending = waiter.query("UPDATE accounts SET note = 'blocked' WHERE id = 1").catch((e) => e);
  await sleep(1500);
  const b = (await api('GET', `/instances/${id}/blocking`)).json();
  assert.ok(b.count >= 1); assert.equal(b.heads[0].id, Number(hid.id)); assert.ok(b.heads[0].children.length >= 1);
  const sys = (await api('GET', `/instances/${id}/sessions`)).json().sessions.find((s) => s.system);
  if (sys) assert.equal((await api('POST', `/instances/${id}/sessions/terminate`, { processId: sys.id, confirm: sys.id })).statusCode, 403);
  const r = await api('POST', `/instances/${id}/sessions/terminate`, { processId: Number(hid.id), confirm: Number(hid.id) });
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(!((await pending) instanceof Error), 'le thread en attente a obtenu le verrou après le KILL');
});

test('explorateur : tables, description (PK/FK/index), aperçu, nom de table hostile inoffensif, table inconnue', { skip }, async () => {
  const o = (await api('GET', `/instances/${id}/databases/${encodeURIComponent(DB)}/objects`)).json();
  assert.deepEqual(o.tables.map((t) => t.name).sort(), ['accounts', 'evil`; DROP TABLE accounts; --', 'orders'].sort());
  const d = (await api('GET', `/instances/${id}/databases/${encodeURIComponent(DB)}/tables/orders`)).json();
  assert.equal(d.foreignKeys[0].refTable, 'accounts'); assert.ok(d.indexes.some((i) => i.primary)); assert.ok(d.columns.some((c) => c.key === 'PRI'));
  assert.equal((await api('GET', `/instances/${id}/databases/${encodeURIComponent(DB)}/tables/${encodeURIComponent(EVIL)}/preview`)).statusCode, 200);
  assert.equal((await api('GET', `/instances/${id}/databases/${encodeURIComponent(DB)}/tables/nope`)).statusCode, 404);
  assert.equal((await admin.query(`SELECT COUNT(*) AS n FROM ${q(DB)}.accounts`))[0][0].n > 0, true, 'table accounts intacte');
});

test('maintenance : ANALYZE puis OPTIMIZE (nom hostile inoffensif)', { skip }, async () => {
  for (const [path, table] of [['analyze', 'accounts'], ['optimize', 'orders'], ['analyze', EVIL]]) {
    const r = await api('POST', `/instances/${id}/maintenance/${path}`, { database: DB, table });
    assert.equal(r.statusCode, 200, r.body);
  }
  assert.equal((await api('POST', `/instances/${id}/maintenance/analyze`, { database: DB, table: 'nope' })).statusCode, 404);
});

test('pool borné : jamais plus de 3 connexions « ologicos » ouvertes', { skip }, async () => {
  const c = createMysqlConnector();
  try {
    let max = 0;
    await Promise.all(Array.from({ length: 10 }, () => c.withPool({ ...target, database: DB }, async ({ query }) => {
      await query('SELECT SLEEP(0.2)');
      const n = (await admin.query("SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST WHERE DB = ? AND ID <> CONNECTION_ID()", [DB]))[0][0].n;
      max = Math.max(max, Number(n));
    })));
    assert.ok(max <= 3 + conns.length, `connexions observées : ${max}`);
  } finally { await c.close(); }
});
