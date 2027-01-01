import test from 'node:test';
import assert from 'node:assert/strict';
import { createWriteBuffer } from './write-buffer.js';
import { createScopedDb } from './scoped-db.js';

const fakeCol = (name) => ({ collectionName: name, batches: [], singles: [],
  insertMany: async function (d) { this.batches.push(d); }, insertOne: async function (d) { this.singles.push(d); },
  find() { return { toArray: async () => this.batches.flat() }; } });

test('flush à 50 documents', async () => {
  const col = fakeCol('c'); const b = createWriteBuffer({ flushMs: 10_000, maxDocs: 50 });
  for (let i = 0; i < 120; i++) b.add(col, { i });
  await b.flushAll();
  assert.deepEqual(col.batches.map((x) => x.length), [50, 50, 20]);
});

test('flush à l\'échéance et à l\'arrêt', async () => {
  const col = fakeCol('c'); const b = createWriteBuffer({ flushMs: 20 });
  b.add(col, { a: 1 });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(col.batches.length, 1);
  b.add(col, { a: 2 }); await b.stop();
  assert.equal(col.batches.length, 2);
  await b.add(col, { a: 3 }); assert.equal(col.singles.length, 1); // arrêté : écriture directe
});

test('une erreur de flush ne propage pas et ne fuit pas le contenu', async () => {
  const logs = []; const col = { collectionName: 'c', insertMany: async () => { throw Object.assign(new Error('secret'), { code: 11000 }); } };
  const b = createWriteBuffer({ log: { warn: (...a) => logs.push(JSON.stringify(a)) } });
  b.add(col, { pwd: 'x' }); await b.flushAll();
  assert.ok(!logs.join().includes('secret') && !logs.join().includes('pwd'));
  assert.equal(b.pending(), 0);
});

test('scoped-db : insertOne groupé pour une collection déclarée, lecture après flush', async () => {
  const col = fakeCol('mod_m_samples');
  const db = { collection: () => col };
  const b = createWriteBuffer({ flushMs: 10_000 });
  const sdb = createScopedDb(db, 'm', { buffer: b, buffered: new Set(['samples']) }).forInstance('i1').collection('samples');
  const r = await sdb.insertOne({ v: 1 });
  assert.ok(r.insertedId); assert.equal(col.batches.length, 0);
  const rows = await sdb.find({}).toArray();
  assert.equal(rows.length, 1); assert.equal(rows[0].instanceId, 'i1');
  const other = createScopedDb(db, 'm', { buffer: b, buffered: new Set() }).forInstance('i1').collection('samples');
  await other.insertOne({ v: 2 }); assert.equal(col.singles.length, 1); // non déclarée : synchrone
});

test('base bloquée : les documents en attente sont plafonnés, puis l\'écriture reprend', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const col = { collectionName: 'c', total: 0, insertMany: async function (d) { await gate; this.total += d.length; } };
  const logs = [];
  const b = createWriteBuffer({ flushMs: 10_000, maxDocs: 10, maxQueued: 30, log: { warn: (o) => logs.push(o) } });
  for (let i = 0; i < 100; i++) b.add(col, { i });
  release(); await b.flushAll();
  assert.equal(col.total, 30);
  assert.equal(logs.length, 1, 'un seul avertissement par épisode');
  for (let i = 0; i < 10; i++) b.add(col, { i });
  await b.flushAll();
  assert.equal(col.total, 40);
});
