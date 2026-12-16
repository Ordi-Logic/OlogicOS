// Une exception inattendue ne renvoie jamais son message au client ; les erreurs HTTP voulues restent lisibles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';

test('500 inattendu : code générique ; erreur avec statusCode : message conservé', async () => {
  const app = await buildServer({ withDb: false, config: loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' }) });
  app.get('/boom', async () => { throw new Error('connexion à mongodb://admin:hunter2@10.0.0.5 refusée'); });
  app.get('/known', async () => { throw Object.assign(new Error('déjà en cours'), { statusCode: 409 }); });
  app.get('/upstream', async () => { throw Object.assign(new Error('HOST_KEY'), { statusCode: 502 }); });
  const boom = await app.inject({ url: '/boom' });
  assert.equal(boom.statusCode, 500);
  assert.deepEqual(boom.json(), { statusCode: 500, error: 'Internal Server Error', message: 'INTERNAL_ERROR' });
  assert.deepEqual([(await app.inject({ url: '/known' })).json().message, (await app.inject({ url: '/upstream' })).json().message], ['déjà en cours', 'HOST_KEY']);
  await app.close();
});
