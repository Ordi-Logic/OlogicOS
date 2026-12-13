import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from './server.js';

test('GET /api/health répond ok (sans DB)', async () => {
  const app = await buildServer({ withDb: false });
  const res = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().status, 'ok');
  await app.close();
});
