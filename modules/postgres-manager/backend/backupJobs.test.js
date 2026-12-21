import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackupJobs, summary } from './backupJobs.js';

const ctx = { logger: {} }; // pas de ctx.db : l'historique est simplement indisponible
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('job terminé : résultat, audit onDone et état consultable', async () => {
  const jobs = createBackupJobs(); const audited = [];
  const { view, done } = jobs.start(ctx, { instanceId: 'i1', database: 'db', run: async () => ({ storage: 's', path: '/x.gz', bytes: 5, durationMs: 1 }), onDone: (v) => audited.push(v.status) });
  assert.equal(view.status, 'queued');
  const v = await jobs.waitFor(view.id, done, 1000);
  assert.deepEqual([v.status, v.path, v.bytes], ['done', '/x.gz', 5]);
  assert.deepEqual(audited, ['done']);
  assert.equal((await jobs.get(ctx, 'i1', view.id)).status, 'done');
  assert.equal(await jobs.get(ctx, 'autre', view.id), null, 'instance étrangère : introuvable');
});

test('sauvegarde longue : waitFor rend l\'état running puis la fin reste suivie', async () => {
  const jobs = createBackupJobs();
  const { view, done } = jobs.start(ctx, { instanceId: 'i1', database: 'db', run: async () => { await wait(60); return { path: '/y' }; } });
  assert.equal((await jobs.waitFor(view.id, done, 10)).status, 'running');
  assert.equal((await done).status, 'done');
});

test('échec : code seul, pas de message ; doublon actif : BUSY', async () => {
  const jobs = createBackupJobs();
  const a = jobs.start(ctx, { instanceId: 'i1', database: 'db', run: async () => { await wait(30); throw Object.assign(new Error('secret-host'), { code: 'TIMEOUT' }); } });
  assert.throws(() => jobs.start(ctx, { instanceId: 'i1', database: 'db', run: async () => ({}) }), { code: 'BUSY' });
  jobs.start(ctx, { instanceId: 'i1', database: 'autre', run: async () => ({}) }); // autre base : autorisée
  const v = await a.done;
  assert.deepEqual([v.status, v.error], ['failed', 'TIMEOUT']);
  assert.ok(!JSON.stringify(summary(v)).includes('secret-host'));
});

test('le job reçoit un signal propre, pas celui de la requête MCP', async () => {
  const jobs = createBackupJobs(); const reqAc = new AbortController();
  const { done } = jobs.start({ ...ctx, signal: reqAc.signal }, { instanceId: 'i1', database: 'db', run: async (c) => { await wait(10); return { path: String(c.signal.aborted) }; } });
  reqAc.abort();
  assert.equal((await done).path, 'false');
});
