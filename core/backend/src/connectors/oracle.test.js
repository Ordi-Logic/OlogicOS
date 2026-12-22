import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOracleConnector, mapError } from './oracle.js';

const code = (p) => p.then(() => 'no-error', (e) => e.code);
const T = { host: 'ora1.lab', port: 1521, serviceName: 'FREEPDB1', username: 'ologicos_monitor', password: 'S3cret!pw' };

/** Faux pool oracledb : `script(sql, binds)` renvoie { rows, metaData?, error? } ; rien n'est ouvert sur le réseau. */
function fake({ script = () => ({ rows: [{ OK: 1 }] }), failPool = null } = {}) {
  const made = [];
  return {
    made,
    factory: async (config) => {
      if (failPool) throw failPool;
      const p = {
        config, closed: false, conns: [], statements: [],
        getConnection: async () => {
          const c = {
            closed: false, dropped: false, rolledBack: 0, callTimeout: 0,
            execute: async (sql, binds, opts) => {
              p.statements.push({ sql, binds, opts });
              const s = script(sql, binds);
              if (s.error) throw s.error;
              return { rows: s.rows, metaData: (s.metaData ?? Object.keys(s.rows?.[0] ?? {}).map((name) => ({ name }))) };
            },
            rollback: async () => { c.rolledBack++; },
            close: async (o) => { c.closed = true; c.dropped = o?.drop === true; },
          };
          p.conns.push(c);
          return c;
        },
        close: async () => { p.closed = true; },
      };
      made.push(p);
      return p;
    },
  };
}

test('mapError : codes génériques, aucun message brut ni secret', () => {
  assert.equal(mapError(Object.assign(new Error('ORA-01017: invalid username/password'), { errorNum: 1017 })).code, 'AUTH');
  assert.equal(mapError(new Error('ORA-12541: TNS:no listener')).code, 'CONNECT');
  assert.equal(mapError(new Error('ORA-00942: table or view does not exist')).code, 'INVALID_OBJECT');
  assert.equal(mapError(new Error('DPI-1067: call timeout of 1000 ms exceeded')).code, 'TIMEOUT');
  assert.equal(mapError(new Error('ORA-01456: may not perform insert/delete/update operation inside a READ ONLY transaction')).code, 'READ_ONLY');
  assert.equal(mapError(new Error('NJS-503: connection to host x port 1521 refused')).code, 'CONNECT');
  const e = mapError(new Error('ORA-12345 user/S3cret!pw@host'));
  assert.equal(e.code, 'ORACLE_ERROR');
  assert.ok(!e.message.includes('S3cret'));
});

test('cibles invalides refusées avant tout accès réseau', async () => {
  const f = fake(); const c = createOracleConnector({ poolFactory: f.factory });
  const noop = async () => {};
  assert.equal(await code(c.withPool({ ...T, host: 'bad host;' }, noop)), 'INVALID_TARGET');
  assert.equal(await code(c.withPool({ ...T, port: 70000 }, noop)), 'INVALID_TARGET');
  assert.equal(await code(c.withPool({ ...T, serviceName: 'x)(HOST=evil' }, noop)), 'INVALID_TARGET');
  assert.equal(await code(c.withPool({ ...T, serviceName: undefined }, noop)), 'INVALID_TARGET');
  assert.equal(await code(c.withPool({ ...T, sid: 'ORCL' }, noop)), 'INVALID_TARGET');
  assert.equal(await code(c.withPool({ ...T, username: 'a"b' }, noop)), 'INVALID_TARGET');
  assert.equal(f.made.length, 0);
});

test('descripteur de connexion : service, SID, TLS ; pool partagé par cible', async () => {
  const f = fake(); const c = createOracleConnector({ poolFactory: f.factory });
  await c.withPool(T, async ({ query }) => query('SELECT 1 FROM DUAL'));
  await c.withPool(T, async ({ query }) => query('SELECT 1 FROM DUAL'));
  assert.equal(f.made.length, 1);
  assert.equal(c.size, 1);
  assert.match(f.made[0].config.connectString, /\(PROTOCOL=TCP\)\(HOST=ora1\.lab\)\(PORT=1521\)\).*\(SERVICE_NAME=FREEPDB1\)/);
  await c.withPool({ ...T, serviceName: undefined, sid: 'ORCL', tls: true }, async ({ query }) => query('SELECT 1 FROM DUAL'));
  assert.match(f.made[1].config.connectString, /PROTOCOL=TCPS.*\(SID=ORCL\)/);
  await c.close();
  assert.ok(f.made.every((p) => p.closed));
});

test('query : liaisons nommées, ; final retiré, troncature et normalisation', async () => {
  const rows = [{ A: 1, D: new Date('2026-01-02T03:04:05Z'), B: Buffer.from('abc') }, { A: 2 }, { A: 3 }];
  const f = fake({ script: () => ({ rows }) }); const c = createOracleConnector({ poolFactory: f.factory });
  const r = await c.withPool(T, async ({ query }) => query('SELECT * FROM t WHERE x = :x;', { x: 1 }, { maxRows: 2 }));
  assert.equal(r.truncated, true);
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].D, '2026-01-02T03:04:05.000Z');
  assert.equal(r.rows[0].B, '0x616263');
  const s = f.made[0].statements[0];
  assert.equal(s.sql, 'SELECT * FROM t WHERE x = :x');
  assert.equal(s.opts.maxRows, 3);
  assert.equal(await code(c.withPool(T, async ({ query }) => query('SELECT 1 FROM DUAL', { 'x; DROP': 1 }))), 'INVALID_TARGET');
  assert.equal(await code(c.withPool(T, async ({ query }) => query('  '))), 'INVALID_TARGET');
  await c.close();
});

test('userQuery lecture seule : SET TRANSACTION READ ONLY puis ROLLBACK, sans autoCommit', async () => {
  const f = fake(); const c = createOracleConnector({ poolFactory: f.factory });
  await c.withPool(T, async ({ userQuery }) => userQuery('SELECT 1 FROM DUAL'));
  const p = f.made[0];
  assert.equal(p.statements[0].sql, 'SET TRANSACTION READ ONLY');
  assert.equal(p.statements[1].opts.autoCommit, false);
  assert.equal(p.conns[0].rolledBack, 1);
  assert.equal(p.conns[0].closed, true);
  assert.equal(p.conns[0].dropped, false);
  await c.withPool(T, async ({ userQuery }) => userQuery('UPDATE t SET a = 1', { readOnly: false }));
  assert.equal(p.statements.at(-1).opts.autoCommit, true);
  assert.ok(!p.statements.slice(2).some((x) => /READ ONLY/.test(x.sql)));
  await c.close();
});

test('échec de nettoyage : connexion détruite ; erreur moteur mappée', async () => {
  const f = fake({ script: (sql) => (/FROM bad/.test(sql) ? { error: Object.assign(new Error('ORA-00942: table or view does not exist'), { errorNum: 942 }) } : { rows: [{ OK: 1 }] }) });
  const c = createOracleConnector({ poolFactory: f.factory });
  assert.equal(await code(c.withPool(T, async ({ userQuery }) => userQuery('SELECT * FROM bad'))), 'INVALID_OBJECT');
  assert.equal(f.made[0].conns[0].rolledBack, 1);
  await c.close();
});

test('pool injoignable : CONNECT, entrée retirée pour une nouvelle tentative', async () => {
  const f = fake({ failPool: new Error('NJS-503: connection refused') }); const c = createOracleConnector({ poolFactory: f.factory });
  assert.equal(await code(c.withPool(T, async () => {})), 'CONNECT');
  await new Promise((r) => setImmediate(r));
  assert.equal(c.size, 0);
});

test('kill : entiers validés, session de supervision protégée', async () => {
  const f = fake({ script: (sql) => (/USERENV/.test(sql) ? { rows: [{ SID: 42 }] } : { rows: [] }) });
  const c = createOracleConnector({ poolFactory: f.factory });
  assert.equal(await code(c.withPool(T, async ({ kill }) => kill("1,1' IMMEDIATE; --", 1))), 'INVALID_TARGET');
  assert.equal(await code(c.withPool(T, async ({ kill }) => kill(42, 7))), 'FORBIDDEN');
  const r = await c.withPool(T, async ({ kill }) => kill(99, 1234, 2));
  assert.deepEqual(r, { ok: true });
  assert.equal(f.made[0].statements.at(-1).sql, "ALTER SYSTEM KILL SESSION '99,1234,@2' IMMEDIATE");
  await c.close();
});

test('ping', async () => {
  const f = fake(); const c = createOracleConnector({ poolFactory: f.factory });
  const r = await c.ping(T);
  assert.equal(r.ok, true);
  await c.close();
});
