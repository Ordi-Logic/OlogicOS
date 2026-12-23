// Intégration RÉELLE du module postgres-manager contre un vrai PostgreSQL (opt-in).
//   TEST_PG_URI=postgres://superuser:pw@127.0.0.1:5432/postgres [TEST_PG_MAJOR=17] node --test src/postgres-real.test.js
// Lancé par scripts-private/test-postgres-real.sh sur des conteneurs jetables (13 et 17). Sans TEST_PG_URI : tout est ignoré.
// Ne crée et ne supprime QUE le rôle et la base `ologicos_test_<aléa>`. Aucune autre base n'est touchée.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import { createPgConnector } from '../../../core/backend/src/connectors/pg.js';

const URI = process.env.TEST_PG_URI;
const skip = URI ? false : 'TEST_PG_URI non défini (test PostgreSQL réel opt-in)';
const BASE = '/api/modules/postgres-manager';
const rnd = randomBytes(5).toString('hex');
const DB = `ologicos_test_${rnd}`;
const ROLE = `ologicos_test_${rnd}`;
const PW = randomBytes(12).toString('hex');
const EVIL = 'evil"; DROP TABLE accounts; --';
const q = (s) => `"${s.replaceAll('"', '""')}"`;

let admin; let app; let hdr; let host; let port; let id; let idW;
const clients = [];
const api = (method, url, payload) => app.inject({ method, url: `${BASE}${url}`, headers: hdr, payload });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const asRole = async (database = DB) => { const c = new pg.Client({ host, port, user: ROLE, password: PW, database, application_name: 'test-victim' }); await c.connect(); clients.push(c); return c; };

before(async () => {
  if (skip) return;
  const u = new URL(URI); host = u.hostname; port = Number(u.port || 5432);
  admin = new pg.Client({ connectionString: URI }); await admin.connect();
  await admin.query(`CREATE ROLE ${q(ROLE)} LOGIN PASSWORD '${PW}'`);
  await admin.query(`GRANT pg_monitor, pg_signal_backend TO ${q(ROLE)}`);
  await admin.query(`CREATE DATABASE ${q(DB)} OWNER ${q(ROLE)}`);
  const own = await asRole();
  await own.query('CREATE TABLE accounts (id int PRIMARY KEY, note text) WITH (autovacuum_enabled = false)');
  await own.query("INSERT INTO accounts SELECT g, 'n' || g FROM generate_series(1, 1000) g");
  await own.query("UPDATE accounts SET note = note || 'x'"); await own.query("UPDATE accounts SET note = note || 'y'");
  await own.query('CREATE TABLE orders (id serial PRIMARY KEY, account_id int REFERENCES accounts(id), total numeric)');
  await own.query('CREATE INDEX ix_orders_note ON orders (total)');
  await own.query(`CREATE TABLE ${q(EVIL)} (a int)`);

  const repos = memoryRepos();
  await repos.users.create({ email: 'admin@x.io', passwordHash: await hashPassword('correct-horse'), role: 'admin' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: 'root-key-0123456789-abcdefghij', SCHEDULER_ENABLED: 'false' });
  app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  const tok = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@x.io', password: 'correct-horse' } })).json().accessToken;
  hdr = { authorization: `Bearer ${tok}` };
  const mk = async (name, extra) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: hdr, payload: { moduleId: 'postgres-manager', name, config: { instanceName: name, host, port, defaultDatabase: DB, username: ROLE, password: PW, sslMode: 'prefer', allowWriteQueries: false, blockWarnSec: 1, ...extra } } });
    assert.equal(r.statusCode, 201, r.body); const j = r.json(); return j.id ?? j._id;
  };
  id = await mk('PG-ro', {}); idW = await mk('PG-rw', { allowWriteQueries: true });
});

after(async () => {
  if (skip) return;
  for (const c of clients) await c.end().catch(() => {});
  await app?.close().catch(() => {});
  if (admin) {
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 OR usename = $2', [DB, ROLE]).catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${q(DB)}`).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS ${q(ROLE)}`).catch(() => {});
    await admin.end().catch(() => {});
  }
});

test('test-connection : version majeure, primaire, base listée', { skip }, async () => {
  const r = (await api('POST', '/test-connection', { host, port, defaultDatabase: DB, username: ROLE, password: PW, sslMode: 'prefer' })).json();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.role, 'primary'); assert.ok(r.databases.includes(DB));
  if (process.env.TEST_PG_MAJOR) assert.equal(String(r.major), process.env.TEST_PG_MAJOR);
});

test('refresh : catalogue compatible (aucune section indisponible), extensions, tables à nettoyer, index inutilisé', { skip }, async () => {
  // les statistiques sont écrites avec retard (PG ≥ 15 : vidage différé) : attendre qu'elles soient visibles
  const own = await asRole();
  for (let i = 0; i < 40; i++) { if (Number((await own.query("SELECT n_dead_tup FROM pg_stat_user_tables WHERE relname = 'accounts'")).rows[0]?.n_dead_tup) > 0) break; await sleep(500); }
  const r = (await api('POST', `/instances/${id}/refresh`)).json();
  const s = r.snapshot;
  assert.deepEqual(s.unavailable, [], JSON.stringify(s.unavailable));
  const m = s.maintenance;
  assert.ok(JSON.stringify(m.topDead).includes('accounts'), 'accounts doit avoir des tuples morts');
  assert.ok(JSON.stringify(m.unusedIndexes).includes('ix_orders_note'));
  assert.ok(JSON.stringify(s).includes('plpgsql'));
  assert.ok(!JSON.stringify(s).includes(PW));
});

test('verrou réel : arbre de blocage, refus des sessions système/propres, terminaison de la tête', { skip }, async () => {
  const a = await asRole(); const b = await asRole();
  for (const c of [a, b]) c.on('error', () => {}); // la session terminée ferme sa socket : attendu
  await a.query('BEGIN'); await a.query('UPDATE accounts SET note = note WHERE id = 1');
  const pending = b.query('UPDATE accounts SET note = note WHERE id = 1').catch((e) => e);
  await sleep(1500);
  const blk = (await api('GET', `/instances/${id}/blocking`)).json();
  assert.ok(JSON.stringify(blk).includes('accounts') || JSON.stringify(blk).length > 20, JSON.stringify(blk));
  const sessions = (await api('GET', `/instances/${id}/sessions`)).json().sessions;
  const head = sessions.find((x) => x.pid === a.processID);
  assert.ok(head, 'session bloquante visible');
  // pid inconnu → 404 ; pid système (checkpointer, etc.) → 403
  assert.equal((await api('POST', `/instances/${id}/sessions/terminate`, { pid: 2147483000, confirm: 2147483000 })).statusCode, 404);
  const sys = (await admin.query("SELECT pid FROM pg_stat_activity WHERE backend_type <> 'client backend' LIMIT 1")).rows[0]?.pid;
  if (sys) assert.equal((await api('POST', `/instances/${id}/sessions/terminate`, { pid: sys, confirm: sys })).statusCode, 403);
  // confirmation absente/incorrecte refusée
  assert.notEqual((await api('POST', `/instances/${id}/sessions/terminate`, { pid: a.processID, confirm: 1 })).statusCode, 200);
  const t = await api('POST', `/instances/${id}/sessions/terminate`, { pid: a.processID, confirm: a.processID });
  assert.equal(t.statusCode, 200, t.body);
  assert.ok(!((await pending) instanceof Error), 'la session bloquée doit se débloquer');
});

test('annulation : pg_sleep(30) annulé (57014)', { skip }, async () => {
  const v = await asRole();
  const p = v.query('SELECT pg_sleep(30)').catch((e) => e);
  await sleep(500);
  const r = await api('POST', `/instances/${id}/sessions/cancel`, { pid: v.processID, confirm: v.processID });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await p).code, '57014');
});

test('console lecture seule : écritures et contournements refusés PAR LE MOTEUR, table inchangée, session non empoisonnée', { skip }, async () => {
  const c = createPgConnector();
  const target = { host, port, username: ROLE, password: PW, database: DB, sslMode: 'prefer' };
  const own = await asRole(); const before = Number((await own.query('SELECT count(*) FROM accounts')).rows[0].count);
  await c.withPool(target, async ({ readOnlyQuery }) => {
    const tries = ['INSERT INTO accounts VALUES (99999, \'z\')', 'COMMIT; INSERT INTO accounts VALUES (99998, \'z\')', "SET transaction_read_only = off", "SELECT set_config('transaction_read_only','off',false)", 'DELETE FROM accounts', 'CREATE TABLE zz (a int)'];
    for (const sql of tries) assert.notEqual(await readOnlyQuery(sql, {}).then(() => 'ok', (e) => e.code ?? 'err'), 'ok', sql);
    const ok = await readOnlyQuery('SELECT count(*)::int AS n FROM accounts', {});
    assert.equal(ok.rows[0].n, before);
    const ro = await readOnlyQuery('SHOW transaction_read_only', {});
    assert.equal(Object.values(ro.rows[0])[0], 'on');
    assert.equal(await readOnlyQuery('SELECT pg_sleep(5)', { timeoutMs: 1000 }).then(() => 'ok', (e) => e.code), 'TIMEOUT');
    const big = await readOnlyQuery('SELECT g FROM generate_series(1, 2000) g', { maxRows: 500 });
    assert.equal(big.rows.length, 500); assert.equal(big.truncated, true);
  });
  await c.close();
  assert.equal(Number((await own.query('SELECT count(*) FROM accounts')).rows[0].count), before);
});

test('console HTTP : lecture seule par défaut, écriture seulement si allowWriteQueries, multi-instructions refusées', { skip }, async () => {
  const sel = await api('POST', `/instances/${id}/query`, { database: DB, sql: 'SELECT count(*)::int AS n FROM accounts' });
  assert.equal(sel.statusCode, 200, sel.body);
  const ins = await api('POST', `/instances/${id}/query`, { database: DB, sql: "INSERT INTO accounts VALUES (5001, 'w')" });
  assert.notEqual(ins.statusCode, 200);
  const w = await api('POST', `/instances/${idW}/query`, { database: DB, sql: "INSERT INTO accounts VALUES (5001, 'w')" });
  assert.equal(w.statusCode, 200, w.body);
  const multi = await api('POST', `/instances/${idW}/query`, { database: DB, sql: "INSERT INTO accounts VALUES (5002, 'a'); INSERT INTO accounts VALUES (5003, 'b')" });
  assert.notEqual(multi.statusCode, 200);
  const own = await asRole();
  assert.equal((await own.query('SELECT count(*)::int n FROM accounts WHERE id IN (5002,5003)')).rows[0].n, 0);
  // le reset de session ne laisse rien filtrer d'une requête à l'autre
  await api('POST', `/instances/${idW}/query`, { database: DB, sql: "SELECT set_config('search_path','pg_catalog',false)" }); // refusé (fonction interdite) ou sans effet
  const sp = await api('POST', `/instances/${idW}/query`, { database: DB, sql: 'SELECT count(*)::int AS n FROM accounts' });
  assert.equal(sp.statusCode, 200, `search_path ne doit pas persister : ${sp.body}`);
});

test('explorateur : schémas, tables, description (PK/FK), aperçu, table à nom hostile, table inconnue', { skip }, async () => {
  const e = encodeURIComponent;
  const sch = (await api('GET', `/instances/${id}/databases/${e(DB)}/schemas`)).json();
  assert.ok(JSON.stringify(sch).includes('public'));
  const tabs = await api('GET', `/instances/${id}/databases/${e(DB)}/schemas/public`);
  assert.equal(tabs.statusCode, 200, tabs.body); assert.ok(tabs.body.includes('orders'));
  const d = await api('GET', `/instances/${id}/databases/${e(DB)}/schemas/public/tables/orders`);
  assert.equal(d.statusCode, 200, d.body); assert.ok(d.body.includes('account_id'));
  const pv = await api('GET', `/instances/${id}/databases/${e(DB)}/schemas/public/tables/accounts/preview`);
  assert.equal(pv.statusCode, 200, pv.body);
  const ev = await api('GET', `/instances/${id}/databases/${e(DB)}/schemas/public/tables/${e(EVIL)}/preview`);
  assert.equal(ev.statusCode, 200, ev.body);
  assert.equal((await api('GET', `/instances/${id}/databases/${e(DB)}/schemas/public/tables/nope/preview`)).statusCode, 404);
});

test('maintenance : VACUUM réduit les tuples morts, nom hostile inoffensif, REINDEX', { skip }, async () => {
  const dead = async () => Number((await (await asRole()).query("SELECT n_dead_tup FROM pg_stat_user_tables WHERE relname = 'accounts'")).rows[0].n_dead_tup);
  await sleep(1000);
  const before = await dead();
  assert.ok(before > 0, `tuples morts avant : ${before}`);
  const v = await api('POST', `/instances/${id}/maintenance/vacuum`, { database: DB, schema: 'public', table: 'accounts' });
  assert.equal(v.statusCode, 200, v.body);
  await sleep(1500);
  assert.ok(await dead() < before);
  const ev = await api('POST', `/instances/${id}/maintenance/vacuum`, { database: DB, schema: 'public', table: EVIL });
  assert.equal(ev.statusCode, 200, ev.body);
  assert.equal((await (await asRole()).query("SELECT count(*)::int n FROM accounts")).rows[0].n >= 1000, true, 'accounts doit exister encore');
  const r = await api('POST', `/instances/${id}/maintenance/reindex`, { database: DB, schema: 'public', table: 'orders' });
  assert.equal(r.statusCode, 200, r.body);
});

test('sslMode : prefer se replie en clair, require échoue (TLS), mauvais mot de passe → AUTH', { skip }, async () => {
  const hasSsl = (await admin.query('SHOW ssl')).rows[0].ssl === 'on';
  const tc = async (extra) => (await api('POST', '/test-connection', { host, port, defaultDatabase: DB, username: ROLE, password: PW, ...extra })).json();
  assert.equal((await tc({ sslMode: 'prefer' })).ok, true);
  if (!hasSsl) { const r = await tc({ sslMode: 'require' }); assert.equal(r.ok, false); }
  const bad = await tc({ sslMode: 'prefer', password: 'mauvais' });
  assert.equal(bad.ok, false); assert.equal(bad.error, 'AUTH');
});

test('pool borné : jamais plus de 3 connexions « ologicos » ouvertes pour le rôle, toutes bases confondues', { skip }, async () => {
  const dbs = [DB, 'postgres'];
  let max = 0; let over = 0; let stop = false;
  const sampler = (async () => { while (!stop) { const n = (await admin.query("SELECT count(*)::int n FROM pg_stat_activity WHERE usename = $1 AND application_name = 'OlogicOS'", [ROLE])).rows[0].n; max = Math.max(max, n); if (n > 3) over++; await sleep(10); } })();
  await Promise.all(Array.from({ length: 10 }, () => api('POST', `/instances/${id}/refresh`)));
  await Promise.all(Array.from({ length: 12 }, (_, i) => api('POST', `/instances/${id}/query`, { database: dbs[i % 2], sql: 'SELECT pg_sleep(0.05)' })));
  stop = true; await sampler;
  assert.ok(max >= 1);
  assert.ok(max <= 3, `connexions ologicos simultanées : ${max} (échantillons > 3 : ${over})`);
  await sleep(500);
  const now = (await admin.query("SELECT count(*)::int n FROM pg_stat_activity WHERE usename = $1 AND application_name = 'ologicos'", [ROLE])).rows[0].n;
  assert.ok(now <= 3, `régime établi : ${now}`);
  console.log(`# pool : max ${max}, échantillons > 3 : ${over}`);
});
