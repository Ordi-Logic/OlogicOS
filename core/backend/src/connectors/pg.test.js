import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPgConnector, mapError } from './pg.js';

const code = (p) => p.then(() => 'no-error', (e) => e.code);
const T = { host: 'pg1.lab', port: 5432, username: 'ologicos_monitor', password: 'S3cret!pw', database: 'postgres' };

/** Faux pg.Pool : `script(text, values, log)` renvoie { rows, fields?, error? } ; rien n'est ouvert sur le réseau. */
function fakeFactory({ failConnect = null, script = () => ({ rows: [{ ok: 1 }] }), hang = false } = {}) {
  const made = [];
  const state = { inflight: 0, maxInflight: 0 };
  return {
    made, state,
    factory: (config) => {
      const p = {
        config, ended: false, log: [], clients: 0, destroyed: 0, total: 0, idle: 0,
        get totalCount() { return p.total; }, get idleCount() { return p.idle; },
        on() {},
        async connect() {
          if (failConnect) throw typeof failConnect === 'function' ? failConnect(config) : failConnect;
          p.clients++;
          if (p.idle > 0) p.idle--; else p.total++;
          state.inflight++; state.maxInflight = Math.max(state.maxInflight, state.inflight);
          return {
            query: (q) => {
              const text = typeof q === 'string' ? q : (q.text ?? q.__text);
              const values = typeof q === 'string' ? [] : (q.values ?? q.__values ?? []);
              p.log.push({ text, values });
              if (q?.__cursor) return q;
              if (hang) return new Promise(() => {});
              const s = script(text, values, p.log);
              return s.error ? Promise.reject(s.error) : Promise.resolve({ rows: s.rows ?? [], fields: (s.fields ?? Object.keys(s.rows?.[0] ?? {})).map((name) => ({ name })) });
            },
            release: (destroy) => { state.inflight--; if (destroy) { p.destroyed++; p.total--; } else p.idle++; },
          };
        },
        end: async () => { p.ended = true; p.total = 0; p.idle = 0; },
      };
      made.push(p);
      return p;
    },
    cursorFactory: (text, values) => {
      const c = { __cursor: true, __text: text, __values: values, _result: { fields: [] } };
      c.read = async (n) => {
        const pool = made[made.length - 1];
        const s = (pool?.script ?? (() => ({ rows: [] })))(text, values);
        if (s.error) throw s.error;
        c._result.fields = (s.fields ?? Object.keys(s.rows?.[0] ?? {})).map((name) => ({ name }));
        return (s.rows ?? []).slice(0, n).map((r) => ({ ...r }));
      };
      c.close = (cb) => cb();
      return c;
    },
  };
}

function connector(f, opts = {}) {
  const c = createPgConnector({ poolFactory: (cfg) => { const p = f.factory(cfg); p.script = f.script; return p; }, cursorFactory: f.cursorFactory, ...opts });
  return c;
}
// le script du faux pool pour les curseurs est celui de la fabrique
const mk = (opts = {}) => { const f = fakeFactory(opts); f.script = opts.script ?? (() => ({ rows: [{ ok: 1 }] })); return f; };

test('pg : pool borné (max 3, min 0, idle 30 s), un pool par base, fermeture après inactivité puis recréation', async () => {
  const f = mk();
  const c = connector(f, { idleMs: 40 });
  assert.equal((await c.ping(T)).ok, true);
  await c.ping(T);
  assert.equal(f.made.length, 1);
  assert.equal(f.made[0].config.max, 3);
  assert.equal(f.made[0].config.min, 0);
  await c.ping({ ...T, database: 'app' });
  await c.ping({ ...T, host: 'pg2.lab' });
  assert.equal(f.made.length, 3);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(c.size, 0);
  assert.ok(f.made.every((p) => p.ended));
  await c.ping(T);
  assert.equal(f.made.length, 4);
  await c.close();
});

test('pg : le pool de production est configuré avec idleTimeoutMillis = 30000 par défaut', async () => {
  const f = mk();
  const c = connector(f);
  await c.ping(T);
  assert.equal(f.made[0].config.idleTimeoutMillis, 30_000);
  assert.equal(f.made[0].config.application_name, 'OlogicOS');
  await c.close();
});

test('pg : sémaphore par (hôte, port, compte) — jamais plus de 3 connexions simultanées, toutes bases confondues', async () => {
  const f = mk({ script: () => ({ rows: [{ ok: 1 }] }) });
  const c = connector(f);
  const slow = (db) => c.withPool({ ...T, database: db }, async ({ query }) => { await query('SELECT 1'); await new Promise((r) => setTimeout(r, 15)); });
  await Promise.all(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(slow));
  assert.ok(f.state.maxInflight <= 3, `maxInflight=${f.state.maxInflight}`);
  assert.equal(f.state.inflight, 0);
  await c.close();
});

test('pg : validation de la cible (hôte, port, compte, base, sslMode)', async () => {
  const c = connector(mk());
  assert.equal(await code(c.ping({ ...T, host: 'a b' })), 'INVALID_TARGET');
  assert.equal(await code(c.ping({ ...T, port: 70000 })), 'INVALID_TARGET');
  assert.equal(await code(c.ping({ ...T, username: '' })), 'INVALID_TARGET');
  assert.equal(await code(c.ping({ ...T, database: 'x"y' })), 'INVALID_TARGET');
  assert.equal(await code(c.ping({ ...T, sslMode: 'allow' })), 'INVALID_TARGET');
  assert.equal(await code(c.withPool(T, ({ query }) => query('   '))), 'INVALID_TARGET');
  assert.equal(await code(c.withPool(T, ({ query }) => query('SELECT 1', 'pas-un-tableau'))), 'INVALID_TARGET');
  await c.close();
});

test('pg : sslMode → configuration TLS du pool', async () => {
  const f = mk();
  const c = connector(f);
  for (const m of ['disable', 'require', 'verify-ca']) await c.ping({ ...T, sslMode: m });
  assert.equal(f.made[0].config.ssl, false);
  assert.deepEqual(f.made[1].config.ssl, { rejectUnauthorized: false });
  assert.equal(f.made[2].config.ssl.rejectUnauthorized, true);
  await c.close();
});

test('pg : sslMode prefer — repli en clair si le serveur ne parle pas TLS, mais pas sur une erreur d\'authentification', async () => {
  const f = mk();
  const configs = [];
  const c = createPgConnector({
    poolFactory: (cfg) => {
      configs.push(cfg);
      return { on() {}, end: async () => {}, connect: async () => { if (cfg.ssl) throw new Error('The server does not support SSL connections'); return { release() {}, query: (q) => (q.__cursor ? q : Promise.resolve({ rows: [], fields: [] })) }; } };
    },
    cursorFactory: f.cursorFactory,
  });
  assert.equal((await c.ping(T)).ok, true);
  assert.equal(configs.length, 2);
  assert.ok(configs[0].ssl); assert.equal(configs[1].ssl, false);
  await c.close();

  const auth = createPgConnector({ poolFactory: (cfg) => ({ on() {}, end: async () => {}, connect: async () => { throw Object.assign(new Error('password authentication failed for user "x"'), { code: '28P01' }); } }) });
  assert.equal(await code(auth.ping(T)), 'AUTH');
});

test('pg : un échec de connexion n\'est pas mis en cache et ne divulgue ni mot de passe ni message brut', async () => {
  let n = 0;
  const f = mk({ failConnect: () => { n++; return Object.assign(new Error('password authentication failed for user "ologicos_monitor" S3cret!pw'), { code: '28P01' }); } });
  const c = connector(f);
  const err = await c.ping(T).catch((e) => e);
  assert.equal(err.code, 'AUTH');
  assert.ok(!/S3cret|ologicos_monitor|password authentication/.test(err.message));
  await c.ping(T).catch(() => {});
  assert.equal(n, 2);
  assert.equal(c.size, 0);
});

test('pg : mapError — SQLSTATE et erreurs réseau → codes', () => {
  const m = (c, msg = 'x') => mapError(Object.assign(new Error(msg), { code: c })).code;
  assert.equal(m('28P01'), 'AUTH');
  assert.equal(m('28000'), 'AUTH');
  assert.equal(m('57014'), 'TIMEOUT');
  assert.equal(m('42501'), 'PERMISSION');
  assert.equal(m('3D000'), 'DB_UNAVAILABLE');
  assert.equal(m('40P01'), 'DEADLOCK');
  assert.equal(m('25006'), 'READ_ONLY');
  assert.equal(m('ECONNREFUSED'), 'CONNECT');
  assert.equal(m('ENOTFOUND'), 'CONNECT');
  assert.equal(m('DEPTH_ZERO_SELF_SIGNED_CERT'), 'TLS');
  assert.equal(m('XX000'), 'PG_ERROR');
  assert.equal(mapError(new Error('Connection terminated unexpectedly')).code, 'CONNECT');
});

test('pg : query — statement_timeout posé sur la session, valeurs paramétrées, lignes plafonnées', async () => {
  const f = mk({ script: (text) => (text.startsWith('SELECT set_config') ? { rows: [{}] } : { rows: [{ a: 1 }, { a: 2 }, { a: 3 }], fields: ['a'] }) });
  const c = connector(f);
  const r = await c.withPool(T, ({ query }) => query('SELECT a FROM t WHERE x = $1', ['v'], { maxRows: 2, timeoutMs: 4000 }));
  assert.deepEqual(r.rows, [{ a: 1 }, { a: 2 }]);
  assert.equal(r.truncated, true);
  assert.deepEqual(r.columns, ['a']);
  const log = f.made[0].log;
  assert.ok(log.some((l) => /set_config\('statement_timeout'/.test(l.text) && l.values[0] === '4000'));
  assert.ok(log.some((l) => l.text === 'SELECT a FROM t WHERE x = $1' && l.values[0] === 'v'));
  await c.close();
});

test('pg : readOnlyQuery — commandes séparées BEGIN READ ONLY → timeout local → requête seule → ROLLBACK → DISCARD ALL', async () => {
  const f = mk({ script: (text) => (/^(SELECT set_config|BEGIN|ROLLBACK|DISCARD)/.test(text) ? { rows: [{}] } : { rows: [{ v: 1 }], fields: ['v'] }) });
  const c = connector(f);
  const r = await c.withPool(T, ({ readOnlyQuery }) => readOnlyQuery('COMMIT; DROP TABLE x', { maxRows: 10, timeoutMs: 5000 }));
  assert.equal(r.rows.length, 1);
  const seq = f.made[0].log.map((l) => l.text);
  const i = seq.indexOf('BEGIN READ ONLY');
  assert.ok(i >= 0);
  assert.match(seq[i + 1], /set_config\('statement_timeout', \$1, true\)/);
  assert.equal(seq[i + 2], 'COMMIT; DROP TABLE x', 'texte utilisateur envoyé seul, jamais concaténé');
  assert.equal(seq[i + 3], 'ROLLBACK');
  assert.equal(seq[i + 4], 'DISCARD ALL');
  assert.ok(seq.every((t) => !/BEGIN READ ONLY\s*;/.test(t)), 'aucune concaténation avec BEGIN');
  await c.close();
});

test('pg : readOnlyQuery — ROLLBACK systématique, même si la requête échoue ; l\'erreur est un code', async () => {
  const f = mk({ script: (text) => {
    if (text === 'DROP TABLE x') return { error: Object.assign(new Error('cannot execute DROP TABLE in a read-only transaction'), { code: '25006' }) };
    return { rows: [{}] };
  } });
  const c = connector(f);
  const err = await c.withPool(T, ({ readOnlyQuery }) => readOnlyQuery('DROP TABLE x')).catch((e) => e);
  assert.equal(err.code, 'READ_ONLY');
  const seq = f.made[0].log.map((l) => l.text);
  assert.ok(seq.includes('ROLLBACK'));
  await c.close();
});

test('pg : readOnlyQuery — si le ROLLBACK/DISCARD échoue, la connexion est détruite et non réutilisée', async () => {
  const f = mk({ script: (text) => (text === 'DISCARD ALL' ? { error: new Error('boom') } : { rows: [{}] }) });
  const c = connector(f);
  const err = await c.withPool(T, ({ readOnlyQuery }) => readOnlyQuery('SELECT 1')).catch((e) => e);
  assert.equal(err.code, 'CONNECT');
  assert.equal(f.made[0].destroyed, 1);
  await c.close();
});

test('pg : readOnlyQuery — requête vide refusée, aucune connexion ouverte pour rien', async () => {
  const f = mk();
  const c = connector(f);
  assert.equal(await code(c.withPool(T, ({ readOnlyQuery }) => readOnlyQuery(''))), 'INVALID_TARGET');
  await c.close();
});

test('pg : les valeurs bytea et bigint sont rendues sûres pour JSON', async () => {
  const f = mk({ script: (text) => (text.startsWith('SELECT set_config') ? { rows: [{}] } : { rows: [{ b: Buffer.from('abc'), n: 12n }], fields: ['b', 'n'] }) });
  const c = connector(f);
  const r = await c.withPool(T, ({ query }) => query('SELECT 1', [], { maxRows: 5 }));
  assert.equal(r.rows[0].b, '\\x616263');
  assert.equal(r.rows[0].n, '12');
  assert.doesNotThrow(() => JSON.stringify(r));
  await c.close();
});

test('pg : utility — seules les commandes VACUUM (ANALYZE) / REINDEX TABLE sur deux identifiants quotés sont acceptées', async () => {
  const f = mk();
  const c = connector(f);
  await c.withPool(T, ({ utility }) => utility('VACUUM (ANALYZE) "public"."ev""ents;x"'));
  await c.withPool(T, ({ utility }) => utility('REINDEX TABLE "a"."b"'));
  const log = f.made[0].log.map((l) => l.text);
  assert.ok(log.includes('VACUUM (ANALYZE) "public"."ev""ents;x"')); assert.ok(log.includes('REINDEX TABLE "a"."b"'));
  for (const bad of ['VACUUM FULL "a"."b"', 'VACUUM (ANALYZE) "a"."b"; DROP TABLE x', 'VACUUM (ANALYZE) a.b', 'DROP TABLE "a"."b"', 'REINDEX DATABASE "a"."b"', 'VACUUM (ANALYZE) "a"."b" "c"', 'VACUUM (ANALYZE) "a"', '']) {
    const before = f.made[0].log.length;
    assert.equal(await code(c.withPool(T, ({ utility }) => utility(bad))), 'INVALID_TARGET', bad);
    assert.equal(f.made[0].log.length, before, `rien n'est envoyé : ${bad}`);
  }
  await c.close();
});

test('pg : query avec reset → DISCARD ALL ensuite ; si le reset échoue la connexion est détruite', async () => {
  const f = mk({ script: (text) => (text === 'DISCARD ALL' ? { rows: [{}] } : { rows: [{ a: 1 }], fields: ['a'] }) });
  const c = connector(f);
  await c.withPool(T, ({ query }) => query('UPDATE t SET a = 1', [], { reset: true }));
  assert.equal(f.made[0].log.at(-1).text, 'DISCARD ALL');
  await c.withPool(T, ({ query }) => query('SELECT 1', []));
  assert.equal(f.made[0].log.filter((l) => l.text === 'DISCARD ALL').length, 1, 'pas de reset sans demande');
  await c.close();
  const g = mk({ script: (text) => (text === 'DISCARD ALL' ? { error: new Error('boom') } : { rows: [{ a: 1 }], fields: ['a'] }) });
  const d = connector(g);
  assert.equal(await code(d.withPool(T, ({ query }) => query('UPDATE t SET a = 1', [], { reset: true }))), 'CONNECT');
  assert.equal(g.made[0].destroyed, 1);
  await d.close();
});

test('pg : la requête utilisateur part TOUJOURS par un curseur (protocole étendu = une seule instruction)', async () => {
  const f = mk();
  const made = [];
  const c = connector(f, { cursorFactory: (text, values) => { made.push(text); return f.cursorFactory(text, values); } });
  await c.withPool(T, async ({ query, readOnlyQuery }) => { await query('SELECT 1', []); await readOnlyQuery('COMMIT; DROP TABLE x'); await query('SELECT 3'); });
  assert.deepEqual(made, ['SELECT 1', 'COMMIT; DROP TABLE x', 'SELECT 3']);
  // et jamais en texte brut « simple » : aucun client.query(string) ne porte le texte utilisateur
  const raw = f.made[0].log.filter((l) => typeof l.text === 'string' && l.text === 'COMMIT; DROP TABLE x');
  assert.equal(raw.length, 1, 'une seule trace, celle du curseur');
  await c.close();
});

test('pg : budget de connexions OUVERTES par compte — les pools inactifs d\'autres bases sont fermés (≤ 3 sockets)', async () => {
  const f = mk();
  const c = connector(f, { idleMs: 60000 });
  let maxOpen = 0;
  const open = () => f.made.reduce((n, p) => n + p.total, 0);
  for (const db of ['a', 'b', 'c', 'd', 'e', 'f']) {
    await c.withPool({ ...T, database: db }, ({ query }) => query('SELECT 1'));
    maxOpen = Math.max(maxOpen, open());
  }
  assert.ok(maxOpen <= 3, `sockets ouverts max ${maxOpen}`);
  // une base évincée reste utilisable (pool rouvert)
  const r = await c.withPool({ ...T, database: 'a' }, ({ query }) => query('SELECT 1'));
  assert.ok(r);
  assert.ok(open() <= 3);
  await c.close();
});

test('pg : connexion morte (le curseur ne confirme jamais sa fermeture) — l\'erreur réelle sort sans attendre le chien de garde', async () => {
  const dead = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
  const f = mk({ script: (text) => (text === 'SELECT 1' ? { error: dead } : { rows: [{}] }) });
  const base = f.cursorFactory;
  f.cursorFactory = (...a) => Object.assign(base(...a), { close: () => {} });
  const c = connector(f);
  const started = Date.now();
  assert.notEqual(await code(c.withPool(T, ({ query }) => query('SELECT 1', [], { timeoutMs: 20_000 }))), 'TIMEOUT');
  assert.ok(Date.now() - started < 5000);
  assert.equal(f.made[0].destroyed, 1);
  await c.close();
});

test('pg : fermeture du curseur sans réponse après lecture — les lignes sont rendues, la connexion détruite', async () => {
  const f = mk();
  const base = f.cursorFactory;
  f.cursorFactory = (...a) => Object.assign(base(...a), { close: () => {} });
  const c = connector(f);
  const r = await c.withPool(T, ({ query }) => query('SELECT 1', [], { timeoutMs: 20_000 }));
  assert.equal(r.rows.length, 1);
  assert.equal(f.made[0].destroyed, 1);
  await c.close();
});
