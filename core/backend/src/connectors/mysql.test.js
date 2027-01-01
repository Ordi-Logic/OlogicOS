import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createMysqlConnector, mapError, queryBounded } from './mysql.js';

const code = (p) => p.then(() => 'no-error', (e) => e.code);
const T = { host: 'db1.lab', port: 3306, username: 'ologicos_monitor', password: 'S3cret!pw' };

/** Faux mysql2 Pool : `script(sql, values)` → rows | { error } ; rien n'est ouvert sur le réseau. */
function fake({ script = () => [], flavor = 'MySQL Community Server', failGet = null } = {}) {
  const made = [];
  const st = { inflight: 0, maxInflight: 0, nextId: 100 };
  return {
    made, st,
    poolFactory: (config) => {
      const pool = { config, ended: false, log: [], released: 0, destroyed: 0, handlers: {},
        on(ev, h) { pool.handlers[ev] = h; },
        async getConnection() {
          if (failGet) throw failGet;
          if (st.inflight >= config.connectionLimit) await new Promise((r) => setTimeout(r, 5));
          st.inflight++; st.maxInflight = Math.max(st.maxInflight, st.inflight);
          const conn = {
            threadId: ++st.nextId,
            async query(sql, values) {
              pool.log.push(sql);
              if (/^SELECT VERSION\(\)/.test(sql)) return [[{ v: '8.4.0', c: flavor }], []];
              const r = script(sql, values);
              if (r?.error) throw r.error;
              return [r ?? [], (Object.keys((r ?? [])[0] ?? {})).map((name) => ({ name }))];
            },
            release() { st.inflight--; pool.released++; },
            destroy() { st.inflight--; pool.destroyed++; },
          };
          pool.handlers.connection?.(conn);
          return conn;
        },
        async end() { pool.ended = true; },
      };
      made.push(pool);
      return pool;
    },
  };
}

test('mysql : pool borné (connectionLimit 3, idle 30 s, connectTimeout 8 s, pas de multi-instructions) et fermeture après inactivité', async () => {
  const f = fake();
  const c = createMysqlConnector({ poolFactory: f.poolFactory, idleMs: 40 });
  assert.equal((await c.ping(T)).ok, true);
  await c.ping(T);
  assert.equal(f.made.length, 1);
  const cfg = f.made[0].config;
  assert.equal(cfg.connectionLimit, 3);
  assert.equal(cfg.maxIdle, 3, 'connexions inactives conservées (pool persistant)');
  assert.equal(cfg.connectTimeout, 8000);
  assert.equal(cfg.multipleStatements, false);
  assert.equal(cfg.idleTimeout, 40);
  await c.ping({ ...T, host: 'db2.lab' });
  assert.equal(f.made.length, 2);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(c.size, 0);
  assert.ok(f.made.every((p) => p.ended));
  await c.close();
});

test('mysql : idleTimeout de production = 30000, TLS selon sslEnabled / ignoreSslErrors', async () => {
  const f = fake();
  const c = createMysqlConnector({ poolFactory: f.poolFactory });
  await c.ping(T);
  await c.ping({ ...T, sslEnabled: true, ignoreSslErrors: true });
  await c.ping({ ...T, sslEnabled: true, ignoreSslErrors: false });
  assert.equal(f.made[0].config.idleTimeout, 30_000);
  assert.equal(f.made[0].config.ssl, undefined);
  assert.deepEqual(f.made[1].config.ssl, { rejectUnauthorized: false });
  assert.deepEqual(f.made[2].config.ssl, { rejectUnauthorized: true });
  await c.close();
});

test('mysql : validation de la cible', async () => {
  const c = createMysqlConnector({ poolFactory: fake().poolFactory });
  assert.equal(await code(c.ping({ ...T, host: 'a b' })), 'INVALID_TARGET');
  assert.equal(await code(c.ping({ ...T, port: 70000 })), 'INVALID_TARGET');
  assert.equal(await code(c.ping({ ...T, username: '' })), 'INVALID_TARGET');
  assert.equal(await code(c.ping({ ...T, database: 'x`y' })), 'INVALID_TARGET');
  assert.equal(await code(c.withPool(T, ({ query }) => query('   '))), 'INVALID_TARGET');
  assert.equal(await code(c.withPool(T, ({ query }) => query('SELECT 1', 'pas-un-tableau'))), 'INVALID_TARGET');
  await c.close();
});

test('mysql : readOnlyQuery — commandes séparées, READ ONLY moteur, ROLLBACK puis retour en READ WRITE, timeout adapté au moteur', async () => {
  const f = fake({ script: (sql) => (/^SELECT \* FROM t/.test(sql) ? [{ a: 1 }, { a: 2 }, { a: 3 }] : []) });
  const c = createMysqlConnector({ poolFactory: f.poolFactory });
  const r = await c.withPool(T, ({ userQuery }) => userQuery('SELECT * FROM t', { maxRows: 2, database: 'app' }));
  assert.equal(r.truncated, true);
  assert.equal(r.rows.length, 2);
  const log = f.made[0].log;
  const at = (re) => log.findIndex((s) => re.test(s));
  assert.ok(at(/^SET SESSION max_execution_time = 15000/) >= 0);
  assert.ok(at(/^SET SESSION TRANSACTION READ ONLY$/) < at(/^START TRANSACTION READ ONLY$/));
  assert.ok(at(/^START TRANSACTION READ ONLY$/) < at(/^SELECT \* FROM t/));
  assert.ok(at(/^SELECT \* FROM t/) < at(/^ROLLBACK$/));
  assert.ok(at(/^ROLLBACK$/) < at(/^SET SESSION TRANSACTION READ WRITE$/));
  assert.ok(log.every((s) => !s.includes(';')), 'aucune concaténation d\'instructions');
  assert.ok(log.includes('USE `app`'));
  assert.equal(f.made[0].destroyed, 1, 'aucune base par défaut à restaurer : connexion détruite');
  await c.close();
});

test('mysql : MariaDB → max_statement_time (secondes) ; la base par défaut est restaurée sans détruire la connexion', async () => {
  const f = fake({ flavor: 'mariadb.org binary distribution' });
  const c = createMysqlConnector({ poolFactory: f.poolFactory });
  await c.withPool({ ...T, database: 'main' }, ({ userQuery }) => userQuery('SELECT 1', { database: 'other', timeoutMs: 15000 }));
  const log = f.made[0].log;
  assert.ok(log.includes('SET SESSION max_statement_time = 15'));
  assert.ok(log.includes('USE `other`') && log.filter((s) => s === 'USE `main`').length === 1);
  assert.equal(f.made[0].destroyed, 0);
  await c.close();
});

test('mysql : une requête qui échoue ne laisse pas la session en READ ONLY (nettoyage) ; échec du nettoyage → connexion détruite', async () => {
  const f = fake({ script: (sql) => (sql === 'DROP TABLE t' ? { error: Object.assign(new Error('Cannot execute statement in a READ ONLY transaction'), { errno: 1792 }) } : []) });
  const c = createMysqlConnector({ poolFactory: f.poolFactory });
  assert.equal(await code(c.withPool(T, ({ userQuery }) => userQuery('DROP TABLE t'))), 'READ_ONLY');
  const log = f.made[0].log;
  assert.ok(log.includes('ROLLBACK') && log.includes('SET SESSION TRANSACTION READ WRITE'));
  assert.equal(f.made[0].destroyed, 0);
  await c.close();

  const g = fake({ script: (sql) => (sql === 'ROLLBACK' ? { error: new Error('x') } : []) });
  const c2 = createMysqlConnector({ poolFactory: g.poolFactory });
  await c2.withPool(T, ({ userQuery }) => userQuery('SELECT 1'));
  assert.equal(g.made[0].destroyed, 1);
  await c2.close();
});

test('mysql : mode écriture — pas de READ ONLY ni de sql_select_limit', async () => {
  const f = fake();
  const c = createMysqlConnector({ poolFactory: f.poolFactory });
  await c.withPool(T, ({ userQuery }) => userQuery('UPDATE t SET a = 1', { readOnly: false }));
  const log = f.made[0].log;
  assert.ok(!log.some((s) => /READ ONLY|sql_select_limit/.test(s)));
  assert.ok(log.includes('UPDATE t SET a = 1'));
  await c.close();
});

test('mysql : plafond de 3 connexions simultanées (pool) et watchdog applicatif', async () => {
  const f = fake();
  const c = createMysqlConnector({ poolFactory: f.poolFactory });
  await Promise.all(Array.from({ length: 8 }, () => c.withPool(T, async ({ query }) => { await query('SELECT 1'); await new Promise((r) => setTimeout(r, 10)); })));
  assert.ok(f.st.maxInflight <= 3);
  await c.close();
});

test('mysql : utility — motif strict ANALYZE|OPTIMIZE TABLE `db`.`t`', async () => {
  const f = fake();
  const c = createMysqlConnector({ poolFactory: f.poolFactory });
  await c.withPool(T, async ({ utility }) => {
    await utility('ANALYZE TABLE `app`.`users`');
    await utility('OPTIMIZE TABLE `a``b`.`c`');
    for (const bad of ['DROP TABLE `a`.`b`', 'ANALYZE TABLE `a`.`b`; DROP TABLE x', 'ANALYZE TABLE a.b', 'ANALYZE TABLE `a`.`b` NO_WRITE_TO_BINLOG']) {
      assert.equal(await code(Promise.resolve().then(() => utility(bad))), 'INVALID_TARGET', bad);
    }
  });
  await c.close();
});

test('mysql : kill — entier strict, jamais un thread du pool de supervision', async () => {
  const f = fake();
  const c = createMysqlConnector({ poolFactory: f.poolFactory });
  await c.withPool(T, async ({ kill, query, ownThreadIds }) => {
    await query('SELECT 1');
    const own = ownThreadIds()[0];
    assert.equal(await code(kill(own, 'query')), 'FORBIDDEN');
    assert.equal(await code(kill('7; DROP', 'query')), 'INVALID_TARGET');
    assert.equal(await code(kill(7, 'all')), 'INVALID_TARGET');
    await kill(7, 'query'); await kill(8, 'connection');
  });
  const log = f.made[0].log;
  assert.ok(log.includes('KILL QUERY 7') && log.includes('KILL CONNECTION 8'));
  await c.close();
});

test('mysql : mapError — codes seuls, aucun message ni secret du serveur', () => {
  const m = (errno, message = 'x', code) => mapError(Object.assign(new Error(message), { errno, code }));
  assert.equal(m(1045, "Access denied for user 'ologicos_monitor'@'h' (using password: YES)").code, 'AUTH');
  assert.equal(m(1792).code, 'READ_ONLY');
  assert.equal(m(3024).code, 'TIMEOUT');
  assert.equal(m(1142).code, 'PERMISSION');
  assert.equal(m(1064).code, 'SYNTAX');
  assert.equal(m(undefined, 'connect ECONNREFUSED 10.0.0.1:3306', 'ECONNREFUSED').code, 'CONNECT');
  assert.equal(m(undefined, 'self-signed certificate', 'DEPTH_ZERO_SELF_SIGNED_CERT').code, 'TLS');
  const e = m(1045, "Access denied for user 'u' (using password: YES) S3cret!pw");
  assert.ok(!e.message.includes('S3cret') && !e.message.includes('Access denied'));
});

test('mysql : connexion obtenue APRÈS le chien de garde → détruite, jamais fuitée', async () => {
  const f = fake();
  const slowFactory = (cfg) => { const p = f.poolFactory(cfg); const get = p.getConnection.bind(p); p.getConnection = async () => { await new Promise((r) => setTimeout(r, 3300)); return get(); }; return p; };
  const c = createMysqlConnector({ poolFactory: slowFactory });
  assert.equal(await code(c.withPool(T, ({ query }) => query('SELECT 1', [], { timeoutMs: 1 }))), 'TIMEOUT'); // chien de garde : 1 ms + 3 s
  await new Promise((r) => setTimeout(r, 500)); // la connexion arrive après coup
  assert.equal(f.made[0].destroyed, 1, 'connexion tardive détruite');
  assert.equal(f.made[0].released, 0);
  assert.equal(f.st.inflight, 0);
  await c.close();
});

test('mysql : avec le driver réel, seules maxRows + 1 lignes sont gardées ; OK et erreur remontent', async () => {
  const mysql = (await import('mysql2')).default;
  const column = { catalog: 'def', schema: '', table: '', orgTable: '', name: 'n', orgName: 'n', characterSet: 33, columnLength: 11, columnType: 3, flags: 0, decimals: 0 };
  const server = mysql.createServer((conn) => {
    conn.on('error', () => {});
    conn.serverHandshake({ protocolVersion: 10, serverVersion: '8.4.0', connectionId: 1, statusFlags: 2, characterSet: 33, capabilityFlags: 0xffffff ^ 2048 ^ (1 << 23) });
    conn.on('query', (sql) => {
      conn.sequenceId = 1;
      if (sql === 'SELECT n') return conn.writeTextResult(Array.from({ length: 2000 }, (_, n) => ({ n })), [column]);
      if (sql === 'UPDATE t') return conn.writeOk({ affectedRows: 7, insertId: 0 });
      return conn.writeError({ code: 1064, message: 'syntax' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const run = async (sql) => {
    const core = mysql.createConnection({ host: '127.0.0.1', port: server._server.address().port, user: 'u', password: 'p' });
    core.on('error', () => {});
    try { return await queryBounded({ connection: core }, sql, undefined, 5); } finally { core.destroy(); }
  };
  try {
    const [rows, fields] = await run('SELECT n');
    assert.deepEqual([rows.map((x) => x.n), fields.map((f) => f.name)], [[0, 1, 2, 3, 4, 5], ['n']]);
    assert.equal((await run('UPDATE t'))[0].affectedRows, 7);
    await assert.rejects(run('BOOM'), (e) => e.errno !== undefined || e.code !== undefined);
  } finally { server._server.close(); }
});

test('mysql : hors lecture seule aussi, la requête utilisateur passe par la collecte bornée', async () => {
  const f = fake();
  const make = f.poolFactory;
  let streamed = 0;
  f.poolFactory = (config) => {
    const pool = make(config); const get = pool.getConnection;
    pool.getConnection = async () => {
      const conn = await get();
      conn.connection = Object.assign(new EventEmitter(), { query: () => {
        const q = new EventEmitter();
        setImmediate(() => { q.emit('fields', [{ name: 'n' }]); for (let n = 0; n < 100; n++) { streamed++; q.emit('result', { n }); } q.emit('end'); });
        return q;
      } });
      return conn;
    };
    return pool;
  };
  const c = createMysqlConnector({ poolFactory: f.poolFactory });
  const r = await c.withPool(T, ({ userQuery }) => userQuery('SELECT n FROM t', { readOnly: false, maxRows: 3 }));
  assert.deepEqual([r.rows.length, r.truncated, streamed], [3, true, 100]);
  await c.close();
});
