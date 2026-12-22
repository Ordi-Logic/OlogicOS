// Extraction pour rapports : lecture seule stricte et aplatissement en dot-notation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId, Decimal128, Binary } from 'bson';
import { flatten, prepare, projectionOf, extract } from './report.js';

const opts = { limit: 100 };
const agg = (p) => prepare({ mode: 'aggregate', collection: 'ventes', aggregationPipeline: p }, opts);
const refused = [
  [{ $out: 'copie' }], [{ $merge: { into: 'copie' } }], [{ $match: {} }, { $out: 'x' }],
  [{ $facet: { a: [{ $out: 'x' }] } }], [{ $lookup: { from: 'a', as: 'b', pipeline: [{ $merge: 'x' }] } }],
  [{ $match: { $where: 'sleep(1000)' } }], [{ $addFields: { a: { $function: { body: 'x', args: [], lang: 'js' } } } }], [{ $currentOp: {} }],
];
for (const p of refused) test(`mongo : pipeline refusé — ${JSON.stringify(p)}`, () => assert.throws(() => agg(p)));
test('mongo : $where refusé dans un filtre, collections system.* refusées', () => {
  assert.throws(() => prepare({ mode: 'find', collection: 'ventes', filterJson: { $where: '1' } }, opts));
  assert.throws(() => prepare({ mode: 'find', collection: 'system.users' }, opts));
});
test('mongo : $limit imposé au pipeline, période ajoutée au filtre', () => {
  assert.deepEqual(agg([{ $match: { a: 1 } }]).pipeline, [{ $match: { a: 1 } }, { $limit: 101 }]);
  const q = prepare({ mode: 'find', collection: 'ventes', filterJson: { ok: true }, periodField: 'date' }, { ...opts, period: { from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' } });
  assert.deepEqual(q.filter, { $and: [{ ok: true }, { date: { $gte: new Date('2026-01-01T00:00:00Z'), $lte: new Date('2026-02-01T00:00:00Z') } }] });
  assert.throws(() => prepare({ mode: 'find', collection: 'v', periodField: '$where' }, { ...opts, period: { from: 'a', to: 'b' } }));
});
test('mongo : projection sans collision de chemins', () => {
  assert.deepEqual(projectionOf(['client.ville', 'client', 'total']), { client: 1, total: 1, _id: 0 });
  assert.deepEqual(projectionOf(['_id', 'a.b']), { _id: 1, 'a.b': 1 });
  assert.throws(() => projectionOf(['$where']));
});
test('mongo : aplatissement des sous-documents et normalisation BSON', () => {
  const id = new ObjectId();
  assert.deepEqual(flatten({ _id: id, client: { nom: 'Été', adresse: { ville: 'Québec' } }, total: Decimal128.fromString('12.50'), le: new Date('2026-03-04T00:00:00Z'), tags: ['a', 'b'], vide: {}, rien: null, blob: new Binary(Buffer.from('x')) }), {
    _id: id.toHexString(), 'client.nom': 'Été', 'client.adresse.ville': 'Québec', total: '12.50', le: '2026-03-04T00:00:00.000Z', tags: '["a","b"]', vide: '{}', rien: null, blob: '<binary>',
  });
});
test('mongo : extract plafonne les lignes et signale la troncature', async () => {
  const docs = [{ m: { cpu: 1 } }, { m: { cpu: 2 }, extra: 'x' }, { m: { cpu: 3 } }];
  const seen = [];
  const cursor = { limit(n) { seen.push(n); return this; }, async close() {}, async *[Symbol.asyncIterator]() { yield* docs; } };
  const db = { client: { db: () => ({ collection: () => ({ find: (filter, o) => { seen.push(o); return cursor; } }) }) } };
  const ctx = { connectors: { mongo: { withDb: (_t, fn) => fn(db) } } };
  const r = await extract(ctx, { connectionUri: 'mongodb://h' }, { database: 'shop', query: { mode: 'find', collection: 'ventes' }, maxRows: 2 });
  assert.deepEqual(r, { columns: ['m.cpu', 'extra'], rows: [{ 'm.cpu': 1 }, { 'm.cpu': 2, extra: 'x' }], truncated: true });
  assert.equal(seen[0].maxTimeMS, 15_000);
  assert.equal(seen[1], 3);
  await assert.rejects(extract(ctx, {}, { database: 'admin', query: { mode: 'find', collection: 'x' } }));
});
