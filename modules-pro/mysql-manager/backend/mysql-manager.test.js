// Tests unitaires du module : scanner SQL, détection du moteur, catalogue de requêtes, snapshot (QPS, hit ratio, alertes), arbre de blocage, export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { prepareReadOnly, prepareWrite, tokenize } from './sqlscan.js';
import { detectEngine, preferReplicaSyntax, targetOf, codeOf } from './client.js';
import { buildSnapshot, buildBlockingTree, blockingFromRows, collect } from './collect.js';
import * as Q from './queries.js';
import { redactSql, checkDbName, checkThreadId, quoteIdent, MyErr } from './validate.js';
import { pickBinary, tlsArgs, startDump, resetProbe } from './dump.js';
import { killProcess, runQuery } from './maintenance.js';

const refuses = (sql) => assert.throws(() => prepareReadOnly(sql), (e) => e instanceof MyErr && e.code === 'invalid_input', sql);

test('sqlscan : requêtes de lecture acceptées, texte nettoyé (commentaires retirés, `;` final supprimé)', () => {
  assert.equal(prepareReadOnly('SELECT 1;').text, 'SELECT 1');
  assert.equal(prepareReadOnly("select a, `from`, 'x;y' -- fin\nfrom t # c\n /* c */ where b = '\\';DROP'").text.replace(/\s+/g, ' '), "select a, `from`, 'x;y' from t where b = '\\';DROP'");
  for (const ok of ['SHOW FULL PROCESSLIST', 'SHOW GLOBAL STATUS LIKE \'Thr%\'', 'EXPLAIN SELECT 1', 'DESCRIBE t', 'DESC t', 'WITH x AS (SELECT 1) SELECT * FROM x', 'VALUES ROW(1)', 'TABLE t', '(SELECT 1) UNION (SELECT 2)', 'SELECT REPLACE(a, "x", "y") FROM t', 'SELECT --1', 'SELECT @@version, @x := 1']) {
    assert.doesNotThrow(() => prepareReadOnly(ok), ok);
  }
  assert.match(prepareReadOnly('SELECT 1').hash, /^[0-9a-f]{12}$/);
});

test('sqlscan : corpus d\'évasions refusées (instructions multiples, transaction, écritures, fichiers, verrous, commentaires exécutables)', () => {
  for (const sql of [
    '', '   ', 'SELECT 1; SELECT 2', 'SELECT 1; DROP TABLE t', 'COMMIT; SELECT 1', 'COMMIT', 'ROLLBACK', 'BEGIN', 'START TRANSACTION', 'SET TRANSACTION READ WRITE', 'SET SESSION TRANSACTION READ WRITE', 'SET @a = 1',
    'USE mysql', 'INSERT INTO t VALUES (1)', 'UPDATE t SET a = 1', 'DELETE FROM t', 'REPLACE INTO t VALUES (1)', 'TRUNCATE t', 'DROP TABLE t', 'CREATE TABLE x (a int)', 'ALTER TABLE t ADD c int', 'RENAME TABLE a TO b',
    'WITH x AS (SELECT 1) UPDATE t SET a = 1', 'WITH x AS (SELECT 1) DELETE FROM t', 'WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x',
    "SELECT * FROM t INTO OUTFILE '/tmp/x'", "SELECT * FROM t INTO DUMPFILE '/tmp/x'", 'SELECT a INTO @v FROM t', "LOAD DATA INFILE '/etc/passwd' INTO TABLE t", "SELECT LOAD_FILE('/etc/passwd')",
    'SELECT * FROM t FOR UPDATE', 'SELECT * FROM t FOR SHARE', 'SELECT * FROM t LOCK IN SHARE MODE', 'LOCK TABLES t WRITE', 'SELECT SLEEP(10)', 'SELECT `sleep`(10)', 'SELECT BENCHMARK(1e9, MD5(1))', "SELECT GET_LOCK('a', 100)", 'SELECT SYS_EXEC(\'id\')',
    'SELECT NEXTVAL(s)', 'SELECT NEXT VALUE FOR s', 'KILL 1', 'FLUSH TABLES', 'RESET MASTER', 'PURGE BINARY LOGS BEFORE NOW()', 'GRANT ALL ON *.* TO x', 'CALL p()', 'DO SLEEP(1)', "PREPARE s FROM 'select 1'", 'EXECUTE s', 'HANDLER t OPEN',
    '/*!50000 DROP TABLE t */ SELECT 1', '/*M!100100 DROP TABLE t */ SELECT 1', 'SELECT 1 /*! ; DROP TABLE t */', 'SELECT /* non terminé', "SELECT 'non terminé", 'SELECT `non terminé',
    'ANALYZE TABLE t', 'OPTIMIZE TABLE t', 'REPAIR TABLE t', 'SELECT 1\u0000',
  ]) refuses(sql);
  assert.throws(() => prepareReadOnly('SELECT ' + 'x'.repeat(21_000)), MyErr);
  assert.throws(() => prepareReadOnly(42), MyErr);
});

test('sqlscan : un `;` ou un mot-clé dans un littéral / commentaire / identifiant n\'est pas une instruction', () => {
  assert.doesNotThrow(() => prepareReadOnly("SELECT 'a; DROP TABLE t; -- ' AS x"));
  assert.doesNotThrow(() => prepareReadOnly('SELECT `update`, `drop` FROM `commit`'));
  assert.doesNotThrow(() => prepareReadOnly("SELECT 'it\\'s; DELETE' FROM t"));
  assert.doesNotThrow(() => prepareReadOnly('SELECT 1 /* UPDATE; DELETE */'));
  assert.equal(tokenize('SELECT 1 -- x').at(-1).t, 'comment');
  assert.deepEqual(tokenize('SELECT --1').filter((t) => t.t === 'comment'), []);
});

test('sqlscan : prepareWrite — forme seulement (vide, taille, commentaires exécutables), `;` final retiré', () => {
  assert.equal(prepareWrite('UPDATE t SET a = 1;').text, 'UPDATE t SET a = 1');
  assert.throws(() => prepareWrite(' '), MyErr);
  assert.throws(() => prepareWrite('/*!50000 DROP TABLE t */'), MyErr);
  assert.throws(() => prepareWrite("UPDATE t SET a = 'x"), MyErr);
});

test('validate : noms, identifiants, threads, masquage SQL', () => {
  assert.equal(checkDbName('app'), 'app');
  for (const bad of ['', 'a`b', 'a\\b', ' x', 'x'.repeat(65), 'a\nb', 5, null]) assert.throws(() => checkDbName(bad), MyErr);
  assert.equal(quoteIdent('a`b'), '`a``b`');
  assert.equal(checkThreadId('42'), 42); assert.equal(checkThreadId(7), 7);
  for (const bad of [0, -1, 1.5, 'x', '7; DROP', null, 2 ** 60]) assert.throws(() => checkThreadId(bad), MyErr);
  assert.equal(redactSql("SELECT * FROM u WHERE pw = 'secret\\'s' AND t = \"tok\" AND id = 123456 AND h = 0xDEADBEEF"), "SELECT * FROM u WHERE pw = '?' AND t = '?' AND id = ? AND h = 0x?");
  assert.equal(redactSql(null), null);
  assert.ok(redactSql('SELECT ' + 'a, '.repeat(1000), 50).endsWith('…'));
});

test('client : détection du moteur (MySQL vs MariaDB), version et syntaxe de réplication', () => {
  const m = detectEngine({ version: '11.4.2-MariaDB-ubu2404', flavor: 'mariadb.org binary distribution' });
  assert.deepEqual([m.flavor, m.label, m.version, m.major], ['mariadb', 'MariaDB', 'MariaDB 11.4.2', 11]);
  const my = detectEngine({ version: '8.4.0', flavor: 'MySQL Community Server - GPL' });
  assert.deepEqual([my.flavor, my.version], ['mysql', 'MySQL 8.4.0']);
  assert.equal(detectEngine({ version: '10.11.6', flavor: 'MariaDB Server' }).flavor, 'mariadb');
  assert.equal(detectEngine({ version: '9.1.0', flavor: 'MySQL Community Server - GPL' }).flavor, 'mysql');
  assert.equal(detectEngine(null).flavor, 'mysql');
  assert.equal(preferReplicaSyntax(detectEngine({ version: '8.0.21' })), false);
  assert.equal(preferReplicaSyntax(detectEngine({ version: '8.0.22' })), true);
  assert.equal(preferReplicaSyntax(detectEngine({ version: '9.1.0' })), true);
  assert.equal(preferReplicaSyntax(detectEngine({ version: '10.4.30-MariaDB' })), false);
  assert.equal(preferReplicaSyntax(detectEngine({ version: '10.5.1-MariaDB' })), true);
  assert.equal(preferReplicaSyntax(detectEngine({ version: '11.4.2-MariaDB' })), true);
});

test('client : targetOf — base par défaut facultative, TLS, codes d\'erreur sans message brut', () => {
  const t = targetOf({ host: ' db1 ', username: 'u', password: 'p' });
  assert.deepEqual([t.host, t.port, t.database, t.sslEnabled, t.ignoreSslErrors], ['db1', 3306, undefined, false, true]);
  assert.equal(targetOf({ host: 'h', username: 'u', password: 'p', defaultDatabase: 'app', sslEnabled: true, ignoreSslErrors: false }, { database: 'x' }).database, 'x');
  assert.throws(() => targetOf({ host: 'h', defaultDatabase: 'a`b' }), MyErr);
  assert.equal(codeOf(Object.assign(new Error('Access denied for user root (using password: YES)'), { code: 'AUTH' })), 'AUTH');
  assert.equal(codeOf(Object.assign(new Error('x'), { code: 'MYSQL_ERROR' })), 'error');
  assert.equal(codeOf(new Error('boom')), 'error');
});

test('queries : catalogue compatible MySQL 8/9 et MariaDB 10.5/11 — aliasé, paramétré, listes blanches', () => {
  assert.match(Q.SERVER, /VERSION\(\) AS version, @@version_comment AS flavor, @@hostname AS hostname, @@read_only AS readOnly/);
  assert.match(Q.lockWaits('mysql'), /performance_schema\.data_lock_waits/);
  assert.match(Q.lockWaits('mariadb'), /information_schema\.INNODB_LOCK_WAITS/);
  assert.equal(Q.replicaStatus(true), 'SHOW REPLICA STATUS'); assert.equal(Q.replicaStatus(false), 'SHOW SLAVE STATUS');
  assert.equal(Q.replicaStatusFallback(true), 'SHOW SLAVE STATUS');
  for (const sys of ['information_schema', 'performance_schema', 'mysql', 'sys']) assert.ok(Q.DATABASES.includes(`'${sys}'`), sys);
  for (const v of ['Threads_connected', 'Threads_running', 'Aborted_connects', 'Aborted_clients', 'Questions', 'Slow_queries', 'Uptime', 'Innodb_buffer_pool_read_requests', 'Innodb_buffer_pool_reads', 'Bytes_received', 'Bytes_sent', 'wsrep_cluster_size', 'wsrep_local_state_comment']) assert.ok(Q.STATUS.includes(`'${v}'`), v);
  assert.ok(Q.VARIABLES_Q.includes("'max_connections'") && Q.VARIABLES_Q.includes("'innodb_buffer_pool_size'"));
  assert.match(Q.PROCESSLIST, /information_schema\.PROCESSLIST/); assert.match(Q.TRX, /information_schema\.INNODB_TRX/);
  for (const q of [Q.RESOLVE_TABLE, Q.COLUMNS, Q.INDEXES, Q.FOREIGN_KEYS, Q.OBJECTS_TABLES, Q.PROCESS_BY_ID]) assert.match(q, /\?/, 'valeurs paramétrées');
  for (const q of [Q.DATABASES, Q.TABLES_BY_SIZE, Q.TABLES_BY_FREE, Q.PROCESSLIST, Q.TRX, Q.COLUMNS, Q.INDEXES, Q.OBJECTS_TABLES]) assert.ok(!/\$\{/.test(q));
});

// ── Snapshot ────────────────────────────────────────────────────────────────────────────────────────
const ok = (v) => ({ ok: true, v });
const kv = (o) => Object.entries(o).map(([Variable_name, Value]) => ({ Variable_name, Value: String(Value) }));
const raw = (over = {}) => ({
  server: ok([{ version: '11.4.2-MariaDB', flavor: 'mariadb.org', hostname: 'db1', readOnly: 0 }]), engine: detectEngine({ version: '11.4.2-MariaDB', flavor: 'mariadb.org' }),
  status: ok(kv({ Threads_connected: 85, Threads_running: 4, Aborted_connects: 3, Aborted_clients: 1, Questions: 10_000, Slow_queries: 5, Uptime: 1000, Innodb_buffer_pool_read_requests: 1_000_000, Innodb_buffer_pool_reads: 5000, Innodb_buffer_pool_pages_total: 8192, Innodb_buffer_pool_pages_free: 100, Bytes_received: 1000, Bytes_sent: 5000, wsrep_cluster_size: 3, wsrep_local_state_comment: 'Synced', wsrep_ready: 'ON', wsrep_cluster_status: 'Primary' })),
  vars: ok(kv({ max_connections: 100, innodb_buffer_pool_size: 134217728 })),
  procs: ok([{ id: 11, user: 'app', host: 'h:1', db: 'app', command: 'Query', time: 8, state: 'executing', info: "SELECT * FROM t WHERE k = 'secret'" }, { id: 12, user: 'app', host: 'h:2', db: 'app', command: 'Sleep', time: 100, state: '', info: null },
    { id: 1, user: 'system user', host: '', db: null, command: 'Daemon', time: 99999, state: 'x', info: null }, { id: 99, user: 'ologicos', host: 'h:9', db: null, command: 'Query', time: 0, state: 'x', info: 'SHOW' }]),
  trx: ok([{ trxId: '100', state: 'RUNNING', threadId: 11, xactSec: 50, waitSec: null, rowsLocked: 3, rowsModified: 1, info: null }, { trxId: '101', state: 'LOCK WAIT', threadId: 12, xactSec: 20, waitSec: 15, rowsLocked: 0, rowsModified: 0, info: 'UPDATE t SET a = 1' }]),
  waits: ok([{ requesting: '101', blocking: '100' }]), replica: ok([]), own: [99], ...over,
});
const slowInv = { inv: { at: Date.now(), data: {
  databases: ok([{ name: 'app', charset: 'utf8mb4', tables: 4, dataBytes: '1000', indexBytes: '500', freeBytes: '500', engines: 'InnoDB,Aria' }]),
  bySize: ok([{ db: 'app', name: 'events', engine: 'InnoDB', tableRows: '10', dataBytes: '900', indexBytes: '100', freeBytes: '1000' }]), byFree: ok([]),
} } };

test('snapshot : connexions, occupation, threads actifs, alerte connexions > 80 %, verrou bloquant > 10 s, processus exposés sans les threads système ni ceux de OlogicOS', () => {
  const { snapshot: s } = buildSnapshot(raw(), { now: 1_000_000, slow: slowInv });
  assert.equal(s.flavor, 'mariadb'); assert.equal(s.version, 'MariaDB 11.4.2'); assert.equal(s.engineLabel, 'MariaDB'); assert.equal(s.hostname, 'db1');
  assert.deepEqual([s.connections.connected, s.connections.max, s.connections.usedPct, s.connections.running], [85, 100, 85, 4]);
  assert.deepEqual([s.processes.total, s.processes.active, s.processes.longRunning], [2, 1, 1]); // 11 (Query 8 s) + 12 (Sleep) ; système et pool exclus
  assert.equal(s.blocking.count, 1); assert.equal(s.blocking.heads[0].id, 11); assert.equal(s.blocking.heads[0].maxWaitMs, 15000);
  assert.equal(s.blocking.heads[0].sql, "SELECT * FROM t WHERE k = '?'", 'littéraux masqués dans le snapshot / les événements');
  const kinds = s.alerts.map((a) => a.kind).sort();
  assert.deepEqual(kinds, ['connections-high', 'locks-blocking']);
  assert.equal(s.status, 'degraded');
  assert.equal(s.galera.size, 3); assert.equal(s.galera.ready, true);
  assert.deepEqual([s.databases[0].sizeBytes, s.databases[0].fragPct, s.databases[0].engines], [1500, 25, ['InnoDB', 'Aria']]);
  assert.equal(s.totals.sizeBytes, 1500);
  assert.equal(s.maintenance.topSize[0].fragPct, 50);
});

test('snapshot : QPS entre deux cycles, hit ratio cumulé et récent, alerte sous 90 %, compteur remis à zéro ignoré', () => {
  const a = buildSnapshot(raw(), { now: 1_000_000, slow: slowInv });
  assert.equal(a.snapshot.perf.qps, null, 'premier cycle : pas de débit');
  assert.equal(a.snapshot.innodb.hitPct, 99.5, '(1 - 5000/1000000) × 100');
  assert.equal(a.snapshot.innodb.hitRecentPct, null);
  const b = raw({ status: ok(kv({ Threads_connected: 10, Questions: 10_000 + 600, Slow_queries: 6, Uptime: 1060, Innodb_buffer_pool_read_requests: 1_000_000 + 10_000, Innodb_buffer_pool_reads: 5000 + 2000, Bytes_received: 1000 + 600, Bytes_sent: 5000 + 1200 })) });
  const s = buildSnapshot(b, { prev: a.next, now: 1_060_000, slow: slowInv }).snapshot;
  assert.equal(s.perf.qps, 10, '600 requêtes / 60 s'); assert.equal(s.perf.slowPerSec, 0); assert.equal(s.perf.bytesInPerSec, 10); assert.equal(s.perf.bytesOutPerSec, 20);
  assert.equal(s.innodb.hitRecentPct, 80, '(1 - 2000/10000) × 100');
  const low = s.alerts.find((x) => x.kind === 'cache-low-hit-ratio');
  assert.ok(low); assert.equal(low.hitPct, 80); assert.equal(low.thresholdPct, 90);
  assert.ok(!s.alerts.some((x) => x.kind === 'connections-high'));
  // redémarrage du serveur : l'uptime régresse → aucun débit négatif ni alerte de cache
  const r = buildSnapshot(raw({ status: ok(kv({ Threads_connected: 1, Questions: 5, Uptime: 3, Innodb_buffer_pool_read_requests: 10, Innodb_buffer_pool_reads: 9 })) }), { prev: a.next, now: 1_060_000, slow: slowInv }).snapshot;
  assert.equal(r.perf.qps, null); assert.ok(!r.alerts.some((x) => x.kind === 'cache-low-hit-ratio'));
  // fenêtre trop calme : pas d'alerte de cache
  const calm = buildSnapshot(raw({ status: ok(kv({ Questions: 10_100, Uptime: 1060, Innodb_buffer_pool_read_requests: 1_000_100, Innodb_buffer_pool_reads: 5090 })) }), { prev: a.next, now: 1_060_000 }).snapshot;
  assert.equal(calm.innodb.hitRecentPct, null);
});

test('snapshot : seuils configurables, transaction en attente sans bloqueur connu (vue refusée), sections indisponibles', () => {
  const s = buildSnapshot(raw({ waits: { ok: false, code: 'PERMISSION' } }), { now: 1, cfg: { connectionsWarnPct: 90, blockWarnSec: 20 } }).snapshot;
  assert.ok(!s.alerts.some((a) => a.kind === 'connections-high'), '85 % < 90 %');
  assert.ok(!s.alerts.some((a) => a.kind === 'locks-blocking'), '15 s < 20 s');
  assert.equal(s.blocking.count, 1); assert.equal(s.blocking.waitingOrphans[0].id, 12);
  assert.deepEqual(s.unavailable, [{ section: 'lockWaits', code: 'PERMISSION' }]);
  const o = buildSnapshot(raw({ waits: { ok: false, code: 'PERMISSION' } }), { now: 1 }).snapshot;
  const a = o.alerts.find((x) => x.kind === 'locks-blocking');
  assert.equal(a.id, 'w12'); assert.equal(a.blockingThread, null);
  const down = buildSnapshot(raw({ server: { ok: false, code: 'AUTH' }, status: { ok: false, code: 'AUTH' }, engine: null }), { now: 1 }).snapshot;
  assert.equal(down.status, 'degraded'); assert.equal(down.error, 'AUTH'); assert.equal(down.flavor, null);
});

test('snapshot : réplication (SHOW REPLICA STATUS / SLAVE STATUS) normalisée', () => {
  const rep = (row) => buildSnapshot(raw({ replica: ok([row]) }), { now: 1 }).snapshot.replication;
  assert.deepEqual(rep({ Source_Host: 'm1', Replica_IO_Running: 'Yes', Replica_SQL_Running: 'No', Seconds_Behind_Source: '12', Last_Errno: 0 }), { source: 'm1', io: true, sql: false, lagSec: 12, lastError: null });
  assert.deepEqual(rep({ Master_Host: 'm2', Slave_IO_Running: 'Yes', Slave_SQL_Running: 'Yes', Seconds_Behind_Master: null, Last_SQL_Errno: 1062 }), { source: 'm2', io: true, sql: true, lagSec: null, lastError: 'error' });
  assert.equal(buildSnapshot(raw(), { now: 1 }).snapshot.replication, null);
});

test('blocage : arbre bloqueur → bloqués, attentes multiples, cycle (interblocage) sans boucle infinie, orphelins', () => {
  const t = buildBlockingTree([{ id: 1, blockedBy: [], waitMs: 0 }, { id: 2, blockedBy: [1], waitMs: 3000 }, { id: 3, blockedBy: [2], waitMs: 9000 }, { id: 4, blockedBy: [1, 2], waitMs: 1000 }]);
  assert.equal(t.heads.length, 1); assert.equal(t.heads[0].id, 1); assert.equal(t.heads[0].blockedCount, 3); assert.equal(t.maxWaitMs, 9000); assert.equal(t.count, 3);
  const cyc = buildBlockingTree([{ id: 1, blockedBy: [2], waitMs: 5000 }, { id: 2, blockedBy: [1], waitMs: 4000 }]);
  assert.equal(cyc.heads.length, 1); assert.equal(cyc.heads[0].cycle, true);
  const b = blockingFromRows([{ trxId: 'a', state: 'RUNNING', threadId: 1, xactSec: 5 }, { trxId: 'b', state: 'LOCK WAIT', threadId: 2, waitSec: 7 }, { trxId: 'c', state: 'LOCK WAIT', threadId: 3, waitSec: 2 }],
    [{ requesting: 'b', blocking: 'a' }], [{ id: 1, user: 'alice', host: 'h', db: 'app', info: "UPDATE t SET p = 'pw'" }], { redact: true });
  assert.equal(b.heads[0].id, 1); assert.equal(b.heads[0].user, 'alice'); assert.ok(!b.heads[0].sql.includes('pw'));
  assert.deepEqual(b.waitingOrphans.map((o) => o.id), [3]); assert.equal(b.count, 2);
  assert.equal(blockingFromRows([], [], []).count, 0);
});

// ── collect() : un échec de la cible est un résultat, alertes sur transitions ───────────────────────
function fakeCtx(script) {
  const events = [];
  const rows = (r) => ({ rows: r, columns: [], truncated: false });
  const withPool = async (_t, fn) => fn({ query: async (text) => rows(script(text)), userQuery: async () => rows([]), utility: async () => rows([]), kill: async () => ({ ok: true }), ownThreadIds: () => [], quote: (s) => s });
  return { events, ctx: { connectors: { mysql: { withPool } }, events: { emit: (type, payload, opts) => events.push({ type, payload, opts }) }, db: null, logger: { warn() {} } } };
}
test('collect : transitions d\'alerte → événements mysql-manager.* puis …-recovered ; cible injoignable → degraded puis down puis recovered', async () => {
  let level = 'high';
  const script = (text) => {
    if (/^SELECT VERSION\(\)/.test(text)) return [{ version: '8.4.0', flavor: 'MySQL Community Server', hostname: 'h', readOnly: 0 }];
    if (/^SHOW GLOBAL STATUS/.test(text)) return kv({ Threads_connected: level === 'high' ? 90 : 10, Threads_running: 1, Uptime: 100, Questions: 10 });
    if (/^SHOW GLOBAL VARIABLES/.test(text)) return kv({ max_connections: 100, innodb_buffer_pool_size: 1 });
    return [];
  };
  const { ctx, events } = fakeCtx(script);
  const inst = { id: 'i1', config: { host: 'h', username: 'u', password: 'p' } };
  await collect(inst, ctx, { force: true });
  assert.ok(events.some((e) => e.type === 'mysql-manager.connections-high' && e.opts.instanceId === 'i1' && e.payload.connected === 90));
  assert.ok(events.some((e) => e.type === 'mysql-manager.metrics'));
  const n = events.filter((e) => e.type === 'mysql-manager.connections-high').length;
  await collect(inst, ctx, { force: true });
  assert.equal(events.filter((e) => e.type === 'mysql-manager.connections-high').length, n, 'pas de répétition tant que l\'alerte dure');
  level = 'ok';
  await collect(inst, ctx, { force: true });
  assert.ok(events.some((e) => e.type === 'mysql-manager.connections-recovered'));
  // injoignable
  const bad = { events: [], ctx: null };
  const emitted = [];
  const failing = { connectors: { mysql: { withPool: async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:3306 password=hunter2'), { code: 'CONNECT' }); } } }, events: { emit: (t, p) => emitted.push({ t, p }) }, db: null, logger: { warn() {} } };
  const r1 = await collect({ id: 'i2', config: { host: 'h', username: 'u', password: 'hunter2' } }, failing, { force: true });
  const r2 = await collect({ id: 'i2', config: { host: 'h', username: 'u', password: 'hunter2' } }, failing, { force: true });
  assert.equal(r1.status, 'degraded'); assert.equal(r2.status, 'down');
  assert.ok(emitted.some((e) => e.t === 'mysql-manager.down' && e.p.error === 'CONNECT'));
  assert.ok(!JSON.stringify(emitted).includes('hunter2'), 'aucun secret dans les événements');
  assert.equal(bad.ctx, null);
});

// ── maintenance : kill et console ───────────────────────────────────────────────────────────────────
function maintCtx(procs = {}) {
  const log = { kills: [], user: [] };
  const rows = (r) => ({ rows: r, columns: [], truncated: false });
  const withPool = async (_t, fn) => fn({
    query: async (text, values) => (/WHERE ID = \?/.test(text) ? rows(procs[values[0]] ? [{ id: values[0], ...procs[values[0]] }] : []) : rows([])),
    userQuery: async (text, opts) => { log.user.push({ text, opts }); return rows([{ a: 1 }]); },
    utility: async () => rows([]), kill: async (id, type) => { log.kills.push({ id, type }); return { ok: true }; }, ownThreadIds: () => [50], quote: (s) => s,
  });
  return { log, ctx: { connectors: { mysql: { withPool } } } };
}
const CFG = { host: 'h', username: 'u', password: 'p' };
test('killProcess : confirmation rejouée, threads système / pool / inconnus refusés, KILL QUERY vs KILL CONNECTION', async () => {
  const { ctx, log } = maintCtx({ 7: { user: 'bob', command: 'Query', time: 3 }, 5: { user: 'system user', command: 'Daemon', time: 1 }, 6: { user: 'event_scheduler', command: 'Daemon', time: 1 }, 8: { user: 'x', command: 'Daemon', time: 1 } });
  const code = (p) => p.then(() => 'ok', (e) => e.code);
  assert.equal(await code(killProcess(ctx, CFG, 7, 8, 'query')), 'invalid_input', 'confirm différent');
  assert.equal(await code(killProcess(ctx, CFG, 0, 0, 'query')), 'invalid_input');
  assert.equal(await code(killProcess(ctx, CFG, 7, 7, 'all')), 'invalid_input');
  assert.equal(await code(killProcess(ctx, CFG, 5, 5, 'connection')), 'FORBIDDEN');
  assert.equal(await code(killProcess(ctx, CFG, 6, 6, 'query')), 'FORBIDDEN');
  assert.equal(await code(killProcess(ctx, CFG, 8, 8, 'query')), 'FORBIDDEN', 'COMMAND = Daemon');
  assert.equal(await code(killProcess(ctx, CFG, 50, 50, 'query')), 'FORBIDDEN', 'thread du pool de supervision');
  assert.equal(await code(killProcess(ctx, CFG, 404, 404, 'query')), 'NOT_FOUND');
  assert.deepEqual(log.kills, []);
  assert.equal(await code(killProcess(ctx, CFG, 7, '7', 'query')), 'ok');
  assert.equal(await code(killProcess(ctx, CFG, 7, 7, 'connection')), 'ok');
  assert.deepEqual(log.kills, [{ id: 7, type: 'query' }, { id: 7, type: 'connection' }]);
});

test('runQuery : lecture seule → scanner + userQuery readOnly ; écriture → readOnly false ; base validée', async () => {
  const { ctx, log } = maintCtx();
  const r = await runQuery(ctx, CFG, { database: 'app', sql: 'SELECT 1;' });
  assert.equal(r.readOnly, true); assert.deepEqual(log.user[0], { text: 'SELECT 1', opts: { readOnly: true, maxRows: 500, timeoutMs: 15000, database: 'app' } });
  await runQuery(ctx, CFG, { sql: 'UPDATE t SET a = 1', readOnly: false });
  assert.equal(log.user[1].opts.readOnly, false); assert.equal(log.user[1].opts.database, undefined);
  await assert.rejects(runQuery(ctx, CFG, { database: 'a`b', sql: 'SELECT 1' }), MyErr);
  await assert.rejects(runQuery(ctx, CFG, { sql: 'UPDATE t SET a = 1' }), MyErr);
  assert.equal(log.user.length, 2, 'aucun SQL émis pour les requêtes refusées');
});

// ── Export ──────────────────────────────────────────────────────────────────────────────────────────
test('dump : binaire choisi selon le moteur, TLS adapté, jamais de mot de passe en argv, sans shell, 501 si absent', async () => {
  resetProbe();
  const present = new Set(['mysqldump']);
  const probe = async (b) => present.has(b);
  assert.equal(await pickBinary('mariadb', probe), 'mysqldump');
  resetProbe(); present.add('mariadb-dump');
  assert.equal(await pickBinary('mariadb', probe), 'mariadb-dump');
  assert.equal(await pickBinary('mysql', probe), 'mysqldump');
  assert.deepEqual(tlsArgs('mysqldump', { sslEnabled: true, ignoreSslErrors: true }), ['--ssl-mode=REQUIRED']);
  assert.deepEqual(tlsArgs('mysqldump', { sslEnabled: true, ignoreSslErrors: false }), ['--ssl-mode=VERIFY_CA']);
  assert.deepEqual(tlsArgs('mariadb-dump', { sslEnabled: true, ignoreSslErrors: true }), ['--ssl', '--skip-ssl-verify-server-cert']);
  assert.deepEqual(tlsArgs('mysqldump', { sslEnabled: false }), []);

  const calls = [];
  const spawn = (bin, args, opts) => { calls.push({ bin, args, opts }); const c = new EventEmitter(); c.stdout = new PassThrough(); c.kill = () => {}; setImmediate(() => { c.stdout.end('-- dump\n'); c.emit('close', 0); }); return c; };
  const d = await startDump({ host: 'db1', port: 3306, username: 'u', password: 'S3cret' }, { database: 'app', flavor: 'mariadb' }, { spawn, probe });
  const chunks = []; for await (const c of d.stream) chunks.push(c);
  assert.ok(Buffer.concat(chunks).length > 0); await d.done;
  assert.equal(calls[0].bin, 'mariadb-dump'); assert.equal(calls[0].opts.shell, false);
  assert.ok(!calls[0].args.join(' ').includes('S3cret'), 'mot de passe jamais en argv'); assert.equal(calls[0].opts.env.MYSQL_PWD, 'S3cret');
  assert.deepEqual(calls[0].args.slice(-2), ['--', 'app']);
  assert.match(d.filename, /^app-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.sql\.gz$/);
  await assert.rejects(startDump({ host: 'h', username: 'u', password: 'p' }, { database: '--all-databases`' }, { spawn, probe }), MyErr);
  resetProbe();
  await assert.rejects(startDump({ host: 'h', username: 'u', password: 'p' }, { database: 'app' }, { spawn, probe: async () => false }), (e) => e.code === 'UNAVAILABLE');
});
