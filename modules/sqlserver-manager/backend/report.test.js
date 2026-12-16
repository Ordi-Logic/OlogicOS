// Extraction pour rapports : SELECT/WITH seul, transaction toujours annulée, SQL généré entièrement paramétré.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkReportSql, buildSelect, extract } from './report.js';

const writes = [
  'INSERT INTO t VALUES (1)', 'update t set a = 1', 'DELETE FROM t', 'DROP TABLE t', 'TRUNCATE TABLE t', 'ALTER TABLE t ADD c int', 'GRANT SELECT ON t TO x', 'EXEC sp_who',
  'SELECT 1; DROP TABLE t', 'SELECT 1 DELETE FROM t', 'WITH d AS (SELECT 1 a) DELETE FROM t', 'SELECT * INTO copie FROM t', "SELECT * FROM OPENROWSET('x', 'y', 'z')",
  'SELECT NEXT VALUE FOR seq', '/* SELECT */ DROP TABLE t', 'SELECT 1 COMMIT', '',
];
for (const sql of writes) test(`mssql : refusé — ${JSON.stringify(sql)}`, () => assert.throws(() => checkReportSql(sql)));
test('mssql : SELECT / WITH acceptés', () => {
  assert.match(checkReportSql("SELECT [update] FROM t WHERE x = 'delete'"), /^SELECT/);
  assert.match(checkReportSql('WITH v AS (SELECT 1 AS a) SELECT a FROM v'), /^WITH/);
});

const known = new Set(['region', 'note', 'd', 'a]b']);
test('mssql : constructeur visuel — valeurs en @p, identifiants issus du catalogue et quotés', () => {
  const q = buildSelect({ schema: 'dbo', name: 'ventes', known, fields: ['region', 'a]b'], periodField: 'd', period: { from: '2026-01-01T00:00:00Z', to: '2026-01-31T00:00:00Z' },
    whereFilters: [{ field: 'region', op: 'gte', value: "x'; DROP TABLE t" }, { field: 'note', op: 'contains', value: '[5%' }] });
  assert.equal(q.text, "SELECT [region], [a]]b] FROM [dbo].[ventes] WHERE [region] >= @p0 AND CAST([note] AS NVARCHAR(4000)) LIKE @p1 ESCAPE '\\' AND [d] >= @p2 AND [d] <= @p3");
  assert.deepEqual(q.params, { p0: "x'; DROP TABLE t", p1: '%\\[5\\%%', p2: { type: 'datetime', value: new Date('2026-01-01T00:00:00Z') }, p3: { type: 'datetime', value: new Date('2026-01-31T00:00:00Z') } });
  assert.throws(() => buildSelect({ schema: 'dbo', name: 't', known, fields: ['nope'] }));
});
test('mssql : extract exécute en transaction annulée ; une requête refusée ne touche pas le serveur', async () => {
  const seen = [];
  const ctx = { connectors: { mssql: { withPool: (_t, fn) => fn({ query: async (text, params, opts) => {
    seen.push({ text, opts });
    return /sys\.databases|@name/.test(text) && !opts ? { rows: [{ name: 'shop', state: 0 }], columns: [] } : { columns: ['a'], rows: [{ a: 1 }], truncated: false };
  } }) } } };
  const r = await extract(ctx, { host: 'h', username: 'u', password: 'p' }, { database: 'shop', query: { mode: 'sql', sql: 'SELECT a FROM t' }, maxRows: 10 });
  assert.deepEqual(r.rows, [{ a: 1 }]);
  assert.deepEqual(seen.at(-1), { text: 'SET LOCK_TIMEOUT 5000; SET NOCOUNT ON;\nSELECT a FROM t', opts: { rollback: true, maxRows: 10, timeoutMs: 15_000 } });
  const before = seen.length;
  await assert.rejects(extract(ctx, {}, { database: 'shop', query: { mode: 'sql', sql: 'DROP TABLE t' } }));
  await assert.rejects(extract(ctx, {}, { database: 'master', query: { mode: 'sql', sql: 'SELECT 1' } }));
  assert.equal(seen.length, before);
});
