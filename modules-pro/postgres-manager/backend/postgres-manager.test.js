// Tests du module (node --test) : aucun PostgreSQL requis, faux connecteur `pg` scénarisé. Aucun import du cœur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as V from './validate.js';
import * as S from './sqlscan.js';
import * as Q from './queries.js';
import { targetOf, codeOf } from './client.js';
import { buildSnapshot, buildBlockingTree, collect } from './collect.js';
import * as M from './maintenance.js';
import * as mcp from './mcp.js';
import { isReadOnly } from './routes.js';
import { stateOf, forget } from './state.js';

const code = (fn) => { try { fn(); return 'no-error'; } catch (e) { return e.code; } };
const acode = (p) => p.then(() => 'no-error', (e) => e.code ?? e.message);
const PASSWORD = 'SuperSecret!42';
const CFG = { host: 'pg1.lab', port: 5432, defaultDatabase: 'postgres', username: 'ologicos_monitor', password: PASSWORD, sslMode: 'prefer', allowWriteQueries: false, pollingIntervalSec: 10 };

// ── Manifeste ───────────────────────────────────────────────────────────────────────────────────────
test('manifeste : connecteur pg, mot de passe chiffré, écritures désactivées par défaut, 8 outils MCP typés', () => {
  const m = JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8'));
  const f = Object.fromEntries(m.instanceConfig.schema.map((x) => [x.key, x]));
  assert.equal(m.id, 'postgres-manager');
  assert.deepEqual(m.connectors, ['pg']);
  assert.equal(m.instanceConfig.autoGenerateFromSchema, false);
  assert.equal(f.password.type, 'secret'); assert.equal(f.password.encrypted, true); assert.equal(f.password.required, true);
  assert.equal(f.port.default, 5432); assert.equal(f.defaultDatabase.default, 'postgres');
  assert.equal(f.sslMode.type, 'select'); assert.deepEqual(f.sslMode.options, ['disable', 'prefer', 'require', 'verify-ca']); assert.equal(f.sslMode.default, 'prefer');
  assert.equal(f.allowWriteQueries.default, false);
  assert.equal(f.pollingIntervalSec.default, 30); assert.equal(f.pollingIntervalSec.min, 10); assert.equal(f.pollingIntervalSec.max, 3600);
  for (const k of ['instanceName', 'host', 'username', 'password']) assert.equal(f[k].required, true);
  assert.equal(m.mcp.tools.filter((t) => !t.internal).length, 8);
  assert.deepEqual(m.mcp.tools.filter((t) => t.internal).map((t) => [t.name, t.readOnly]), [['postgres_manager_report_extract', true], ['postgres_manager_report_introspect', true]]);
  const byName = Object.fromEntries(m.mcp.tools.map((t) => [t.name, t]));
  for (const t of m.mcp.tools) { assert.match(t.name, /^postgres_manager_/); assert.ok(!('instanceId' in (t.inputSchema.properties ?? {}))); assert.ok(!('dangerous' in t)); assert.ok(t.readOnly === true || typeof t.destructive === "boolean"); }
  assert.equal(byName.postgres_manager_terminate_session.destructive, true);
  assert.equal(byName.postgres_manager_run_write_query.destructive, true);
  assert.equal(byName.postgres_manager_terminate_session.readOnly, undefined);
  for (const n of ['get_server_health', 'get_active_queries_and_locks', 'inspect_schema', 'run_readonly_query']) assert.equal(byName[`postgres_manager_${n}`].readOnly, true);
  assert.deepEqual(byName.postgres_manager_run_readonly_query.inputSchema.required, ['database', 'sql']);
  for (const e of m.events) assert.match(e, /^postgres-manager\./);
  for (const e of ['connections-high', 'locks-blocking', 'cache-low-hit-ratio']) assert.ok(m.events.includes(`postgres-manager.${e}`));
  for (const t of m.mcp.tools) assert.equal(typeof mcp[t.handler], 'function', t.handler);
});

// ── Scanner SQL (défense en profondeur de la console / du MCP) ──────────────────────────────────────
test('sqlscan : requêtes de lecture légitimes acceptées, texte nettoyé', () => {
  assert.equal(S.prepareReadOnly('  /* x */ -- y\n select * from t;').text, 'select * from t');
  for (const ok of [
    'SELECT 1', 'with a as (select 1) select * from a', 'VALUES (1),(2)', 'TABLE foo', 'SHOW max_connections', 'EXPLAIN SELECT 1', '(select 1) union (select 2)',
    'SELECT "delete", "update" FROM t', "SELECT 'DELETE; DROP' AS a", 'SELECT $$a;b$$', 'SELECT $q$ x ; y $q$', "SELECT E'a\\'b; c'",
    'SELECT * FROM t ORDER BY a FETCH FIRST 3 ROWS ONLY', 'SELECT CASE WHEN a THEN 1 END FROM t', 'SELECT a::int, $1 FROM t', 'select 1 -- ;drop table x',
    'SELECT /* a; /* b */ c */ 1', "SELECT * FROM pg_stat_activity WHERE query ILIKE '%pg_terminate_backend(%'",
  ]) assert.equal(code(() => S.prepareReadOnly(ok)), 'no-error', ok);
  assert.equal(S.prepareReadOnly('SELECT 1').hash.length, 12);
});

test('sqlscan : évasions refusées (instructions multiples, COMMIT, SET, fonctions dangereuses, SQL dynamique)', () => {
  for (const bad of [
    'select 1; select 2', 'commit; drop table x', 'COMMIT', 'ROLLBACK', 'BEGIN', 'set transaction_read_only = off', 'SET ROLE postgres', 'RESET ALL', 'DISCARD ALL', 'drop table x',
    'insert into t values (1)', 'update t set a=1', 'delete from t', 'truncate t', 'create table t(a int)', 'alter system set x=1', 'grant all on t to x', 'copy t to program \'x\'',
    'call proc()', 'do $$ begin end $$', 'vacuum', 'analyze', 'listen x', 'notify x', 'prepare p as select 1', 'execute p', 'lock table t',
    'with x as (delete from t returning *) select * from x', 'with x as (insert into t values (1) returning *) select * from x', 'select * into t2 from t',
    'select pg_terminate_backend(1)', 'select pg_cancel_backend(1)', 'select pg_catalog.pg_terminate_backend (1)', 'select "pg_terminate_backend"(1)', 'select pg_terminate_backend/**/(1)',
    'select U&"pg_terminate\\005fbackend"(1)', 'select PG_TERMINATE_BACKEND(1)', 'select pg_sleep(100)', 'select pg_reload_conf()', 'select pg_read_file(\'/etc/passwd\')', 'select * from pg_ls_dir(\'.\')',
    "select lo_import('/etc/passwd')", 'select lo_export(1, \'/tmp/x\')', "select dblink('a','b')", "select set_config('transaction_read_only','off',false)", "select nextval('s')", 'select pg_advisory_lock(1)',
    "select query_to_xml($$select pg_terminate_backend(1)$$, true, true, '')", "select table_to_xml('t', true, true, '')", "select cursor_to_xml('c', 1, true, true, '')",
    '', '   ', '-- seulement un commentaire', ';', "select 'abc", 'select "abc', 'select 1 /* x', 'select $$ x',
  ]) assert.notEqual(code(() => S.prepareReadOnly(bad)), 'no-error', bad);
  assert.equal(code(() => S.prepareReadOnly(`SELECT '${'x'.repeat(21_000)}'`)), 'invalid_input');
  assert.equal(code(() => S.prepareReadOnly('select 1\u0000; drop table x')), 'invalid_input');
});

// ── Validation ──────────────────────────────────────────────────────────────────────────────────────
test('validation : identifiants, pid, nombres, expurgation du SQL', () => {
  for (const bad of ['', 'a"b', 'a\nb', ' pad', 'a'.repeat(64), 'a\\b', 12, null]) assert.equal(code(() => V.checkDbName(bad)), 'invalid_input', JSON.stringify(bad));
  for (const ok of ['postgres', 'app-prod', 'Écoles 2024', 'a.b', "o'brien"]) assert.equal(code(() => V.checkDbName(ok)), 'no-error', ok);
  assert.equal(V.quoteIdent('a"b'), '"a""b"'); assert.equal(V.quoteIdent('ix'), '"ix"');
  assert.equal(code(() => V.checkPid(0)), 'invalid_input'); assert.equal(code(() => V.checkPid(-3)), 'invalid_input'); assert.equal(code(() => V.checkPid('5; DROP')), 'invalid_input');
  assert.equal(code(() => V.checkPid(1.5)), 'invalid_input'); assert.equal(code(() => V.checkPid(2 ** 40)), 'invalid_input');
  assert.equal(V.checkPid(4242), 4242); assert.equal(V.checkPid('120'), 120);
  assert.equal(V.clampInt(undefined, 1, 10, 5), 5); assert.equal(V.clampInt(99, 1, 10, 5), 10); assert.equal(code(() => V.clampInt('x', 1, 10, 5)), 'invalid_input');
  assert.equal(V.canReadDb('template0'), false); assert.equal(V.canReadDb('template1'), false); assert.equal(V.canReadDb('postgres'), true);
  assert.equal(V.redactSql("SELECT * FROM u WHERE email = 'a@b.c' AND id = 1234567 AND t = $$secret$$ AND n = E'x''y'"), "SELECT * FROM u WHERE email = '?' AND id = ? AND t = '?' AND n = '?'");
});

test('cible : TLS et base par défaut, codes d\'erreur sans texte brut', () => {
  const a = targetOf(CFG, { database: 'app' });
  assert.deepEqual({ h: a.host, p: a.port, d: a.database, s: a.sslMode }, { h: 'pg1.lab', p: 5432, d: 'app', s: 'prefer' });
  assert.equal(targetOf(CFG).database, 'postgres');
  assert.equal(targetOf({ ...CFG, defaultDatabase: 'infra', sslMode: 'bogus' }).sslMode, 'prefer');
  assert.equal(targetOf({ ...CFG, defaultDatabase: 'infra' }).database, 'infra');
  assert.equal(codeOf(Object.assign(new Error('password authentication failed for user x'), { code: 'AUTH' })), 'AUTH');
  assert.equal(codeOf(Object.assign(new Error('boom'), { code: 'PG_ERROR' })), 'error');
  assert.equal(codeOf(new Error('boom')), 'error');
  assert.equal(isReadOnly({ config: {} }), true); assert.equal(isReadOnly({ config: { allowWriteQueries: false } }), true); assert.equal(isReadOnly({ config: { allowWriteQueries: 'true' } }), true);
  assert.equal(isReadOnly({ config: { allowWriteQueries: true } }), false);
});

test('requêtes de catalogue : paramétrées, aucune valeur concaténée, colonnes absentes de PG 13 évitées', () => {
  const all = Object.values(Q).join('\n');
  for (const absent of ['pg_stat_io', 'pg_stat_checkpointer', 'query_id', 'session_time', 'pg_stat_statements']) assert.ok(!all.includes(absent), absent);
  assert.match(Q.RELATIONS, /nspname = \$1/); assert.match(Q.COLUMNS, /quote_ident\(\$1\)/); assert.match(Q.SESSION_TARGET, /pid = \$1/);
  assert.match(Q.BLOCKING, /pg_blocking_pids/); assert.match(Q.DATABASES, /pg_stat_database/); assert.match(Q.CONNECTIONS, /pg_stat_activity/);
  assert.match(Q.REPLICAS, /pg_stat_replication/); assert.match(Q.STANDBY, /pg_last_wal_replay_lsn/); assert.match(Q.UNUSED_INDEXES, /idx_scan = 0/); assert.match(Q.TABLES_BY_DEAD, /n_dead_tup/);
});

// ── Blocages ────────────────────────────────────────────────────────────────────────────────────────
test('blocages : chaîne, plusieurs têtes, cycle (deadlock), bloqueurs multiples', () => {
  const row = (pid, blockedBy = [], waitMs = 0) => ({ pid, blockedBy, waitMs, user: `u${pid}` });
  const t = buildBlockingTree([row(60), row(61, [60], 12_000), row(62, [61], 8000), row(70), row(71, [70], 500)]);
  assert.equal(t.count, 3); assert.equal(t.heads[0].pid, 60); assert.equal(t.heads[0].blockedCount, 2); assert.equal(t.heads[0].maxWaitMs, 12_000);
  assert.equal(t.heads[0].children[0].children[0].pid, 62); assert.equal(t.heads.length, 2); assert.equal(t.maxWaitMs, 12_000);
  const cyc = buildBlockingTree([row(80, [81], 1000), row(81, [80], 1000), row(82, [80], 100)]);
  assert.equal(cyc.heads.length, 1); assert.equal(cyc.heads[0].cycle, true);
  const walk = (n) => 1 + n.children.reduce((a, c) => a + walk(c), 0);
  assert.equal(cyc.heads.reduce((a, h) => a + walk(h), 0), 3, 'tous les nœuds sont rattachés, pas de boucle infinie');
  const multi = buildBlockingTree([row(1), row(2), row(3, [1, 2], 700)]);
  assert.equal(multi.count, 1); assert.equal(multi.heads.length, 1);
  assert.equal(buildBlockingTree([]).count, 0);
});

// ── Snapshot ────────────────────────────────────────────────────────────────────────────────────────
const NOW = Date.parse('2026-03-01T12:00:00Z');
const okv = (v) => ({ ok: true, v });
function rawOf(over = {}) {
  return {
    server: okv([{ version: 'PostgreSQL 16.3 (Debian 16.3-1.pgdg120+1) on x86_64-pc-linux-gnu, compiled by gcc', versionNum: 160003, database: 'postgres', uptimeSec: '86400', inRecovery: false, maxConnections: 100, reserved: 3 }]),
    connections: okv([{ total: 40, active: 5, idle: 30, idleInTx: 3, waiting: 1, longRunning: 2, idleInTxLong: 1 }]),
    blocking: okv([]),
    databases: okv([
      { name: 'app', sizeBytes: '5000000', connections: 20, commits: '1000', rollbacks: '10', blksRead: '100', blksHit: '9900', deadlocks: '1', tempFiles: '2', tempBytes: '2048' },
      { name: 'postgres', sizeBytes: '8000000', connections: 1, commits: '50', rollbacks: '0', blksRead: '5', blksHit: '95', deadlocks: '0', tempFiles: '0', tempBytes: '0' },
    ]),
    replicas: okv([]), standby: okv([{ receiverStatus: null, lagBytes: null, replayDelayMs: null }]),
    ...over,
  };
}

test('snapshot : version, rôle, connexions, cache hit, taille, tx/s, extensions', () => {
  const slow = { perDb: { at: NOW, data: { app: { extensions: okv([{ name: 'pgvector', version: '0.7' }, { name: 'postgis', version: '3.4' }]), byDead: okv([]), bySize: okv([]), unused: okv([]) } } } };
  const first = buildSnapshot(rawOf(), { now: NOW, cfg: CFG, slow });
  const s = first.snapshot;
  assert.equal(s.version, 'PostgreSQL 16.3'); assert.equal(s.major, 16); assert.equal(s.role, 'primary'); assert.equal(s.uptimeSec, 86400);
  assert.equal(s.connections.total, 40); assert.equal(s.connections.max, 100); assert.equal(s.connections.usedPct, 40); assert.equal(s.connections.idleInTx, 3);
  assert.equal(s.databases[0].cacheHitPct, 99); assert.equal(s.totals.sizeBytes, 13_000_000); assert.equal(s.totals.cacheHitPct, 99);
  assert.deepEqual(s.databases[0].extensions.map((e) => e.name), ['pgvector', 'postgis']); assert.equal(s.databases[1].extensions, null);
  assert.equal(s.totals.txPerSec, null, 'pas de tx/s sans échantillon précédent'); assert.equal(s.status, 'ok'); assert.deepEqual(s.alerts, []);
  const raw2 = rawOf({ databases: okv([{ ...rawOf().databases.v[0], commits: '1100', rollbacks: '10' }, rawOf().databases.v[1]]) });
  const second = buildSnapshot(raw2, { prev: first.next, now: NOW + 10_000, cfg: CFG });
  assert.equal(second.snapshot.totals.txPerSec, 10);
});

test('snapshot : alerte connexions > 80 %, sévérité critique ≥ 95 %', () => {
  const hi = buildSnapshot(rawOf({ connections: okv([{ total: 85, active: 80, idle: 5, idleInTx: 0, waiting: 0, longRunning: 0, idleInTxLong: 0 }]) }), { now: NOW, cfg: CFG }).snapshot;
  const a = hi.alerts.find((x) => x.kind === 'connections-high');
  assert.equal(a.severity, 'warning'); assert.equal(a.usedPct, 85); assert.equal(hi.status, 'degraded');
  const crit = buildSnapshot(rawOf({ connections: okv([{ total: 97, active: 1, idle: 1, idleInTx: 0, waiting: 0, longRunning: 0, idleInTxLong: 0 }]) }), { now: NOW, cfg: CFG }).snapshot;
  assert.equal(crit.alerts[0].severity, 'critical');
  const exactly = buildSnapshot(rawOf({ connections: okv([{ total: 80, active: 1, idle: 1, idleInTx: 0, waiting: 0, longRunning: 0, idleInTxLong: 0 }]) }), { now: NOW, cfg: CFG }).snapshot;
  assert.equal(exactly.alerts.length, 0, '80 % exactement n\'alerte pas (strictement au-dessus)');
  const custom = buildSnapshot(rawOf({ connections: okv([{ total: 60, active: 1, idle: 1, idleInTx: 0, waiting: 0, longRunning: 0, idleInTxLong: 0 }]) }), { now: NOW, cfg: { ...CFG, connectionsWarnPct: 50 } }).snapshot;
  assert.equal(custom.alerts[0].kind, 'connections-high');
});

test('snapshot : cache bas → alerte seulement sur une base ACTIVE (delta de blocs suffisant)', () => {
  const base = buildSnapshot(rawOf(), { now: NOW, cfg: CFG });
  const busyLow = rawOf({ databases: okv([{ ...rawOf().databases.v[0], blksRead: String(100 + 500), blksHit: String(9900 + 1500) }, rawOf().databases.v[1]]) }); // Δ 2000 blocs, 25 % de hit
  const a = buildSnapshot(busyLow, { prev: base.next, now: NOW + 30_000, cfg: CFG }).snapshot;
  const al = a.alerts.find((x) => x.kind === 'cache-low-hit-ratio');
  assert.equal(al.id, 'app'); assert.equal(al.hitPct, 75); assert.equal(a.databases[0].cacheHitRecentPct, 75);
  const idleLow = rawOf({ databases: okv([{ ...rawOf().databases.v[0], blksRead: '150', blksHit: '9950' }, rawOf().databases.v[1]]) }); // Δ 100 blocs seulement
  assert.equal(buildSnapshot(idleLow, { prev: base.next, now: NOW + 30_000, cfg: CFG }).snapshot.alerts.length, 0);
  const reset = rawOf({ databases: okv([{ ...rawOf().databases.v[0], blksRead: '1', blksHit: '1' }, rawOf().databases.v[1]]) }); // pg_stat_reset : compteurs en recul
  assert.equal(buildSnapshot(reset, { prev: base.next, now: NOW + 30_000, cfg: CFG }).snapshot.alerts.length, 0);
});

test('snapshot : verrou bloquant > 10 s → alerte, SQL expurgé ; < 10 s → aucune alerte', () => {
  const rows = (wait) => okv([
    { pid: 100, user: 'app', db: 'app', state: 'idle in transaction', blockedBy: [], waitMs: null, sqlText: "UPDATE accounts SET pwd='hunter2secret' WHERE id = 1234567" },
    { pid: 101, user: 'app', db: 'app', state: 'active', blockedBy: [100], waitMs: wait, lockWanted: 'transactionid:ShareLock', sqlText: 'UPDATE accounts SET a = 1' },
  ]);
  const s = buildSnapshot(rawOf({ blocking: rows(12_000) }), { now: NOW, cfg: CFG }).snapshot;
  const a = s.alerts.find((x) => x.kind === 'locks-blocking');
  assert.equal(a.blockingPid, 100); assert.equal(a.blocked, 1); assert.equal(a.maxWaitMs, 12_000);
  assert.ok(!JSON.stringify(s).includes('hunter2secret'), 'littéraux masqués dans le snapshot');
  assert.equal(s.blocking.count, 1); assert.equal(s.blocking.heads[0].children[0].lockWanted, 'transactionid:ShareLock');
  assert.equal(buildSnapshot(rawOf({ blocking: rows(9000) }), { now: NOW, cfg: CFG }).snapshot.alerts.length, 0);
  assert.equal(buildSnapshot(rawOf({ blocking: rows(3000) }), { now: NOW, cfg: { ...CFG, blockWarnSec: 2 } }).snapshot.alerts.length, 1);
});

test('snapshot : réplication primaire (réplicas) et standby (décalage)', () => {
  const p = buildSnapshot(rawOf({ replicas: okv([{ name: 'walreceiver', addr: '10.0.0.2', state: 'streaming', syncState: 'async', lagBytes: '2048', replayLagMs: '35' }]) }), { now: NOW, cfg: CFG }).snapshot;
  assert.equal(p.replication.role, 'primary'); assert.deepEqual(p.replication.replicas[0], { name: 'walreceiver', addr: '10.0.0.2', state: 'streaming', syncState: 'async', lagBytes: 2048, replayLagMs: 35 });
  const sb = buildSnapshot(rawOf({ server: okv([{ ...rawOf().server.v[0], inRecovery: true }]), standby: okv([{ receiverStatus: 'streaming', lagBytes: '512', replayDelayMs: '1200' }]) }), { now: NOW, cfg: CFG }).snapshot;
  assert.equal(sb.role, 'standby'); assert.deepEqual(sb.replication, { role: 'standby', receiverStatus: 'streaming', lagBytes: 512, replayDelayMs: 1200, replicas: [] });
});

test('snapshot : maintenance agrégée (lignes mortes, taille, index inutilisés) ; section en échec signalée', () => {
  const t = (schema, table, live, dead, total) => ({ schema, table, live, dead, totalBytes: total, tableBytes: total / 2, lastVacuum: null, lastAutovacuum: new Date('2026-02-28T00:00:00Z'), lastAnalyze: null, lastAutoanalyze: null });
  const slow = { perDb: { at: NOW, data: {
    app: { extensions: okv([]), byDead: okv([t('public', 'events', '800', '200', 9000), t('public', 'users', '100', '0', 100)]), bySize: okv([t('public', 'events', '800', '200', 9000)]), unused: okv([{ schema: 'public', table: 'events', index: 'ix_old', bytes: '4096' }]) },
    broken: { error: 'PERMISSION' },
  } } };
  const s = buildSnapshot(rawOf(), { now: NOW, cfg: CFG, slow }).snapshot;
  assert.equal(s.maintenance.topDead.length, 1); assert.equal(s.maintenance.topDead[0].bloatPct, 20); assert.equal(s.maintenance.topDead[0].lastAutovacuum, '2026-02-28T00:00:00.000Z');
  assert.equal(s.maintenance.unusedIndexes[0].index, 'ix_old'); assert.deepEqual(s.maintenance.errors, [{ database: 'broken', code: 'PERMISSION' }]);
  const down = buildSnapshot(rawOf({ blocking: { ok: false, code: 'PERMISSION' } }), { now: NOW, cfg: CFG }).snapshot;
  assert.deepEqual(down.unavailable, [{ section: 'blocking', code: 'PERMISSION' }]); assert.equal(down.blocking, null);
});

// ── Faux connecteur pg ──────────────────────────────────────────────────────────────────────────────
const res = (rows = []) => ({ rows, columns: Object.keys(rows[0] ?? {}), truncated: false });
function fakeCtx(script, { failWith = null } = {}) {
  const events = []; const calls = [];
  events.emit = (type, payload, meta) => { events.push({ type, payload, meta }); };
  const pg = {
    async withPool(target, fn) {
      calls.push({ kind: 'pool', target });
      if (failWith) throw Object.assign(new Error(`raw error with ${PASSWORD}`), { code: failWith });
      return fn({
        query: async (text, values, opts) => { calls.push({ kind: 'query', text, values, opts }); return script(text, values, target); },
        readOnlyQuery: async (text, opts) => { calls.push({ kind: 'readOnly', text, opts }); return script(text, [], target, 'readOnly'); },
        utility: async (text, opts) => { calls.push({ kind: 'utility', text, opts }); return { ok: true }; },
      });
    },
  };
  return { connectors: { pg }, events, logger: { warn() {} }, calls, events };
}
const DATA = () => ({
  [Q.SERVER]: rawOf().server.v, [Q.CONNECTIONS]: rawOf().connections.v, [Q.BLOCKING]: [], [Q.DATABASES]: rawOf().databases.v, [Q.REPLICAS]: [], [Q.STANDBY]: [{}],
  [Q.EXTENSIONS]: [{ name: 'pg_stat_statements', version: '1.10' }], [Q.TABLES_BY_DEAD]: [], [Q.TABLES_BY_SIZE]: [], [Q.UNUSED_INDEXES]: [],
});
const scripted = (data, over = {}) => (text, values, target, mode) => {
  const d = { ...data, ...over };
  if (Object.hasOwn(d, text)) { const v = d[text]; if (v instanceof Error) throw v; return res(v); }
  if (mode === 'readOnly') return { rows: [{ x: 1 }], columns: ['x'], truncated: false };
  return res([]);
};
const inst = (id = 'i1', config = CFG) => ({ id, name: 'PG-Lab', enabled: true, config });

test('collecte : événements sur transitions seulement, secrets absents, échecs → degraded puis down puis recovered', async () => {
  forget('i1');
  let data = DATA();
  const ctx = fakeCtx((text, v, t, m) => scripted(data)(text, v, t, m));
  const i = inst();
  let r = await collect(i, ctx, { force: true });
  assert.equal(r.status, 'ok');
  assert.deepEqual(ctx.events.map((e) => e.type), ['postgres-manager.metrics']);
  // connexions élevées : l'alerte n'est émise qu'une fois
  data = { ...DATA(), [Q.CONNECTIONS]: [{ total: 90, active: 80, idle: 10, idleInTx: 0, waiting: 0, longRunning: 0, idleInTxLong: 0 }] };
  await collect(i, ctx, { force: true }); await collect(i, ctx, { force: true });
  assert.equal(ctx.events.filter((e) => e.type === 'postgres-manager.connections-high').length, 1);
  const ev = ctx.events.find((e) => e.type === 'postgres-manager.connections-high');
  assert.equal(ev.meta.severity, 'warning'); assert.equal(ev.meta.instanceId, 'i1'); assert.equal(ev.payload.usedPct, 90);
  // retour à la normale
  data = DATA();
  await collect(i, ctx, { force: true });
  assert.equal(ctx.events.filter((e) => e.type === 'postgres-manager.connections-recovered').length, 1);
  assert.ok(!JSON.stringify(ctx.events).includes(PASSWORD), 'aucun secret dans les événements');
  // panne : degraded, down (1 seule émission), recovered
  const bad = fakeCtx(() => res([]), { failWith: 'CONNECT' });
  bad.events = ctx.events; ctx.events.length = 0;
  assert.equal((await collect(i, bad, { force: true })).status, 'degraded');
  assert.equal((await collect(i, bad, { force: true })).status, 'down');
  assert.equal((await collect(i, bad, { force: true })).status, 'down');
  assert.equal(ctx.events.filter((e) => e.type === 'postgres-manager.down').length, 1);
  assert.equal(ctx.events.find((e) => e.type === 'postgres-manager.down').payload.error, 'CONNECT');
  assert.ok(!JSON.stringify(ctx.events).includes(PASSWORD), 'aucun secret dans les événements d\'erreur');
  await collect(i, ctx, { force: true });
  assert.equal(ctx.events.filter((e) => e.type === 'postgres-manager.recovered').length, 1);
  forget('i1');
});

test('collecte : verrou bloquant et cache bas émettent leurs événements puis leur levée', async () => {
  forget('i2');
  const blocked = [
    { pid: 10, user: 'a', db: 'app', state: 'idle in transaction', blockedBy: [], waitMs: null, sqlText: 'UPDATE t SET a=1' },
    { pid: 11, user: 'b', db: 'app', state: 'active', blockedBy: [10], waitMs: 15_000, lockWanted: 'tuple:ExclusiveLock', sqlText: 'UPDATE t SET a=2' },
  ];
  let data = { ...DATA(), [Q.BLOCKING]: blocked };
  const ctx = fakeCtx((text, v, t, m) => scripted(data)(text, v, t, m));
  const i = inst('i2');
  await collect(i, ctx, { force: true });
  assert.equal(ctx.events.filter((e) => e.type === 'postgres-manager.locks-blocking').length, 1);
  assert.equal(ctx.events.find((e) => e.type === 'postgres-manager.locks-blocking').payload.blockingPid, 10);
  data = DATA();
  await collect(i, ctx, { force: true });
  assert.equal(ctx.events.filter((e) => e.type === 'postgres-manager.locks-cleared').length, 1);
  // cache : 2e collecte avec forte activité et mauvais ratio
  data = { ...DATA(), [Q.DATABASES]: [{ ...rawOf().databases.v[0], blksRead: '2100', blksHit: '10900' }, rawOf().databases.v[1]] };
  await collect(i, ctx, { force: true });
  assert.equal(ctx.events.filter((e) => e.type === 'postgres-manager.cache-low-hit-ratio').length, 1);
  data = DATA();
  forget('i2');
});

test('collecte : espacement par pollingIntervalSec (tick sauté), un pool par base pour le jeu lent, bornes', async () => {
  forget('i3');
  const ctx = fakeCtx(scripted(DATA()));
  const i = inst('i3', { ...CFG, pollingIntervalSec: 600 });
  await collect(i, ctx);
  const before = ctx.calls.length;
  const again = await collect(i, ctx);
  assert.equal(again.skipped, true); assert.equal(ctx.calls.length, before, 'aucun appel PostgreSQL sur un tick sauté');
  const dbs = ctx.calls.filter((c) => c.kind === 'pool').map((c) => c.target.database);
  assert.ok(dbs.includes('app') && dbs.includes('postgres'));
  assert.ok(ctx.calls.filter((c) => c.kind === 'pool').every((c) => c.target.host === 'pg1.lab' && c.target.username === 'ologicos_monitor'));
  assert.ok(ctx.calls.every((c) => c.kind !== 'query' || !/\bINSERT\b|\bUPDATE\b|\bDELETE\b|\bDROP\b/i.test(c.text)), 'la collecte ne fait que lire');
  // 15 bases : le jeu lent est borné
  forget('i4');
  const many = Array.from({ length: 15 }, (_, k) => ({ ...rawOf().databases.v[0], name: `db${k}`, sizeBytes: String(1000 - k) }));
  const c2 = fakeCtx(scripted({ ...DATA(), [Q.DATABASES]: many }));
  await collect(inst('i4'), c2, { force: true });
  const slowPools = new Set(c2.calls.filter((c) => c.kind === 'pool').map((c) => c.target.database).filter((d) => d.startsWith('db')));
  assert.equal(slowPools.size, 10);
  forget('i3'); forget('i4');
});

// ── Maintenance & actions ───────────────────────────────────────────────────────────────────────────
test('sessions : annuler / terminer exigent confirmation, refusent processus système, sa propre session et les inconnus', async () => {
  const target = (over) => ({ [Q.SESSION_TARGET]: [{ pid: 4242, backendType: 'client backend', app: 'psql', user: 'app', self: false, ...over }], [Q.TERMINATE]: [{ ok: true }], [Q.CANCEL]: [{ ok: true }] });
  const ctx = fakeCtx(scripted(target({})));
  assert.deepEqual(await M.terminateSession(ctx, CFG, 4242, 4242), { pid: 4242, ok: true });
  assert.deepEqual(await M.cancelSession(ctx, CFG, '4242', '4242'), { pid: 4242, ok: true });
  assert.ok(ctx.calls.some((c) => c.text === Q.TERMINATE && c.values[0] === 4242));
  const before = ctx.calls.filter((c) => c.text === Q.TERMINATE).length;
  assert.equal(await acode(M.terminateSession(ctx, CFG, 4242, 4243)), 'invalid_input', 'confirmation différente');
  assert.equal(await acode(M.terminateSession(ctx, CFG, 4242, undefined)), 'invalid_input');
  assert.equal(ctx.calls.filter((c) => c.text === Q.TERMINATE).length, before, 'aucune terminaison sans confirmation');
  for (const bt of ['autovacuum worker', 'walsender', 'checkpointer', 'background writer', 'logical replication launcher']) {
    const c = fakeCtx(scripted(target({ backendType: bt })));
    assert.equal(await acode(M.terminateSession(c, CFG, 4242, 4242)), 'FORBIDDEN', bt);
    assert.equal(c.calls.filter((x) => x.text === Q.TERMINATE).length, 0);
  }
  assert.equal(await acode(M.terminateSession(fakeCtx(scripted(target({ self: true }))), CFG, 4242, 4242)), 'FORBIDDEN');
  assert.equal(await acode(M.terminateSession(fakeCtx(scripted(target({ app: 'ologicos' }))), CFG, 4242, 4242)), 'FORBIDDEN');
  assert.equal(await acode(M.terminateSession(fakeCtx(scripted({ [Q.SESSION_TARGET]: [] })), CFG, 4242, 4242)), 'NOT_FOUND');
  for (const bad of [0, -1, '1; DROP', 1.5, null]) assert.equal(await acode(M.terminateSession(ctx, CFG, bad, bad)), 'invalid_input', String(bad));
});

test('VACUUM / REINDEX : relation résolue par catalogue, identifiants quotés, injection impossible', async () => {
  const resolve = (rows) => ({ [Q.RESOLVE_RELATION]: rows });
  const ctx = fakeCtx(scripted(resolve([{ schema: 'pub"lic', name: 'ev"ents; DROP TABLE x', kind: 'r' }])));
  await M.vacuumAnalyze(ctx, CFG, { database: 'app', schema: 'x', table: 'y' });
  const u = ctx.calls.find((c) => c.kind === 'utility');
  assert.equal(u.text, 'VACUUM (ANALYZE) "pub""lic"."ev""ents; DROP TABLE x"');
  assert.equal(ctx.calls.find((c) => c.kind === 'pool').target.database, 'app');
  assert.deepEqual(ctx.calls.find((c) => c.text === Q.RESOLVE_RELATION).values, ['x', 'y'], 'noms demandés passés en paramètres');
  await M.reindexTable(ctx, CFG, { database: 'app', schema: 'x', table: 'y' });
  assert.match(ctx.calls.filter((c) => c.kind === 'utility')[1].text, /^REINDEX TABLE "/);
  assert.equal(await acode(M.vacuumAnalyze(fakeCtx(scripted(resolve([]))), CFG, { database: 'app', schema: 'x', table: 'nope' })), 'NOT_FOUND');
  assert.equal(await acode(M.vacuumAnalyze(fakeCtx(scripted(resolve([{ schema: 'public', name: 'v', kind: 'v' }]))), CFG, { database: 'app', schema: 'public', table: 'v' })), 'invalid_input', 'une vue ne se vacuum pas');
  assert.equal(await acode(M.vacuumAnalyze(ctx, CFG, { database: 'a"b', schema: 'x', table: 'y' })), 'invalid_input');
});

test('explorateur : aperçu paginé (100 lignes) en lecture seule, identifiants quotés après résolution', async () => {
  const ctx = fakeCtx(scripted({ [Q.RESOLVE_RELATION]: [{ schema: 'public', name: 'Users', kind: 'r' }] }));
  const r = await M.previewTable(ctx, CFG, 'app', 'public', 'Users', 3);
  const ro = ctx.calls.find((c) => c.kind === 'readOnly');
  assert.equal(ro.text, 'SELECT * FROM "public"."Users" LIMIT 100 OFFSET 300'); assert.equal(ro.opts.maxRows, 100); assert.equal(r.page, 3); assert.equal(r.pageSize, 100);
  await M.previewTable(ctx, CFG, 'app', 'public', 'Users', '9; DROP');
  assert.match(ctx.calls.filter((c) => c.kind === 'readOnly')[1].text, /OFFSET 0$/, 'page non numérique ramenée à 0');
  assert.equal(await acode(M.previewTable(fakeCtx(scripted({})), CFG, 'app', 'public', 'x')), 'NOT_FOUND');
  const d = fakeCtx(scripted({
    [Q.RESOLVE_RELATION]: [{ schema: 'public', name: 'orders', kind: 'r' }],
    [Q.COLUMNS]: [{ pos: 1, name: 'id', type: 'integer', nullable: false, default: "nextval('s')" }, { pos: 2, name: 'user_id', type: 'integer', nullable: true, default: null }],
    [Q.CONSTRAINTS]: [{ name: 'orders_pkey', type: 'p', def: 'PRIMARY KEY (id)' }, { name: 'fk_u', type: 'f', def: 'FOREIGN KEY (user_id) REFERENCES users(id)' }],
    [Q.TABLE_INDEXES]: [{ name: 'orders_pkey', def: 'CREATE UNIQUE INDEX …', bytes: '8192', unique: true, primary: true }],
    [Q.TABLE_SIZES]: [{ totalBytes: '32768', tableBytes: '16384', indexBytes: '16384', estRows: '1200' }],
  }));
  const t = await M.describeTable(d, CFG, 'app', 'public', 'orders');
  assert.equal(t.columns[0].primary, true); assert.equal(t.columns[1].primary, false); assert.deepEqual(t.constraints.map((c) => c.type), ['primary', 'foreign']);
  assert.equal(t.totalBytes, 32768); assert.equal(t.estRows, 1200); assert.equal(t.indexes[0].unique, true);
});

test('console : lecture seule → analyse + readOnlyQuery ; écriture → query direct, session remise à zéro', async () => {
  const ctx = fakeCtx(scripted({}));
  const r = await M.runQuery(ctx, CFG, { database: 'app', sql: '/* c */ SELECT 1 ;', readOnly: true, maxRows: 500 });
  const ro = ctx.calls.find((c) => c.kind === 'readOnly');
  assert.equal(ro.text, 'SELECT 1'); assert.equal(ro.opts.maxRows, 500); assert.equal(ro.opts.timeoutMs, 15_000);
  assert.equal(ctx.calls.find((c) => c.kind === 'pool').target.database, 'app'); assert.equal(r.hash.length, 12);
  const n = ctx.calls.length;
  for (const evil of ['COMMIT; DROP TABLE x', 'SELECT 1; DELETE FROM t', 'SELECT pg_terminate_backend(1)', 'set transaction_read_only=off', 'DROP TABLE t']) {
    assert.equal(await acode(M.runQuery(ctx, CFG, { database: 'app', sql: evil, readOnly: true, maxRows: 10 })), 'invalid_input', evil);
  }
  assert.equal(ctx.calls.length, n, 'aucune requête hostile n\'atteint le connecteur');
  const w = fakeCtx(scripted({}));
  await M.runQuery(w, CFG, { database: 'app', sql: 'UPDATE t SET a = 1;', readOnly: false, maxRows: 500 });
  const q = w.calls.find((c) => c.kind === 'query');
  assert.equal(q.text, 'UPDATE t SET a = 1'); assert.equal(q.opts.reset, true);
  assert.equal(await acode(M.runQuery(w, CFG, { database: 'a"b', sql: 'select 1', readOnly: true, maxRows: 5 })), 'invalid_input');
});

// ── MCP ─────────────────────────────────────────────────────────────────────────────────────────────
test('MCP : lecture seule forcée, plafond 100 lignes, bases templates refusées, erreurs sans secret', async () => {
  const mk = (script, config = CFG, failWith) => { const c = fakeCtx(script, { failWith }); c.instance = { id: 'm1', name: 'PG-Lab', config }; return c; };
  // même si l'instance autorise l'écriture, l'outil reste en lecture seule
  const w = mk(scripted({}), { ...CFG, allowWriteQueries: true });
  const out = await mcp.runReadonlyQuery({ database: 'app', sql: 'SELECT 1' }, w);
  assert.equal(w.calls.find((c) => c.kind === 'readOnly').opts.maxRows, 100); assert.equal(out.rowCount, 1);
  assert.equal(w.calls.filter((c) => c.kind === 'query').length, 0);
  assert.equal(await mcp.runReadonlyQuery({ database: 'app', sql: 'DROP TABLE t' }, w).catch((e) => e.message), 'invalid_input');
  assert.equal(await mcp.runReadonlyQuery({ database: 'template1', sql: 'SELECT 1' }, w).catch((e) => e.message), 'FORBIDDEN');
  assert.equal(await mcp.inspectSchema({ database: 'template0' }, w).catch((e) => e.message), 'FORBIDDEN');
  const down = mk(scripted({}), CFG, 'AUTH');
  const err = await mcp.runReadonlyQuery({ database: 'app', sql: 'SELECT 1' }, down).catch((e) => e);
  assert.equal(err.message, 'AUTH'); assert.ok(!String(err.stack).includes(PASSWORD));
  // activité : SQL masqué, requêtes lentes triées, blocages aplatis
  const act = mk(scripted({
    [Q.SESSIONS]: [
      { pid: 1, user: 'a', db: 'app', app: 'x', state: 'active', queryMs: 9000, stateMs: 9000, xactMs: 9000, blockedBy: [], sqlText: "SELECT * FROM u WHERE tok = 'abc-secret'" },
      { pid: 2, user: 'a', db: 'app', app: 'x', state: 'active', queryMs: 100, stateMs: 100, xactMs: 100, blockedBy: [], sqlText: 'SELECT 1' },
      { pid: 3, user: 'a', db: 'app', app: 'x', state: 'idle in transaction', queryMs: 90_000, stateMs: 90_000, xactMs: 90_000, blockedBy: [], sqlText: 'UPDATE t SET a=1' },
    ],
    [Q.BLOCKING]: [{ pid: 3, user: 'a', db: 'app', state: 'idle in transaction', blockedBy: [], sqlText: 'UPDATE t SET a=1' }, { pid: 4, user: 'b', db: 'app', state: 'active', blockedBy: [3], waitMs: 20_000, lockWanted: 'transactionid:ShareLock', sqlText: 'UPDATE t SET a=2' }],
  }));
  const a = await mcp.getActiveQueriesAndLocks({}, act);
  assert.deepEqual(a.slowQueries.map((s) => s.pid), [1]); assert.equal(a.idleInTransaction[0].pid, 3); assert.equal(a.activeQueries.length, 2);
  assert.ok(!JSON.stringify(a).includes('abc-secret'));
  assert.deepEqual({ b: a.blocking[0].blockingPid, d: a.blocking[0].blockedPid, w: a.blocking[0].waitMs }, { b: 3, d: 4, w: 20_000 });
  // terminaison : validations + audit sans fuite
  const t = mk(scripted({ [Q.SESSION_TARGET]: [{ pid: 4242, backendType: 'client backend', app: 'psql', self: false }], [Q.TERMINATE]: [{ ok: true }] }));
  assert.deepEqual(await mcp.terminateSession({ pid: 4242 }, t), { instanceId: 'm1', pid: 4242, terminated: true });
  assert.equal(t.events.at(-1).type, 'postgres-manager.action'); assert.equal(t.events.at(-1).payload.action, 'session.terminate');
  assert.equal(await mcp.terminateSession({ pid: 'x' }, t).catch((e) => e.message), 'invalid_input');
  const sys = mk(scripted({ [Q.SESSION_TARGET]: [{ pid: 7, backendType: 'walwriter', app: '', self: false }] }));
  assert.equal(await mcp.terminateSession({ pid: 7 }, sys).catch((e) => e.message), 'FORBIDDEN');
  forget('m1');
});

// ── pg_dump ─────────────────────────────────────────────────────────────────────────────────────────
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import { startDump, resetProbe } from './dump.js';

function fakeSpawn({ exit = 0, data = 'CREATE TABLE t();\n', error = false } = {}) {
  const calls = [];
  const fn = (cmd, args, opts) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = () => { child.killed = true; };
    calls.push({ cmd, args, opts });
    setImmediate(() => { if (error) { child.emit('error', new Error('ENOENT')); return; } child.stdout.end(data); setImmediate(() => child.emit('close', exit)); });
    return child;
  };
  fn.calls = calls;
  return fn;
}
const drain = async (s) => { const b = []; for await (const c of s) b.push(c); return Buffer.concat(b); };

test('pg_dump : arguments sans shell, mot de passe par l\'environnement seulement, sortie compressée', async () => {
  resetProbe();
  const spawn = fakeSpawn();
  const d = await startDump({ ...CFG }, { database: 'app', format: 'plain' }, { spawn, probe: async () => true });
  assert.equal(gunzipSync(await drain(d.stream)).toString(), 'CREATE TABLE t();\n');
  await d.done;
  const c = spawn.calls[0];
  assert.equal(c.cmd, 'pg_dump'); assert.equal(c.opts.shell, false);
  assert.deepEqual(c.args.slice(0, 8), ['--host', 'pg1.lab', '--port', '5432', '--username', 'ologicos_monitor', '--dbname', 'app']);
  assert.ok(!c.args.join(' ').includes(PASSWORD), 'jamais en argv'); assert.equal(c.opts.env.PGPASSWORD, PASSWORD);
  assert.match(d.filename, /^app-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.sql\.gz$/);
  const custom = await startDump(CFG, { database: 'app', format: 'custom' }, { spawn: fakeSpawn(), probe: async () => true });
  assert.equal((await drain(custom.stream)).toString(), 'CREATE TABLE t();\n'); assert.match(custom.filename, /\.dump$/);
});

test('pg_dump : base/format invalides, templates, binaire absent, échec du processus', async () => {
  resetProbe();
  const ok = { spawn: fakeSpawn(), probe: async () => true };
  assert.equal(await acode(startDump(CFG, { database: 'a"; rm -rf /' }, ok)), 'invalid_input');
  assert.equal(await acode(startDump(CFG, { database: 'template0' }, ok)), 'FORBIDDEN');
  assert.equal(await acode(startDump(CFG, { database: 'app', format: 'tar' }, ok)), 'invalid_input');
  assert.equal(ok.spawn.calls.length, 0, 'rien n\'est lancé pour une entrée invalide');
  assert.equal(await acode(startDump(CFG, { database: 'app' }, { spawn: fakeSpawn(), probe: async () => false })), 'UNAVAILABLE');
  resetProbe();
  const bad = await startDump(CFG, { database: 'app' }, { spawn: fakeSpawn({ exit: 1 }), probe: async () => true });
  await assert.rejects(drain(bad.stream)); assert.equal(await acode(bad.done), 'error');
  resetProbe();
  const huge = await startDump(CFG, { database: 'app', format: 'custom' }, { spawn: fakeSpawn({ data: 'x'.repeat(100) }), probe: async () => true, maxBytes: 10 });
  await assert.rejects(drain(huge.stream)); assert.equal(await acode(huge.done), 'TOO_LARGE');
  resetProbe();
});
