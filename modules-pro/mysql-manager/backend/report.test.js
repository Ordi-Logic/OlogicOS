// Extraction pour rapports : lecture seule stricte et SQL généré entièrement paramétré.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkReportSql, buildSelect, extract } from './report.js';

const writes = [
  'INSERT INTO t VALUES (1)', 'REPLACE INTO t VALUES (1)', 'update t set a = 1', 'DELETE FROM t', 'DROP TABLE t', 'TRUNCATE t', 'ALTER TABLE t ADD c int', 'GRANT ALL ON t TO x',
  'SELECT 1; DROP TABLE t', 'SELECT 1 /*! ; DROP TABLE t */', "SELECT * FROM t INTO OUTFILE '/tmp/x'", 'SELECT * FROM t FOR UPDATE', '# SELECT\nDROP TABLE t', 'SELECT SLEEP(10)', 'SHOW TABLES', 'DESCRIBE t', '',
];
for (const sql of writes) test(`mysql : refusé — ${JSON.stringify(sql)}`, () => assert.throws(() => checkReportSql(sql)));
test('mysql : SELECT / WITH acceptés, y compris la fonction INSERT()', () => {
  assert.match(checkReportSql("SELECT INSERT(nom, 1, 2, 'x') FROM t"), /^SELECT/);
  assert.match(checkReportSql('WITH v AS (SELECT 1 AS a) SELECT a FROM v'), /^WITH/);
});

const known = new Set(['region', 'note', 'd', 'a`b']);
test('mysql : constructeur visuel — valeurs en ?, identifiants issus du catalogue et quotés', () => {
  const q = buildSelect({ database: 'shop', name: 'ventes', known, fields: ['region', 'a`b'], periodField: 'd', period: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-31T12:30:00.000Z' },
    whereFilters: [{ field: 'region', op: 'ne', value: "x' OR 1=1" }, { field: 'note', op: 'contains', value: '5%' }] });
  assert.equal(q.text, 'SELECT `region`, `a``b` FROM `shop`.`ventes` WHERE `region` <> ? AND CAST(`note` AS CHAR) LIKE ? AND `d` >= ? AND `d` <= ?');
  assert.deepEqual(q.values, ["x' OR 1=1", '%5\\%%', '2026-01-01 00:00:00', '2026-01-31 12:30:00']);
  assert.throws(() => buildSelect({ database: 'shop', name: 't', known, fields: ['nope'] }));
});
test('mysql : extract passe par userQuery en lecture seule', async () => {
  const seen = [];
  const ctx = { connectors: { mysql: { withPool: (_t, fn) => fn({ userQuery: async (text, opts) => { seen.push({ text, opts }); return { columns: ['a'], rows: [{ a: '12.50' }], truncated: true }; } }) } } };
  const r = await extract(ctx, { host: 'h', username: 'u', password: 'p' }, { database: 'shop', query: { mode: 'sql', sql: 'SELECT a FROM t' }, maxRows: 1 });
  assert.deepEqual(r, { columns: ['a'], rows: [{ a: '12.50' }], truncated: true });
  assert.deepEqual(seen, [{ text: 'SELECT a FROM t', opts: { readOnly: true, values: [], maxRows: 1, timeoutMs: 15_000, database: 'shop' } }]);
});
