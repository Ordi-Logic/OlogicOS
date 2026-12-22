// web-server : filtre `where` (DSL), constructeur de requêtes, injection impossible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWhere, compileSql, compileMongo, inspectWhere, pinsColumn, DslError } from '../../../modules-homelab/web-server/backend/where-dsl.js';
import { buildSelect, buildWrite, findTable } from '../../../modules-homelab/web-server/backend/query-builder.js';

const table = { name: 'orders', columns: ['id', 'status', 'total', 'name'], key: 'id' };
const res = (m) => (n) => m[n];
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test('where : parse et compile en SQL paramétré (3 dialectes)', () => {
  const ast = parseWhere("status = :q.status AND (total >= 10 OR name LIKE 'a%') AND id IN (1, 2) AND name IS NOT NULL");
  assert.deepEqual(inspectWhere(ast), { cols: ['status', 'total', 'name', 'id'], params: ['q.status'] });
  const ok = () => true;
  const pg = compileSql(ast, { engine: 'postgres', colOk: ok, resolve: res({ 'q.status': 'open' }) });
  assert.equal(pg.text, '((("status" = $1 AND ("total" >= $2 OR "name" LIKE $3)) AND "id" IN ($4, $5)) AND "name" IS NOT NULL)');
  assert.deepEqual(pg.values, ['open', 10, 'a%', 1, 2]);
  const my = compileSql(ast, { engine: 'mysql', colOk: ok, resolve: res({ 'q.status': 'x' }) });
  assert.ok(my.text.includes('`status` = ?') && !my.text.includes('$'));
  const ms = compileSql(ast, { engine: 'mssql', colOk: ok, resolve: res({ 'q.status': 'x' }) });
  assert.ok(ms.text.includes('[status] = @p1'));
});

test('where : injection et syntaxe dangereuse refusées', () => {
  for (const bad of ["status = 'a' OR 1=1 --", 'status = 1; DROP TABLE x', "status = (SELECT 1)", 'status = $where', "a.b = 1", 'status = 1 UNION SELECT 1', '`x` = 1', ':q.a = 1', 'status = :cookie.x']) {
    assert.equal(code(() => parseWhere(bad)), 'WHERE_INVALID', bad);
  }
  // l'apostrophe d'une valeur reste une valeur
  const ast = parseWhere("name = ':q.x'' OR 1=1'");
  const c = compileSql(ast, { engine: 'postgres', colOk: () => true, resolve: res({}) });
  assert.equal(c.text, '"name" = $1');
  assert.deepEqual(c.values, [":q.x' OR 1=1"]);
});

test('where : colonne hors liste, paramètre manquant, trop long', () => {
  const ast = parseWhere('secret = :q.a');
  assert.equal(code(() => compileSql(ast, { engine: 'postgres', colOk: (c) => table.columns.includes(c), resolve: res({ 'q.a': '1' }) })), 'COLUMN_FORBIDDEN');
  assert.equal(code(() => compileSql(parseWhere('id = :q.a'), { engine: 'postgres', colOk: () => true, resolve: res({}) })), 'PARAM_MISSING');
  assert.equal(code(() => compileSql(parseWhere('id = :q.a'), { engine: 'postgres', colOk: () => true, resolve: res({ 'q.a': 'x'.repeat(500) }) })), 'PARAM_INVALID');
  assert.equal(code(() => parseWhere('id = 1 AND '.repeat(60) + 'id = 2')), 'WHERE_INVALID');
});

test('where : MongoDB, jamais d\'opérateur fourni par l\'utilisateur', () => {
  const f = compileMongo(parseWhere("status = :q.s AND total > :q.t AND name LIKE 'a_c%'"), { colOk: () => true, resolve: res({ 'q.s': '5', 'q.t': '10' }) });
  assert.deepEqual(f.$and[0].$and[0], { status: { $in: ['5', 5] } });
  assert.deepEqual(f.$and[0].$and[1], { total: { $gt: 10 } });
  assert.equal(f.$and[1].name.$regex, '^a.c.*$');
  const g = compileMongo(parseWhere('status = :q.s'), { colOk: () => true, resolve: res({ 'q.s': '{"$ne":null}' }) });
  assert.deepEqual(g, { status: { $in: ['{"$ne":null}'] } });
  assert.equal(code(() => parseWhere('$where = 1')), 'WHERE_INVALID');
});

test('pinsColumn : UPDATE/DELETE doivent épingler la clé', () => {
  assert.equal(pinsColumn(parseWhere('id = :path.id'), 'id'), true);
  assert.equal(pinsColumn(parseWhere('id = :path.id AND status = 1'), 'id'), true);
  assert.equal(pinsColumn(parseWhere('id = :path.id OR status = 1'), 'id'), false);
  assert.equal(pinsColumn(parseWhere('id > 1'), 'id'), false);
  assert.equal(pinsColumn(parseWhere('NOT id = 1'), 'id'), false);
});

test('buildSelect : offset 100 + limit 20 (enregistrements 100 à 119), dialectes', () => {
  const o = { table, where: 'status = :q.s', order: '-total', offset: 100, limit: 20, resolve: res({ 'q.s': 'open' }) };
  const pg = buildSelect({ engine: 'postgres', ...o });
  assert.equal(pg.text, 'SELECT "id", "status", "total", "name" FROM "orders" WHERE "status" = $1 ORDER BY "total" DESC LIMIT 20 OFFSET 100');
  assert.deepEqual(pg.values, ['open']);
  assert.ok(buildSelect({ engine: 'mysql', ...o }).text.endsWith('LIMIT 20 OFFSET 100'));
  const ms = buildSelect({ engine: 'mssql', ...o });
  assert.ok(ms.text.endsWith('ORDER BY [total] DESC OFFSET 100 ROWS FETCH NEXT 20 ROWS ONLY'));
  assert.deepEqual(ms.values, { p1: 'open' });
  const mg = buildSelect({ engine: 'mongodb', ...o });
  assert.equal(mg.skip, 100); assert.equal(mg.limit, 20); assert.deepEqual(mg.sort, { total: -1 });
  // tri stable par défaut = clé ; SQL Server exige un ORDER BY
  assert.ok(buildSelect({ engine: 'mssql', table: { name: 'orders', columns: ['a', 'b'] } }).text.includes('ORDER BY [a] OFFSET 0 ROWS'));
  assert.ok(buildSelect({ engine: 'postgres', table, offset: 5 }).text.includes('ORDER BY "id"'));
});

test('buildSelect : plafonds, colonnes et tables hors liste', () => {
  assert.equal(code(() => buildSelect({ engine: 'postgres', table, limit: 5000, maxRows: 100 })), 'PARAM_INVALID');
  assert.equal(code(() => buildSelect({ engine: 'postgres', table, offset: 100001 })), 'PARAM_INVALID');
  assert.equal(code(() => buildSelect({ engine: 'postgres', table, offset: '1; DROP' })), 'PARAM_INVALID');
  assert.equal(code(() => buildSelect({ engine: 'postgres', table, fields: 'id,password' })), 'COLUMN_FORBIDDEN');
  assert.equal(code(() => buildSelect({ engine: 'postgres', table, order: 'id;DROP' })), 'COLUMN_FORBIDDEN');
  assert.equal(code(() => findTable([table], 'users')), 'TABLE_FORBIDDEN');
  assert.equal(code(() => findTable([table], 'orders"; --')), 'TABLE_FORBIDDEN');
  assert.equal(findTable([table], 'orders'), table);
  assert.equal(buildSelect({ engine: 'postgres', table, one: true, limit: 50 }).text.includes('LIMIT 1'), true);
});

test('buildWrite : INSERT/UPDATE/DELETE paramétrés, champs bornés', () => {
  const ins = buildWrite({ engine: 'postgres', op: 'insert', table, data: { status: 'new', total: 3 }, writable: ['status', 'total'] });
  assert.equal(ins.text, 'INSERT INTO "orders" ("status", "total") VALUES ($1, $2) RETURNING "id", "status", "total", "name"');
  const up = buildWrite({ engine: 'postgres', op: 'update', table, data: { status: 'x' }, where: 'id = :path.id', resolve: res({ 'path.id': '7' }) });
  assert.equal(up.text, 'UPDATE "orders" SET "status" = $1 WHERE "id" = $2 RETURNING "id", "status", "total", "name"');
  assert.deepEqual(up.values, ['x', '7']);
  assert.ok(buildWrite({ engine: 'mysql', op: 'delete', table, where: 'id = :path.id', resolve: res({ 'path.id': '1' }) }).text.endsWith('LIMIT 1'));
  assert.ok(buildWrite({ engine: 'mssql', op: 'delete', table, where: 'id = :path.id', resolve: res({ 'path.id': '1' }) }).text.startsWith('DELETE TOP (1)'));
  assert.equal(code(() => buildWrite({ engine: 'postgres', op: 'insert', table, data: { password: 'x' } })), 'BODY_INVALID');
  assert.equal(code(() => buildWrite({ engine: 'postgres', op: 'insert', table, data: { status: { $ne: 1 } } })), 'BODY_INVALID');
  assert.equal(code(() => buildWrite({ engine: 'postgres', op: 'update', table, data: { status: 'x' } })), 'WHERE_INVALID');
  assert.equal(code(() => buildWrite({ engine: 'postgres', op: 'insert', table, data: { total: 1 }, writable: ['status'] })), 'BODY_INVALID');
  assert.equal(buildWrite({ engine: 'mongodb', op: 'delete', table, where: 'id = :path.id', resolve: res({ 'path.id': '1' }) }).op, 'deleteOne');
});

test('DslError exporté', () => { assert.ok(new DslError('X') instanceof Error); });
