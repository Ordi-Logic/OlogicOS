// Tests du module (node --test) : aucun SQL Server requis, faux connecteur `mssql` scénarisé. Aucun import du cœur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as V from './validate.js';
import * as T from './tsql.js';
import * as Q from './queries.js';
import { targetOf, codeOf } from './client.js';
import { buildSnapshot, buildBlockingTree, collect } from './collect.js';
import { assertWritable, createRoutes } from './routes.js';
import * as mcp from './mcp.js';
import { stateOf, forget } from './state.js';

const code = (fn) => { try { fn(); return 'no-error'; } catch (e) { return e.code; } };
const acode = (p) => p.then(() => 'no-error', (e) => e.code ?? e.message);
const PASSWORD = 'SuperSecret!42';
const CFG = { host: 'sql1.lab', port: 1433, username: 'ologicos_monitor', password: PASSWORD, encrypt: true, trustServerCertificate: true, readOnlyMode: true, backupAlertThresholdHours: 24, pollingIntervalSec: 10 };

test('manifeste : connecteur mssql, mot de passe chiffré, readOnlyMode vrai par défaut, outils MCP destructifs (écriture + kill)', () => {
  const m = JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8'));
  const f = Object.fromEntries(m.instanceConfig.schema.map((x) => [x.key, x]));
  assert.deepEqual(m.connectors, ['mssql']);
  assert.equal(f.password.type, 'secret'); assert.equal(f.password.encrypted, true);
  assert.equal(f.port.default, 1433); assert.equal(f.encrypt.default, true); assert.equal(f.trustServerCertificate.default, true);
  assert.equal(f.readOnlyMode.default, true); assert.equal(f.backupAlertThresholdHours.default, 24);
  assert.equal(f.pollingIntervalSec.default, 30); assert.equal(f.pollingIntervalSec.min, 10); assert.equal(f.pollingIntervalSec.max, 3600);
  for (const k of ['instanceName', 'host', 'username', 'password']) assert.equal(f[k].required, true);
  assert.equal(m.mcp.tools.filter((t) => t.readOnly === true && !t.internal).length, 6);
  assert.deepEqual(m.mcp.tools.filter((t) => t.internal).map((t) => [t.name, t.readOnly]), [['sqlserver_manager_report_extract', true], ['sqlserver_manager_report_introspect', true]]);
  assert.deepEqual(m.mcp.tools.filter((t) => t.destructive === true).map((t) => t.name), ['sqlserver_manager_run_write_query', 'sqlserver_manager_kill_session']);
  for (const t of m.mcp.tools) { assert.match(t.name, /^sqlserver_manager_/); assert.ok(!('instanceId' in (t.inputSchema.properties ?? {}))); }
  for (const e of m.events) assert.match(e, /^sqlserver-manager\./);
});

test('T-SQL : tokenizer — commentaires (imbriqués) et littéraux reconnus comme SQL Server', () => {
  assert.equal(T.checkReadOnly('  /* x */ -- y\n select * from t;').text, 'select * from t');
  assert.equal(T.checkReadOnly("SELECT 'DELETE FROM t' AS a, [update] AS [drop] FROM t").text, "SELECT 'DELETE FROM t' AS a, [update] AS [drop] FROM t");
  assert.equal(T.checkReadOnly("SELECT 'it''s; DROP' AS x").text.includes('DROP'), true, 'littéral avec quote doublée');
  assert.equal(T.checkReadOnly('/* a /* b */ DELETE t */ SELECT 1').text, 'SELECT 1', 'commentaire imbriqué');
  assert.equal(code(() => T.checkReadOnly('SELECT 1 /* DELETE t')), 'invalid_input');
  assert.equal(code(() => T.checkReadOnly("SELECT 'abc")), 'invalid_input');
  assert.equal(code(() => T.checkReadOnly('SELECT [abc')), 'invalid_input');
});

test('T-SQL : lecture seule — un seul SELECT/WITH, aucune modification même sans point-virgule', () => {
  for (const bad of [
    'DELETE FROM t', 'UPDATE t SET a=1', 'EXEC sp_who', 'exec xp_cmdshell \'dir\'', 'SELECT 1; SELECT 2', 'SELECT 1 DELETE t', 'SELECT 1 /* c */ INSERT t VALUES (1)',
    'WITH a AS (SELECT 1 x) DELETE FROM a', 'SELECT * INTO nouvelle FROM t', 'SELECT 1 WAITFOR DELAY \'00:00:10\'', 'SELECT * FROM OPENROWSET(\'x\',\'y\',\'z\')',
    'SELECT * FROM OPENQUERY(srv, \'select 1\')', 'SELECT 1 -- ok\n; DROP TABLE t', 'BEGIN TRAN SELECT 1', 'SELECT 1 COMMIT', 'USE master SELECT 1', 'DECLARE @a int SELECT @a',
    'SELECT NEXT VALUE FOR s', 'KILL 55', 'SHUTDOWN', 'SELECT sp_who()', 'DBCC FREEPROCCACHE', '', '   ', '-- seulement un commentaire',
  ]) assert.notEqual(code(() => T.checkReadOnly(bad)), 'no-error', bad);
  for (const ok of ['SELECT 1', 'select top 5 * from sys.databases;', 'WITH c AS (SELECT 1 a) SELECT * FROM c', 'SELECT * FROM t ORDER BY a OFFSET 0 ROWS FETCH NEXT 5 ROWS ONLY', "SELECT CASE WHEN a = 1 THEN 'x' END FROM t"]) {
    assert.equal(code(() => T.checkReadOnly(ok)), 'no-error', ok);
  }
  assert.equal(code(() => T.checkReadOnly(`SELECT '${'x'.repeat(21_000)}'`)), 'invalid_input');
  assert.equal(code(() => T.checkReadOnly('DELETE t')), 'read_only');
  assert.equal(T.checkReadOnly('SELECT 1').hash.length, 12);
});

test('T-SQL : lecture-écriture — KILL, SHUTDOWN, xp_*, GO, serveurs liés restent refusés', () => {
  assert.equal(code(() => T.checkWrite('UPDATE t SET a = 1 WHERE id = 3')), 'no-error');
  for (const bad of ['KILL 55', 'SHUTDOWN WITH NOWAIT', 'EXEC xp_cmdshell \'x\'', 'GO', 'EXEC sp_configure \'x\', 1', 'RECONFIGURE', 'SELECT * FROM OPENROWSET(a,b,c)', 'EXEC sp_addlinkedserver x']) {
    assert.equal(code(() => T.checkWrite(bad)), 'invalid_input', bad);
  }
});

test('validation : identifiants, spid, job, nombres, expurgation du SQL', () => {
  for (const bad of ['x]; DROP TABLE t;--', "a'b", 'a;b', 'a\nb', '', ' pad', 'a'.repeat(129), 'a]b', 'a[b', 'a"b', 'a`b']) assert.equal(code(() => V.checkIdent(bad)), 'invalid_input', JSON.stringify(bad));
  for (const ok of ['dbo', 'Ventes 2024', 'ix_clients#1', 'Écoles', 'a.b-c', 'x$y']) assert.equal(code(() => V.checkIdent(ok)), 'no-error', ok);
  assert.equal(V.quoteIdent('a]b'), '[a]]b]'); assert.equal(V.quoteIdent('ix'), '[ix]');
  assert.equal(code(() => V.checkSpid(50)), 'invalid_input'); assert.equal(code(() => V.checkSpid('51; DROP')), 'invalid_input');
  assert.equal(code(() => V.checkSpid(1.5)), 'invalid_input'); assert.equal(code(() => V.checkSpid(99999)), 'invalid_input');
  assert.equal(V.checkSpid(51), 51); assert.equal(V.checkSpid('120'), 120);
  assert.equal(code(() => V.checkJobId('x')), 'invalid_input'); assert.equal(V.checkJobId('ABCDEF01-2345-6789-ABCD-EF0123456789'), 'abcdef01-2345-6789-abcd-ef0123456789');
  assert.equal(V.clampInt(undefined, 1, 10, 5), 5); assert.equal(V.clampInt(99, 1, 10, 5), 10); assert.equal(code(() => V.clampInt('x', 1, 10, 5)), 'invalid_input');
  assert.equal(V.canReadDb('master', 'operator'), false); assert.equal(V.canReadDb('master', 'admin'), true); assert.equal(V.canReadDb('app', 'operator'), true);
  assert.equal(V.redactSql("SELECT * FROM u WHERE email = 'a@b.c' AND id = 1234567 AND tok = 0xDEADBEEF"), "SELECT * FROM u WHERE email = '?' AND id = ? AND tok = 0x?");
  assert.equal(V.safeMessage('connexion password=Hunter2; échouée'), 'connexion password=***; échouée');
});

test('cible : instance nommée remplace le port, TLS et certificat par défaut, codes d\'erreur sans texte brut', () => {
  const a = targetOf(CFG, { database: 'app' });
  assert.deepEqual({ h: a.host, p: a.port, d: a.database, e: a.encrypt, t: a.trustServerCertificate }, { h: 'sql1.lab', p: 1433, d: 'app', e: true, t: true });
  const b = targetOf({ ...CFG, sqlInstance: 'SQLEXPRESS', port: 9999, encrypt: false, trustServerCertificate: false });
  assert.equal(b.instanceName, 'SQLEXPRESS'); assert.equal('port' in b, false); assert.equal(b.encrypt, false); assert.equal(b.trustServerCertificate, false);
  assert.equal(codeOf(Object.assign(new Error('Invalid object name \'x\' on srv'), { number: 208 })), 'INVALID_OBJECT');
  assert.equal(codeOf(Object.assign(new Error('x'), { number: 229 })), 'PERMISSION');
  assert.equal(codeOf(Object.assign(new Error('x'), { code: 'AUTH' })), 'AUTH');
  assert.equal(codeOf(Object.assign(new Error('boom'), { code: 'MSSQL_ERROR' })), 'error');
});

test('blocages : chaîne, plusieurs têtes, cycle (deadlock) et bloqueur spécial', () => {
  const row = (spid, blockedBy, waitMs = 0) => ({ spid, blockedBy, waitMs, login: `u${spid}` });
  const t = buildBlockingTree([row(60, 0), row(61, 60, 12_000), row(62, 61, 8000), row(70, 0), row(71, 70, 500)]);
  assert.equal(t.count, 3); assert.equal(t.heads[0].spid, 60); assert.equal(t.heads[0].blockedCount, 2); assert.equal(t.heads[0].maxWaitMs, 12_000);
  assert.equal(t.heads[0].children[0].children[0].spid, 62); assert.equal(t.heads.length, 2); assert.equal(t.maxWaitMs, 12_000);
  const cyc = buildBlockingTree([row(80, 81, 1000), row(81, 80, 1000), row(82, 80, 100)]);
  assert.equal(cyc.heads.length, 1); assert.equal(cyc.heads[0].cycle, true); assert.equal(cyc.heads[0].spid, 80, 'tous les nœuds sont rattachés, pas de boucle infinie');
  const walk = (n) => 1 + n.children.reduce((a, c) => a + walk(c), 0);
  assert.equal(cyc.heads.reduce((a, h) => a + walk(h), 0), 3);
  const orphan = buildBlockingTree([row(90, -2, 50)]);
  assert.equal(orphan.heads[0].spid, 90);
  assert.equal(buildBlockingTree([]).count, 0);
});

// ── Faux connecteur mssql ───────────────────────────────────────────────────────────────────────────
const ok = (rows) => ({ rows, columns: Object.keys(rows[0] ?? {}), truncated: false });
const NOW = Date.parse('2026-03-01T12:00:00Z');
function baseData(over = {}) {
  return {
    server: [{ edition: 'Developer Edition (64-bit)', productVersion: '15.0.4153.1', productLevel: 'RTM', engineEdition: 3, version: 'Microsoft SQL Server 2019 (RTM-CU18)\n\tJun 2022', uptimeSec: 86_400, targetMb: '8192', committedMb: '6144', cpuCount: 4 }],
    counters: [{ counter: 'Page life expectancy', value: '4200' }, { counter: 'Database pages', value: '262144' }, { counter: 'Batch Requests/sec', value: '1000' }, { counter: 'User Connections', value: '25' }],
    cpu: [{ sqlPct: 12, idlePct: 80 }],
    sessions: [{ total: 30, active: 4 }],
    blocking: [],
    databases: [
      { id: 1, name: 'master', state: 'ONLINE', recovery: 'SIMPLE', compat: 150, readOnly: false, ageHours: 9999 },
      { id: 5, name: 'app', state: 'ONLINE', recovery: 'FULL', compat: 150, readOnly: false, ageHours: 9999 },
      { id: 6, name: 'old', state: 'ONLINE', recovery: 'SIMPLE', compat: 140, readOnly: false, ageHours: 9999 },
    ],
    files: [
      { dbId: 1, fileId: 1, name: 'master', type: 'ROWS', sizeMb: '8' }, { dbId: 5, fileId: 1, name: 'app', type: 'ROWS', sizeMb: '1000' }, { dbId: 5, fileId: 2, name: 'app_log', type: 'LOG', sizeMb: '200' }, { dbId: 6, fileId: 1, name: 'old', type: 'ROWS', sizeMb: '50' },
    ],
    usage: { app: [{ fileId: 1, name: 'app', type: 'ROWS', sizeMb: '1000', usedMb: '800' }, { fileId: 2, name: 'app_log', type: 'LOG', sizeMb: '200', usedMb: '20' }], old: [{ fileId: 1, name: 'old', type: 'ROWS', sizeMb: '50', usedMb: '10' }], master: [] },
    backups: [{ db: 'app', type: 'D', finishedAt: new Date('2026-03-01T01:00:00Z'), ageMin: 60, sizeMb: '500.5' }, { db: 'app', type: 'L', finishedAt: new Date('2026-03-01T11:30:00Z'), ageMin: 30, sizeMb: '5.0' }],
    agentState: [{ state: 'Running' }],
    jobs: [
      { jobId: 'AAAAAAAA-0000-0000-0000-000000000001', name: 'Backup nightly', enabled: 1, lastStatus: 1, lastDuration: 13005, lastMessage: 'ok', lastRun: new Date('2026-03-01T02:00:00Z'), running: 0 },
      { jobId: 'AAAAAAAA-0000-0000-0000-000000000002', name: 'Index maint', enabled: 1, lastStatus: 0, lastDuration: 100, lastMessage: 'Échec password=Hunter2 sur la table', lastRun: new Date('2026-03-01T03:00:00Z'), running: 0 },
    ],
    killRow: [{ spid: 77, isUser: 1, isSelf: 0 }],
    ...over,
  };
}

function fakeCtx({ data = baseData(), fail = null, readOnly = true, edition = 3 } = {}) {
  const calls = []; const events = [];
  const exec = (text, params, target) => {
    if (fail) throw Object.assign(new Error(`${target.host} ${fail} password=${PASSWORD}`), { code: fail });
    calls.push({ text, params, database: target.database ?? null, host: target.host, opts: undefined });
    switch (text) {
      case Q.SERVER: return ok(data.server); case Q.COUNTERS: return ok(data.counters); case Q.CPU: return ok(data.cpu); case Q.SESSIONS: return ok(data.sessions);
      case Q.BLOCKING: return ok(data.blocking); case Q.DATABASES: return ok(data.databases); case Q.MASTER_FILES: return ok(data.files);
      case Q.FILE_USAGE: return ok(data.usage[target.database] ?? []); case Q.BACKUPS: return ok(data.backups); case Q.AGENT_STATE: return ok(data.agentState); case Q.JOBS: return ok(data.jobs);
      case Q.DB_LOOKUP: { const d = data.databases.find((x) => x.name === params.name); return ok(d ? [{ name: d.name, state: d.state === 'ONLINE' ? 0 : 6, readOnly: d.readOnly ? 1 : 0, id: d.id }] : []); }
      case Q.ENGINE_EDITION: return ok([{ engineEdition: edition }]);
      case Q.RESOLVE_INDEX: return params.schema === 'dbo' && params.table === 'Clients' && (params.index === null || params.index === 'IX a#1')
        ? ok([{ qSchema: '[dbo]', qTable: '[Clients]', qIndex: '[IX a#1]', indexType: 2 }]) : ok([]);
      case Q.KILL_PREFLIGHT: return ok(params.spid === 77 ? data.killRow : params.spid === 78 ? [{ spid: 78, isUser: 1, isSelf: 1 }] : []);
      case Q.JOB_BY_ID: return ok([{ name: 'Backup nightly' }]);
      case Q.FRAGMENTATION: return ok([{ schema: 'dbo', table: 'Clients', index: 'IX_a', type: 'NONCLUSTERED', fragPct: 45.123, pages: '900' }]);
      case Q.USER_SESSIONS: return ok([{ spid: 77, login: 'bob', host: 'h', app: 'a', db: 'app', status: 'running', cpuMs: 10, reads: 5, writes: 1, openTran: 0, blockedBy: 0, sqlText: 'select 1' }]);
      case Q.FAILED_JOBS: return ok([{ jobName: 'Index maint', stepId: 1, stepName: 'rebuild', runAt: new Date('2026-03-01T03:00:00Z'), duration: 5, message: 'Erreur pwd=Zzz fatale' }]);
      default: return ok([{ ok: 1, n: 1 }]);
    }
  };
  const ctx = {
    calls, _events: events, instance: { id: 'i1', name: 'SQL-Lab', enabled: true, config: { ...CFG, readOnlyMode: readOnly } },
    connectors: { mssql: { withPool: async (target, fn) => fn({ query: async (text, params = {}, opts = {}) => { const r = exec(text, params, target); calls[calls.length - 1].opts = opts; return r; } }) } },
    events: { emit: (type, payload, opts) => events.push({ type, payload, opts }) }, logger: { warn() {} }, db: null,
  };
  return ctx;
}

test('snapshot : PLE, CPU, mémoire, delta de batch requests/s, bases, sauvegardes en retard, jobs en échec', () => {
  const d = baseData();
  const raw = (x = d) => ({ server: { ok: true, v: x.server }, counters: { ok: true, v: x.counters }, cpu: { ok: true, v: x.cpu }, sessions: { ok: true, v: x.sessions }, blocking: { ok: true, v: x.blocking }, databases: { ok: true, v: x.databases }, files: { ok: true, v: x.files } });
  const slow = (x = d) => ({ backups: { ok: true, v: x.backups }, agent: { available: true, state: 'Running', jobs: x.jobs }, usage: { data: Object.fromEntries(Object.entries(x.usage).map(([k, v]) => [k, { ok: true, v }])) } });
  const a = buildSnapshot(raw(), { now: NOW, cfg: CFG, slow: slow() });
  const s = a.snapshot;
  assert.equal(s.version, 'Microsoft SQL Server 2019 (RTM-CU18)'); assert.equal(s.edition, 'Developer Edition (64-bit)'); assert.equal(s.uptimeSec, 86_400);
  assert.deepEqual(s.cpu, { sqlPct: 12, otherPct: 8 });
  assert.deepEqual(s.memory, { targetMb: 8192, committedMb: 6144, bufferPoolMb: 2048, pct: 75 });
  assert.equal(s.ple, 4200); assert.equal(s.batchPerSec, null); assert.equal(s.connections, 25);
  const app = s.databases.find((x) => x.name === 'app');
  assert.deepEqual({ data: app.dataMb, log: app.logMb, dp: app.dataUsedPct, lp: app.logUsedPct }, { data: 1000, log: 200, dp: 80, lp: 10 });
  assert.equal(app.backup.full.ageHours, 1); assert.equal(app.backup.full.sizeMb, 500.5); assert.equal(app.backup.log.ageHours, 0.5); assert.equal(app.backup.diff, null); assert.equal(app.fullOverdue, false);
  const old = s.databases.find((x) => x.name === 'old');
  assert.equal(old.fullOverdue, true, 'jamais sauvegardée'); assert.equal(s.databases.find((x) => x.name === 'master').fullOverdue, false, 'base système ignorée');
  assert.ok(s.alerts.some((x) => x.kind === 'backup-overdue' && x.id === 'old' && x.ageHours === null));
  assert.ok(s.alerts.some((x) => x.kind === 'job-failed' && x.id === 'Index maint'));
  assert.equal(s.agent.failed, 1); assert.equal(s.agent.jobs[0].status, 'succeeded'); assert.equal(s.agent.jobs[0].durationSec, 1 * 3600 + 30 * 60 + 5);
  assert.equal(s.agent.jobs[1].message, 'Échec password=*** sur la table'); assert.equal(s.status, 'degraded');
  assert.equal(a.next.batch, 1000);

  const d2 = baseData({ counters: [{ counter: 'Page life expectancy', value: '120' }, { counter: 'Batch Requests/sec', value: '1600' }] });
  const b = buildSnapshot(raw(d2), { prev: a.next, now: NOW + 10_000, cfg: CFG, slow: slow() });
  assert.equal(b.snapshot.batchPerSec, 60); assert.ok(b.snapshot.alerts.some((x) => x.kind === 'ple-low'));
  const c = buildSnapshot(raw(baseData({ counters: [{ counter: 'Batch Requests/sec', value: '5' }] })), { prev: a.next, now: NOW + 10_000, cfg: CFG, slow: slow() });
  assert.equal(c.snapshot.batchPerSec, null, 'compteur remis à zéro : pas de débit négatif');
  const young = buildSnapshot(raw(baseData({ server: [{ ...d.server[0], uptimeSec: 60 }], counters: [{ counter: 'Page life expectancy', value: '5' }] })), { now: NOW, cfg: CFG, slow: slow() });
  assert.ok(!young.snapshot.alerts.some((x) => x.kind === 'ple-low'), 'pas d\'alerte PLE juste après le démarrage');

  const off = buildSnapshot(raw(baseData({ databases: [{ id: 5, name: 'app', state: 'SUSPECT', recovery: 'FULL', compat: 150, readOnly: false, ageHours: 9999 }] })), { now: NOW, cfg: CFG, slow: slow() });
  assert.ok(off.snapshot.alerts.some((x) => x.kind === 'database-offline' && x.severity === 'critical'));
  const noBk = buildSnapshot(raw(), { now: NOW, cfg: CFG, slow: { ...slow(), backups: { ok: false, code: 'PERMISSION' } } });
  assert.ok(!noBk.snapshot.alerts.some((x) => x.kind === 'backup-overdue'), 'msdb illisible : pas de fausse alerte');
  assert.deepEqual(noBk.snapshot.unavailable, [{ section: 'backups', code: 'PERMISSION' }]);
  const express = buildSnapshot(raw(), { now: NOW, cfg: CFG, slow: { ...slow(), agent: { available: false, reason: 'express', jobs: [] } } });
  assert.deepEqual({ a: express.snapshot.agent.available, f: express.snapshot.agent.failed }, { a: false, f: 0 });
  const young2 = buildSnapshot(raw(baseData({ databases: [{ id: 9, name: 'neuve', state: 'ONLINE', recovery: 'FULL', compat: 150, readOnly: false, ageHours: 2 }] })), { now: NOW, cfg: CFG, slow: slow() });
  assert.ok(!young2.snapshot.alerts.some((x) => x.kind === 'backup-overdue'), 'base créée depuis moins que le seuil');
});

test('snapshot : un blocage long déclenche une alerte, T-SQL expurgé dans le snapshot', () => {
  const rows = [
    { spid: 60, blockedBy: 0, waitMs: 0, login: 'a', host: 'h', db: 'app', status: 'sleeping', openTran: 1, sqlText: "UPDATE u SET pwd = 'secret-value' WHERE id = 1234567" },
    { spid: 61, blockedBy: 60, waitMs: 15_000, waitType: 'LCK_M_X', login: 'b', host: 'h2', db: 'app', status: 'suspended', sqlText: 'SELECT 1' },
  ];
  const raw = { server: { ok: true, v: baseData().server }, counters: { ok: true, v: [] }, cpu: { ok: true, v: [] }, sessions: { ok: true, v: [{ total: 2, active: 1 }] }, blocking: { ok: true, v: rows }, databases: { ok: true, v: [] }, files: { ok: true, v: [] } };
  const { snapshot } = buildSnapshot(raw, { now: NOW, cfg: CFG });
  const al = snapshot.alerts.find((x) => x.kind === 'blocking');
  assert.equal(al.headSpid, 60); assert.equal(al.blocked, 1); assert.equal(al.maxWaitMs, 15_000);
  assert.equal(snapshot.blocking.count, 1);
  const json = JSON.stringify(snapshot);
  assert.ok(!json.includes('secret-value') && !json.includes('1234567'));
  assert.ok(snapshot.blocking.heads[0].sql.includes("'?'"));
  const quick = buildSnapshot({ ...raw, blocking: { ok: true, v: rows.map((r) => ({ ...r, waitMs: 2000 })) } }, { now: NOW, cfg: CFG });
  assert.ok(!quick.snapshot.alerts.some((x) => x.kind === 'blocking'), 'sous le seuil blockWarnSec (10 s)');
});

test('collecte : événements sur transitions seulement, secrets absents, échecs → degraded puis down puis recovered', async () => {
  forget('i1');
  const c = fakeCtx();
  let r = await collect(c.instance, c, { force: true });
  assert.equal(r.status, 'degraded');
  const kinds = () => c._events.map((e) => e.type);
  assert.ok(kinds().includes('sqlserver-manager.metrics')); assert.ok(kinds().includes('sqlserver-manager.backup-overdue')); assert.ok(kinds().includes('sqlserver-manager.job-failed'));
  await collect(c.instance, c, { force: true });
  assert.equal(c._events.filter((e) => e.type === 'sqlserver-manager.backup-overdue').length, 1, 'pas de répétition');
  const blob = JSON.stringify([c._events, stateOf('i1').snapshot]);
  assert.ok(!blob.includes(PASSWORD)); assert.ok(!blob.includes('Hunter2'));

  // rétablissement d'une alerte : la base « old » reçoit une sauvegarde Full
  c.instance.config = { ...c.instance.config };
  const fixed = fakeCtx({ data: baseData({ backups: [...baseData().backups, { db: 'old', type: 'D', finishedAt: new Date(), ageMin: 5, sizeMb: '1' }], jobs: [] }) });
  fixed._events = c._events; fixed.events = c.events;
  await collect(fixed.instance, fixed, { force: true, forceSlow: true });
  assert.ok(kinds().includes('sqlserver-manager.backup-recovered')); assert.ok(kinds().includes('sqlserver-manager.job-recovered'));

  const bad = fakeCtx({ fail: 'CONNECT' }); bad.events = c.events; bad._events = c._events;
  r = await collect(c.instance, bad, { force: true }); assert.equal(r.status, 'degraded');
  r = await collect(c.instance, bad, { force: true }); assert.equal(r.status, 'down');
  await collect(c.instance, bad, { force: true });
  assert.equal(c._events.filter((e) => e.type === 'sqlserver-manager.down').length, 1);
  assert.equal(stateOf('i1').snapshot.error, 'CONNECT'); assert.ok(!JSON.stringify(stateOf('i1').snapshot).includes(PASSWORD));
  await collect(c.instance, fixed, { force: true });
  assert.ok(kinds().includes('sqlserver-manager.recovered'));
  forget('i1');
});

test('collecte : espacement par pollingIntervalSec (tick sauté), jeu lent mis en cache', async () => {
  forget('i1');
  const c = fakeCtx();
  await collect(c.instance, c, { force: true });
  const first = c.calls.filter((x) => x.text === Q.BACKUPS).length;
  const skipped = await collect(c.instance, c);
  assert.equal(skipped.skipped, true);
  await collect(c.instance, c, { force: true });
  assert.equal(c.calls.filter((x) => x.text === Q.BACKUPS).length, first, 'sauvegardes relues au plus toutes les 60 s');
  assert.equal(c.calls.filter((x) => x.text === Q.FILE_USAGE).length, 3, 'une lecture par base ONLINE (master, app, old), relue au plus toutes les 5 min');
  await collect(c.instance, c, { force: true, forceSlow: true });
  assert.equal(c.calls.filter((x) => x.text === Q.BACKUPS).length, first + 1, 'actualisation explicite : jeux lents relus');
  forget('i1');
});

test('lecture seule : assertWritable refuse sauf readOnlyMode === false explicite', () => {
  assert.equal(code(() => assertWritable({ config: { readOnlyMode: true } })), 'read_only');
  assert.equal(code(() => assertWritable({ config: {} })), 'read_only');
  assert.equal(code(() => assertWritable({})), 'read_only');
  assert.equal(code(() => assertWritable({ config: { readOnlyMode: false } })), 'no-error');
});

async function mountRoutes(ctx) {
  const routes = {};
  const mkr = (method) => (path, a, b) => { routes[`${method} ${path}`] = { opts: b ? a : {}, handler: b ?? a }; };
  ctx.router = { get: mkr('GET'), post: mkr('POST'), delete: mkr('DELETE'), put: mkr('PUT'), requireRole: (...roles) => ({ roles }) };
  ctx.getInstance = async (id) => { if (id !== 'i1') throw Object.assign(new Error('nf'), { statusCode: 404 }); return ctx.instance; };
  await createRoutes(ctx);
  return (key, req) => routes[key].handler({ currentUser: { role: 'admin', id: 'u1' }, query: {}, body: {}, ...req });
}
const P = { id: 'i1' };
const status = (p) => p.then(() => 200, (e) => e.statusCode ?? e.code);
const wrote = (c) => c.calls.some((x) => /^(ALTER|KILL|EXEC)\b/i.test(x.text));

test('routes : toute écriture est refusée en lecture seule (403) sans atteindre SQL Server', async () => {
  const c = fakeCtx({ readOnly: true });
  const call = await mountRoutes(c);
  const D = { id: 'i1', db: 'app' };
  assert.equal(await status(call('POST /instances/:id/databases/:db/indexes/maintenance', { params: D, body: { schema: 'dbo', table: 'Clients', action: 'rebuild' } })), 403);
  assert.equal(await status(call('POST /instances/:id/sessions/kill', { params: P, body: { spid: 77, confirm: 77 } })), 403);
  assert.equal(await status(call('POST /instances/:id/jobs/start', { params: P, body: { jobId: 'aaaaaaaa-0000-0000-0000-000000000001' } })), 403);
  assert.equal(wrote(c), false);
  assert.equal(c.calls.length, 0, 'aucune requête SQL du tout');
  // l'instance dont readOnlyMode est absent est aussi en lecture seule
  const none = fakeCtx(); delete none.instance.config.readOnlyMode;
  const callNone = await mountRoutes(none);
  assert.equal(await status(callNone('POST /instances/:id/sessions/kill', { params: P, body: { spid: 77, confirm: 77 } })), 403);
  // instance hors module → 404
  assert.equal(await status(call('GET /instances/:id/sessions', { params: { id: 'zz' } })), 404);
});

test('routes : lectures à la demande (fragmentation, sessions, jobs, blocages)', async () => {
  const c = fakeCtx();
  const call = await mountRoutes(c);
  const f = await call('GET /instances/:id/databases/:db/fragmentation', { params: { id: 'i1', db: 'app' }, query: { minPct: 10, minPages: 100, limit: 50 } });
  assert.deepEqual(f.indexes[0], { schema: 'dbo', table: 'Clients', index: 'IX_a', type: 'NONCLUSTERED', fragPct: 45.1, pages: 900 });
  const fr = c.calls.find((x) => x.text === Q.FRAGMENTATION);
  assert.equal(fr.database, 'app'); assert.equal(fr.params.limit, 50); assert.deepEqual(fr.params.minPct, { type: 'float', value: 10 });
  assert.equal(await status(call('GET /instances/:id/databases/:db/fragmentation', { params: { id: 'i1', db: 'nope' } })), 404);
  assert.equal(await status(call('GET /instances/:id/databases/:db/fragmentation', { params: { id: 'i1', db: 'x]; DROP' } })), 400);
  assert.equal(await status(call('GET /instances/:id/databases/:db/fragmentation', { params: { id: 'i1', db: 'master' }, currentUser: { role: 'operator' } })), 403);
  assert.equal((await call('GET /instances/:id/sessions', { params: P })).sessions[0].spid, 77);
  const jobs = (await call('GET /instances/:id/jobs', { params: P })).jobs;
  assert.equal(jobs[1].status, 'failed'); assert.ok(!JSON.stringify(jobs).includes('Hunter2'));
  assert.equal(await status(call('GET /instances/:id/jobs/:jobId/history', { params: { id: 'i1', jobId: "x'; DROP" } })), 400);
});

test('routes : maintenance d\'index résolue par catalogue, injection impossible, ONLINE selon l\'édition', async () => {
  const c = fakeCtx({ readOnly: false });
  const call = await mountRoutes(c);
  const run = (body, db = 'app') => call('POST /instances/:id/databases/:db/indexes/maintenance', { params: { id: 'i1', db }, body });
  const r = await run({ schema: 'dbo', table: 'Clients', index: 'IX a#1', action: 'rebuild' });
  assert.equal(r.ok, true);
  const stmt = c.calls.filter((x) => /^ALTER INDEX/.test(x.text));
  assert.equal(stmt.length, 1); assert.equal(stmt[0].text, 'ALTER INDEX [IX a#1] ON [dbo].[Clients] REBUILD WITH (ONLINE = OFF)'); assert.equal(stmt[0].database, 'app');
  const ro = await run({ schema: 'dbo', table: 'Clients', action: 'reorganize' });
  assert.equal(ro.index, null);
  assert.equal(c.calls.filter((x) => /^ALTER INDEX/.test(x.text)).at(-1).text, 'ALTER INDEX ALL ON [dbo].[Clients] REORGANIZE');
  const before = c.calls.length;
  for (const evil of [{ schema: 'dbo]; DROP TABLE x;--', table: 'Clients' }, { schema: 'dbo', table: "Clients'; --" }, { schema: 'dbo', table: 'Clients', index: 'a] ; DROP' }, { schema: 'dbo', table: 'a\nb' }]) {
    assert.equal(await status(run({ ...evil, action: 'rebuild' })), 400, JSON.stringify(evil));
  }
  assert.equal(c.calls.length, before, 'aucun SQL émis pour une entrée invalide');
  assert.equal(await status(run({ schema: 'dbo', table: 'Absente', action: 'rebuild' })), 404);
  assert.equal(await status(run({ schema: 'dbo', table: 'Clients', action: 'drop' })), 400);
  assert.equal(await status(run({ schema: 'dbo', table: 'Clients', action: 'rebuild' }, 'master')), 403);
  const std = fakeCtx({ readOnly: false, edition: 2 });
  const callStd = await mountRoutes(std);
  assert.equal(await status(callStd('POST /instances/:id/databases/:db/indexes/maintenance', { params: { id: 'i1', db: 'app' }, body: { schema: 'dbo', table: 'Clients', action: 'rebuild', online: true } })), 400);
  assert.equal(std.calls.some((x) => /^ALTER/.test(x.text)), false);
  const ent = c.calls.length;
  await run({ schema: 'dbo', table: 'Clients', action: 'rebuild', online: true });
  assert.match(c.calls.slice(ent).find((x) => /^ALTER/.test(x.text)).text, /ONLINE = ON/);
  assert.ok(c._events.filter((e) => e.type === 'sqlserver-manager.action').length >= 3, 'actions auditées');
  const audit = JSON.stringify(c._events.filter((e) => e.type === 'sqlserver-manager.action'));
  assert.ok(!audit.includes(PASSWORD));
});

test('routes : KILL exige confirmation, refuse spid système, sa propre session et les inconnus', async () => {
  const c = fakeCtx({ readOnly: false });
  const call = await mountRoutes(c);
  const kill = (body) => call('POST /instances/:id/sessions/kill', { params: P, body });
  assert.equal(await status(kill({ spid: 77, confirm: 78 })), 400);
  assert.equal(await status(kill({ spid: 10, confirm: 10 })), 400);
  assert.equal(await status(kill({ spid: 78, confirm: 78 })), 403);
  assert.equal(await status(kill({ spid: 99, confirm: 99 })), 404);
  assert.equal(c.calls.some((x) => /^KILL/.test(x.text)), false);
  assert.deepEqual(await kill({ spid: 77, confirm: '77' }), { ok: true, spid: 77 });
  assert.equal(c.calls.find((x) => /^KILL/.test(x.text)).text, 'KILL 77');
  const j = await call('POST /instances/:id/jobs/start', { params: P, body: { jobId: 'AAAAAAAA-0000-0000-0000-000000000001' } });
  assert.equal(j.job, 'Backup nightly');
  const sp = c.calls.find((x) => /sp_start_job/.test(x.text));
  assert.equal(sp.text, 'EXEC msdb.dbo.sp_start_job @job_id = @jobId'); assert.equal(sp.params.jobId, 'aaaaaaaa-0000-0000-0000-000000000001');
  assert.equal(await status(call('POST /instances/:id/jobs/start', { params: P, body: { jobId: '1; DROP' } })), 400);
});

test('console : lecture seule → SELECT en transaction annulée ; écriture → admin seulement, audit sans texte', async () => {
  const ro = fakeCtx({ readOnly: true });
  const call = await mountRoutes(ro);
  const q = (sql, extra = {}) => call('POST /instances/:id/query', { params: P, body: { database: 'app', sql }, ...extra });
  const r = await q('-- c\nSELECT 1 AS n');
  assert.deepEqual(r.columns, ['ok', 'n']); assert.equal(r.rows.length, 1);
  const last = ro.calls.at(-1);
  assert.match(last.text, /^SET LOCK_TIMEOUT 5000; SET NOCOUNT ON;\nSELECT 1 AS n$/); assert.equal(last.opts.rollback, true); assert.equal(last.opts.maxRows, 1000); assert.equal(last.database, 'app');
  const n = ro.calls.length;
  for (const bad of ['DELETE FROM t', 'SELECT 1; DROP TABLE t', 'SELECT * INTO x FROM t', 'EXEC sp_who']) assert.equal(await status(q(bad)), 403, bad);
  assert.equal(ro.calls.length, n, 'aucune requête rejetée n\'atteint le serveur');
  assert.equal(ro.calls.some((x) => /DELETE|DROP|INTO x|sp_who/.test(x.text)), false);
  assert.equal(await status(q('SELECT 1', { currentUser: { role: 'operator' }, body: { database: 'master', sql: 'SELECT 1' } })), 403);

  const rw = fakeCtx({ readOnly: false });
  const callRw = await mountRoutes(rw);
  const w = (sql, role = 'admin') => callRw('POST /instances/:id/query', { params: P, body: { database: 'app', sql }, currentUser: { role, id: 'u' } });
  assert.equal(await status(w('UPDATE t SET a = 1', 'operator')), 403);
  assert.equal((await w('UPDATE t SET a = 1 WHERE id = 5')).rows.length, 1);
  assert.equal(rw.calls.at(-1).opts.rollback, false);
  assert.equal(await status(w('KILL 55')), 400);
  const audit = rw._events.filter((e) => e.type === 'sqlserver-manager.action');
  assert.ok(audit.length >= 2); assert.ok(!JSON.stringify(audit).includes('UPDATE t'));
});

test('test-connection : version, édition ; mot de passe masqué → valeur stockée ; erreurs en codes sans secret', async () => {
  const c = fakeCtx();
  const call = await mountRoutes(c);
  c.connectors.mssql.withPool = async (t, fn) => { c.target = t; return fn({ query: async () => ok([{ version: 'Microsoft SQL Server 2022 (RTM)\n\tx', edition: 'Express Edition (64-bit)', productVersion: '16.0.1000.6' }]) }); };
  const r = await call('POST /test-connection', { body: { host: 'h', port: 1433, username: 'u', password: 'pw1' } });
  assert.deepEqual({ ok: r.ok, v: r.version, e: r.edition, pv: r.productVersion }, { ok: true, v: 'Microsoft SQL Server 2022 (RTM)', e: 'Express Edition (64-bit)', pv: '16.0.1000.6' });
  assert.equal(c.target.password, 'pw1');
  await call('POST /test-connection', { body: { instanceId: 'i1', host: CFG.host, username: CFG.username, password: '********' } });
  assert.equal(c.target.password, PASSWORD, 'repli sur le secret stocké');
  c.connectors.mssql.withPool = async () => { throw Object.assign(new Error(`Login failed password=${PASSWORD}`), { code: 'AUTH' }); };
  const f = await call('POST /test-connection', { body: { host: 'h', username: 'u', password: 'x' } });
  assert.deepEqual(f, { ok: false, error: 'AUTH' }); assert.ok(!JSON.stringify(f).includes(PASSWORD));
});

test('MCP : outils en lecture seule, plafond 50 lignes, bases système refusées, erreurs sans secret', async () => {
  forget('i1');
  const c = fakeCtx({ readOnly: false }); // même en lecture-écriture, l'outil reste en lecture seule
  const r = await mcp.runReadonlySelect({ databaseName: 'app', query: 'SELECT 1 AS x' }, c);
  assert.equal(r.rowCount, 1); const last = c.calls.at(-1);
  assert.equal(last.opts.maxRows, 50); assert.equal(last.opts.rollback, true);
  assert.equal(await acode(mcp.runReadonlySelect({ databaseName: 'app', query: 'DELETE FROM t' }, c)), 'read_only');
  assert.equal(await acode(mcp.runReadonlySelect({ databaseName: 'master', query: 'SELECT 1' }, c)), 'FORBIDDEN');
  assert.equal(await acode(mcp.runReadonlySelect({ databaseName: 'a]; DROP', query: 'SELECT 1' }, c)), 'invalid_input');
  assert.equal(c.calls.some((x) => /DELETE|DROP/.test(x.text)), false);
  const frag = await mcp.getIndexFragmentation({ databaseName: 'app' }, c);
  assert.equal(frag.thresholdPct, 20); assert.equal(frag.indexes.length, 1);
  assert.equal(c.calls.filter((x) => x.text === Q.FRAGMENTATION).at(-1).params.minPct.value, 20);
  assert.equal(await acode(mcp.getIndexFragmentation({ databaseName: 'tempdb' }, c)), 'FORBIDDEN');
  const jobs = await mcp.getFailedJobs({}, c);
  assert.equal(jobs.failures[0].job, 'Index maint'); assert.equal(jobs.failures[0].stepName, 'rebuild');
  const h = await mcp.getInstanceHealth({}, c);
  assert.equal(h.readOnlyMode, false); assert.deepEqual(h.overdueBackups, ['old']); assert.equal(h.pageLifeExpectancySec, 4200); assert.ok(!JSON.stringify(h).includes(PASSWORD));
  const blockedCtx = fakeCtx({ data: baseData({ blocking: [{ spid: 60, blockedBy: 0, waitMs: 0, sqlText: "UPDATE t SET x = 'tok-123' WHERE id = 99999", status: 'sleeping', login: 'a' }, { spid: 61, blockedBy: 60, waitMs: 3000, waitType: 'LCK_M_X', sqlText: 'SELECT 1', status: 'suspended', login: 'b' }] }) });
  const b = await mcp.checkBlockingSessions({}, blockedCtx);
  assert.equal(b.blockedSessions, 1); assert.equal(b.headBlockers[0].spid, 60); assert.ok(!JSON.stringify(b).includes('tok-123'));
  forget('i1');
  const bad = fakeCtx({ fail: 'AUTH' });
  const down = await mcp.getInstanceHealth({}, bad);
  assert.equal(down.error, 'AUTH'); assert.notEqual(down.status, 'ok'); assert.ok(!JSON.stringify(down).includes(PASSWORD));
  assert.equal(await acode(mcp.runReadonlySelect({ databaseName: 'app', query: 'SELECT 1' }, bad)), 'AUTH');
  forget('i1');
});
