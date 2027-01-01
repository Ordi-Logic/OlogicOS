import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch } from './launcher.js';

test('rechargement raté : un serveur est reconstruit à l\'essai suivant', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'olo-launch-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let builds = 0;
  const server = () => ({ listen: async () => {}, close: async () => {} });
  const handle = await launch({
    env: { OLOGICOS_DATA_DIR: dataDir, DATA_DIR: dataDir, MONGO_URI: 'mongodb://127.0.0.1:1', MASTER_ENCRYPTION_KEY: 'ab'.repeat(32), JWT_SECRET: 'j'.repeat(40) },
    log: {}, retryMs: 50, mongoAttempts: 1,
    buildServer: async () => server(),
    buildSetupServer: async () => { if (++builds === 2) throw new Error('échec simulé'); return server(); },
  });
  t.after(() => handle.close());
  await assert.rejects(handle.reload(), /échec simulé/);
  assert.equal(handle.app, null);
  for (let i = 0; i < 200 && !handle.app; i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(handle.app, 'aucun serveur à l\'écoute après le rechargement raté');
});
