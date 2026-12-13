import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createMssqlConnector, mapError } from './mssql.js';
import { createConnectors, CONNECTOR_NAMES } from './index.js';

const code = (p) => p.then(() => 'no-error', (e) => e.code);
const T = { host: 'sql1.lab', port: 1433, username: 'ologicos_monitor', password: 'S3cret!pw', database: 'master' };

/** Faux ConnectionPool : `script(sql, params)` renvoie { rows, cols?, error? } ; rien n'est ouvert sur le réseau. */
function fakeFactory({ failConnect = null, script = () => ({ rows: [{ ok: 1 }] }), hang = false } = {}) {
  const made = [];
  return {
    made,
    factory: (config) => {
      const p = {
        config, connects: 0, closed: false, tx: { begun: 0, rolledBack: 0 }, queries: [],
        on() {}, connect: async () => { p.connects++; if (failConnect) throw failConnect; },
        close: async () => { p.closed = true; },
        request() {
          const r = new EventEmitter(); r.inputs = {}; r.cancelled = false;
          r.input = (n, ...a) => { r.inputs[n] = a[a.length - 1]; };
          r.cancel = () => { r.cancelled = true; setImmediate(() => { r.emit('error', Object.assign(new Error('Canceled.'), { code: 'ECANCEL' })); r.emit('done'); }); };
          r.query = (text) => {
            p.queries.push({ text, inputs: r.inputs });
            if (hang) return;
            setImmediate(() => {
              const s = script(text, r.inputs);
              if (s.error) { r.emit('error', s.error); return; }
              r.emit('recordset', Object.fromEntries(Object.keys(s.rows[0] ?? {}).map((k) => [k, {}])));
              for (const row of s.rows) { if (r.cancelled) break; r.emit('row', row); }
              if (!r.cancelled) r.emit('done');
            });
          };
          return r;
        },
        transaction() { return { begin: async () => { p.tx.begun++; }, request: () => p.request(), rollback: async () => { p.tx.rolledBack++; } }; },
      };
      made.push(p);
      return p;
    },
  };
}

test('mssql : pool partagé par cible, un pool distinct par base, fermeture après inactivité puis recréation', async () => {
  const f = fakeFactory();
  const m = createMssqlConnector({ poolFactory: f.factory, idleMs: 40 });
  assert.equal((await m.ping(T)).ok, true);
  await m.ping(T);
  assert.equal(f.made.length, 1);
  await m.ping({ ...T, database: 'app' });
  await m.ping({ ...T, host: 'sql2.lab' });
  assert.equal(f.made.length, 3);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(m.size, 0);
  assert.ok(f.made.every((p) => p.closed));
  await m.ping(T);
  assert.equal(f.made.length, 4);
  await m.close();
});

test('mssql : configuration du pool (TLS, instance nommée sans port, secrets absents de la clé de journal)', async () => {
  const f = fakeFactory();
  const m = createMssqlConnector({ poolFactory: f.factory });
  await m.ping({ ...T, encrypt: true, trustServerCertificate: true });
  await m.ping({ ...T, port: undefined, instanceName: 'SQLEXPRESS', database: 'x' });
  const [a, b] = f.made.map((p) => p.config);
  assert.equal(a.options.encrypt, true); assert.equal(a.options.trustServerCertificate, true); assert.equal(a.port, 1433);
  assert.equal(b.options.instanceName, 'SQLEXPRESS'); assert.equal('port' in b, false);
  assert.equal(a.pool.max, 4);
  await m.close();
});

test('mssql : cible invalide refusée avant toute connexion', async () => {
  const f = fakeFactory();
  const m = createMssqlConnector({ poolFactory: f.factory });
  assert.equal(await code(m.ping({ ...T, host: 'a b;c' })), 'INVALID_TARGET');
  assert.equal(await code(m.ping({ ...T, port: 70000 })), 'INVALID_TARGET');
  assert.equal(await code(m.ping({ ...T, instanceName: 'x]; DROP' })), 'INVALID_TARGET');
  assert.equal(await code(m.ping({ ...T, database: 'a];b' })), 'INVALID_TARGET');
  assert.equal(await code(m.ping({ ...T, username: '' })), 'INVALID_TARGET');
  assert.equal(await code(m.ping({ ...T, password: undefined })), 'INVALID_TARGET');
  assert.equal(f.made.length, 0);
});

test('mssql : erreurs du driver mappées en codes, sans secret ; un pool en échec est retiré', async () => {
  assert.equal(mapError(Object.assign(new Error('Login failed for user x'), { code: 'ELOGIN', number: 18456 })).code, 'AUTH');
  assert.equal(mapError(Object.assign(new Error('x'), { code: 'ETIMEOUT' })).code, 'TIMEOUT');
  assert.equal(mapError(Object.assign(new Error('x'), { code: 'ESOCKET' })).code, 'CONNECT');
  assert.equal(mapError(new Error('self-signed certificate')).code, 'TLS');
  const e = mapError(Object.assign(new Error('Invalid object name //u:p@h'), { number: 208 }));
  assert.equal(e.code, 'MSSQL_ERROR'); assert.equal(e.number, 208); assert.doesNotMatch(e.message, /u:p@/);

  const f = fakeFactory({ failConnect: Object.assign(new Error('Login failed'), { code: 'ELOGIN' }) });
  const m = createMssqlConnector({ poolFactory: f.factory });
  assert.equal(await code(m.ping(T)), 'AUTH');
  assert.equal(m.size, 0);
  assert.equal(await code(m.ping(T)), 'AUTH');
  assert.equal(f.made.length, 2); // pas de pool « empoisonné » mémorisé
});

test('mssql : paramètres typés transmis, jamais concaténés ; nom de paramètre validé', async () => {
  const f = fakeFactory({ script: () => ({ rows: [{ n: 1 }] }) });
  const m = createMssqlConnector({ poolFactory: f.factory });
  await m.withPool(T, ({ query }) => query('SELECT @a, @b', { a: "x'; DROP TABLE t;--", b: 5 }));
  const q = f.made[0].queries[0];
  assert.equal(q.inputs.a, "x'; DROP TABLE t;--"); assert.equal(q.inputs.b, 5);
  assert.equal(q.text, 'SELECT @a, @b');
  assert.equal(await code(m.withPool(T, ({ query }) => query('SELECT 1', { 'a;b': 1 }))), 'INVALID_TARGET');
  assert.equal(await code(m.withPool(T, ({ query }) => query('  '))), 'INVALID_TARGET');
  await m.close();
});

test('mssql : maxRows tronque et annule la requête', async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ i }));
  const f = fakeFactory({ script: () => ({ rows }) });
  const m = createMssqlConnector({ poolFactory: f.factory });
  const r = await m.withPool(T, ({ query }) => query('SELECT i FROM t', {}, { maxRows: 50 }));
  assert.equal(r.rows.length, 50); assert.equal(r.truncated, true); assert.deepEqual(r.columns, ['i']);
  const all = await m.withPool(T, ({ query }) => query('SELECT i FROM t', {}, { maxRows: 500 }));
  assert.equal(all.rows.length, 100); assert.equal(all.truncated, false);
  await m.close();
});

test('mssql : timeout de requête, et rollback systématique en mode transaction', async () => {
  const f = fakeFactory({ hang: true });
  const m = createMssqlConnector({ poolFactory: f.factory });
  assert.equal(await code(m.withPool(T, ({ query }) => query('SELECT 1', {}, { timeoutMs: 30 }))), 'TIMEOUT');
  await m.close();

  const g = fakeFactory({ script: () => ({ rows: [{ a: 1 }] }) });
  const m2 = createMssqlConnector({ poolFactory: g.factory });
  const r = await m2.withPool(T, ({ query }) => query('SELECT 1 AS a', {}, { rollback: true }));
  assert.equal(r.rows.length, 1);
  assert.deepEqual(g.made[0].tx, { begun: 1, rolledBack: 1 });
  const h = fakeFactory({ script: () => ({ error: Object.assign(new Error('boom'), { number: 50000 }), rows: [] }) });
  const m3 = createMssqlConnector({ poolFactory: h.factory });
  assert.equal(await code(m3.withPool(T, ({ query }) => query('SELECT 1', {}, { rollback: true }))), 'MSSQL_ERROR');
  assert.equal(h.made[0].tx.rolledBack, 1);
  await m2.close(); await m3.close();
});

test('connecteurs : mssql déclaré, accessible seulement aux modules qui le demandent', () => {
  assert.ok(CONNECTOR_NAMES.includes('mssql'));
  const c = createConnectors();
  assert.ok(c.forModule(['mssql']).mssql);
  assert.throws(() => c.forModule(['rest']).mssql, /non déclaré/);
});
