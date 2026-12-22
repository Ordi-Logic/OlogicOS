// Extraction pour rapports : lecture seule stricte et SQL généré entièrement paramétré.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkReportSql, buildSelect, extract } from './report.js';

const writes = [
  'INSERT INTO t VALUES (1)', 'update t set a = 1', 'DELETE FROM t', 'DROP TABLE t', 'TRUNCATE t', 'ALTER TABLE t ADD c int', 'GRANT ALL ON t TO x', 'EXECUTE p',
  'SELECT 1; DROP TABLE t', 'SELECT 1 /* ; */; DELETE FROM t', 'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d', 'SELECT * INTO copie FROM t',
  '-- SELECT\nDROP TABLE t', "SELECT nextval('s')", "SELECT set_config('transaction_read_only', 'off', true)", 'EXPLAIN ANALYZE SELECT 1', 'SHOW all', 'VALUES (1)', 'TABLE t', '(SELECT 1)', '',
];
for (const sql of writes) test(`pg : refusé — ${JSON.stringify(sql)}`, () => assert.throws(() => checkReportSql(sql)));
test('pg : SELECT et WITH acceptés, mots interdits tolérés dans un littéral', () => {
  assert.match(checkReportSql("SELECT region FROM ventes WHERE note = 'drop table';"), /^SELECT region/);
  assert.match(checkReportSql('WITH v AS (SELECT 1 AS a) SELECT a FROM v'), /^WITH/);
});

const known = new Set(['region', 'total', 'note', 'd', 'a"b']);
test('pg : constructeur visuel — valeurs en $n, identifiants issus du catalogue et quotés', () => {
  const q = buildSelect({ schema: 'public', name: 'ventes', known, fields: ['region', 'a"b'], periodField: 'd', period: { from: 'F', to: 'T' },
    whereFilters: [{ field: 'region', op: 'eq', value: "x'; DROP TABLE t; --" }, { field: 'note', op: 'contains', value: '50%_' }, { field: 'total', op: 'notNull' }] });
  assert.equal(q.text, 'SELECT "region", "a""b" FROM "public"."ventes" WHERE "region" = $1 AND CAST("note" AS text) ILIKE $2 AND "total" IS NOT NULL AND "d" >= $3 AND "d" <= $4');
  assert.deepEqual(q.values, ["x'; DROP TABLE t; --", '%50\\%\\_%', 'F', 'T']);
});
test('pg : constructeur visuel — colonne inconnue ou opérateur inconnu refusés', () => {
  assert.throws(() => buildSelect({ schema: 'public', name: 't', known, fields: ['1; DROP TABLE t'] }));
  assert.throws(() => buildSelect({ schema: 'public', name: 't', known, whereFilters: [{ field: 'region', op: 'raw', value: '1' }] }));
  assert.throws(() => buildSelect({ schema: 'public', name: 't', known, periodField: 'nope', period: { from: 'a', to: 'b' } }));
});
test('pg : extract passe par readOnlyQuery avec délai 15 s et plafond', async () => {
  const seen = [];
  const ctx = { connectors: { pg: { withPool: (target, fn) => fn({ readOnlyQuery: async (text, opts) => { seen.push({ text, opts, database: target.database }); return { columns: ['a', 'd'], rows: [{ a: 1, d: new Date('2026-01-02T03:04:05Z') }], truncated: false }; } }) } } };
  const r = await extract(ctx, { host: 'h', username: 'u', password: 'p' }, { database: 'ventes', query: { mode: 'sql', sql: 'SELECT 1' }, maxRows: 999_999 });
  assert.deepEqual(r, { columns: ['a', 'd'], rows: [{ a: 1, d: '2026-01-02T03:04:05.000Z' }], truncated: false });
  assert.deepEqual(seen, [{ text: 'SELECT 1', opts: { values: [], maxRows: 10_000, timeoutMs: 15_000 }, database: 'ventes' }]);
  await assert.rejects(extract(ctx, {}, { database: 'template1', query: { mode: 'sql', sql: 'SELECT 1' } }));
  assert.equal(seen.length, 1);
});
