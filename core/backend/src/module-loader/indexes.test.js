import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureCollectionIndexes } from './indexes.js';

function fakeDb({ ttlConflict = false } = {}) {
  const calls = [];
  return {
    calls,
    collection: (name) => ({
      createIndex: async (spec, opts) => {
        calls.push({ name, spec, opts });
        if (ttlConflict && opts.expireAfterSeconds && !calls.some((c) => c.retried)) { calls.push({ retried: true }); throw Object.assign(new Error('conflict'), { code: 85 }); }
        return opts.name;
      },
    }),
    command: async (cmd) => { calls.push({ cmd }); },
  };
}
const log = { warn() {} };

test('index composé (instanceId, ts) + TTL sur mod_<id>_<collection>', async () => {
  const db = fakeDb();
  await ensureCollectionIndexes(db, { id: 'proxmox-ve', collections: [{ name: 'samples', timeField: 'ts', ttlDays: 7 }] }, { log });
  assert.deepEqual(db.calls[0], { name: 'mod_proxmox_ve_samples', spec: { instanceId: 1, ts: -1 }, opts: { name: 'instanceId_1_ts_-1' } });
  assert.deepEqual(db.calls[1].spec, { ts: 1 });
  assert.equal(db.calls[1].opts.expireAfterSeconds, 7 * 86400);
});

test('TTL déjà présent avec une autre durée : collMod ; pas de collections : rien', async () => {
  const db = fakeDb({ ttlConflict: true });
  await ensureCollectionIndexes(db, { id: 'm', collections: [{ name: 'samples' }] }, { defaultTtlDays: 3, log });
  assert.deepEqual(db.calls.find((c) => c.cmd).cmd, { collMod: 'mod_m_samples', index: { name: 'ts_ttl', expireAfterSeconds: 3 * 86400 } });
  const empty = fakeDb();
  await ensureCollectionIndexes(empty, { id: 'm' }, { log });
  await ensureCollectionIndexes(null, { id: 'm', collections: [{ name: 'x' }] }, { log });
  assert.equal(empty.calls.length, 0);
});

test('une erreur Mongo n\'est jamais fatale', async () => {
  const db = { collection: () => ({ createIndex: async () => { throw new Error('boom'); } }) };
  await ensureCollectionIndexes(db, { id: 'm', collections: [{ name: 'samples' }] }, { log });
});
