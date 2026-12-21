import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { runBackup, checkDir } from './backup.js';

const mkCtx = ({ writeFails = false } = {}) => {
  const calls = { removed: [], closed: 0, written: null, mkdir: [] };
  const h = {
    mkdir: async (d) => { calls.mkdir.push(d); },
    write: async (p, stream) => { calls.written = p; for await (const _ of stream) { /* consomme */ } if (writeFails) throw new Error('x'); },
    remove: async (p) => { calls.removed.push(p); },
    close: async () => { calls.closed++; },
  };
  return { calls, ctx: { storage: { list: async () => [{ ref: 'file-manager:1', name: 'NAS' }], open: async () => h }, signal: undefined } };
};
const okDump = async () => ({ stream: Readable.from([Buffer.from('abc')]), filename: 'db-2026.sql.gz', done: Promise.resolve({ bytes: 3 }) });
const caller = { role: 'admin', ai: true };

test('checkDir refuse les chemins relatifs et ..', () => {
  assert.equal(checkDir('/a/b/'), '/a/b');
  assert.throws(() => checkDir('a'));
  assert.throws(() => checkDir('/a/../b'));
});

test('succès : écrit dans le dépôt par nom et dossier par défaut', async () => {
  const { ctx, calls } = mkCtx();
  const r = await runBackup(ctx, { config: { backupStorage: 'NAS', backupPath: '/bk' } }, { database: 'db' }, caller, { dump: okDump });
  assert.deepEqual([r.storage, r.path, r.bytes], ['file-manager:1', '/bk/db-2026.sql.gz', 3]);
  assert.equal(calls.closed, 1);
});

test('sans dépôt : NO_STORAGE', async () => {
  const { ctx } = mkCtx();
  await assert.rejects(runBackup(ctx, { config: {} }, { database: 'db' }, caller, { dump: okDump }), { code: 'NO_STORAGE' });
});

test('échec du dump : le code du processus prime et le fichier partiel est supprimé', async () => {
  const { ctx, calls } = mkCtx();
  const bad = async () => ({ stream: Readable.from([Buffer.from('a')]), filename: 'f.sql.gz', done: Promise.reject(Object.assign(new Error('e'), { code: 'TOO_LARGE' })) });
  await assert.rejects(runBackup(ctx, { config: {} }, { database: 'db', storage: 'file-manager:1' }, caller, { dump: bad }), { code: 'TOO_LARGE' });
  assert.deepEqual(calls.removed, ['/f.sql.gz']);
  assert.equal(calls.closed, 1);
});
