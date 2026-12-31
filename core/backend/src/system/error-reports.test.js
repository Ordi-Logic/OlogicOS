import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createErrorReporter, stackFrames } from './error-reports.js';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';

const SECRET = 'S3cret-Pa55';

test('cadres de pile : ni message, ni origine, ni requête d’URL', () => {
  const chrome = stackFrames(`Error: mot de passe ${SECRET}\n    at f (https://lan.example:3000/assets/a.js?token=${SECRET}:10:5)\n    at https://lan.example/assets/b.js:1:2`);
  assert.deepEqual(chrome, ['at f (/assets/a.js:10:5)', 'at /assets/b.js:1:2']);
  assert.deepEqual(stackFrames(`g@https://lan.example/assets/c.js:3:4\n${SECRET}`), ['g@/assets/c.js:3:4']);
  assert.deepEqual(stackFrames(`Error: ${SECRET}`), []);
});

test('anti-rafale : une entrée par empreinte et par heure, comptée ; plafond ; jamais de rejet', async () => {
  const rows = []; let t = 0;
  const repo = { insert: async (e) => { rows.push(e); }, count: async (id, n) => { rows.find((r) => r.id === id).payload.count = n; } };
  const report = createErrorReporter({ repo, now: () => t, maxPerWindow: 2 });
  const boom = { source: 'http', name: 'TypeError', stack: '    at a (/x.js:1:1)' };
  await Promise.all([report(boom), report(boom), report(boom)]);
  assert.equal(rows.length, 1); assert.equal(rows[0].payload.count, 3); assert.equal(rows[0].severity, 'error');
  await report({ ...boom, name: 'RangeError' });
  await report({ ...boom, name: 'SyntaxError' });
  assert.equal(rows.length, 2, 'plafond atteint');
  t = 3_600_000; await report(boom);
  assert.equal(rows.length, 3);
  await createErrorReporter({ repo: { insert: async () => { throw new Error('base indisponible'); } } })(boom);
});

test('API : signalement ouvert au viewer, erreurs 500 captées, lecture réservée aux administrateurs', async (t) => {
  const repos = memoryRepos();
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', SCHEDULER_ENABLED: 'false' });
  for (const role of ['admin', 'viewer']) await repos.users.create({ email: `${role}@t.local`, role, passwordHash: await hashPassword('motdepasse-1234'), allowedModules: '*' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: '07'.repeat(32) }) });
  app.get('/api/boom/:id', async () => { throw new TypeError(`échec ${SECRET}`); });
  app.get('/api/refus', async () => { throw Object.assign(new Error('introuvable'), { statusCode: 404 }); });
  t.after(() => app.close());
  const login = async (role) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${role}@t.local`, password: 'motdepasse-1234' } })).json().accessToken}` });
  const [admin, viewer] = [await login('admin'), await login('viewer')];

  assert.equal((await app.inject({ method: 'POST', url: '/api/client-errors', payload: { name: 'Error' } })).statusCode, 401);
  const ui = await app.inject({ method: 'POST', url: '/api/client-errors', headers: viewer, payload: { name: 'TypeError', kind: 'render', moduleId: 'ping-monitor', stack: '    at W (https://h/assets/w.js:2:3)' } });
  assert.equal(ui.statusCode, 204, ui.body);
  assert.equal((await app.inject({ method: 'POST', url: '/api/client-errors', headers: viewer, payload: { name: 'E', message: SECRET } })).statusCode, 204, 'champ inconnu retiré');
  assert.equal((await app.inject({ url: `/api/boom/${SECRET}`, headers: admin })).statusCode, 500);
  assert.equal((await app.inject({ url: '/api/refus', headers: admin })).statusCode, 404);
  await new Promise((r) => setImmediate(r));

  const stored = JSON.stringify(repos.events._all);
  assert.ok(!stored.includes(SECRET), stored);
  const list = async (headers) => (await app.inject({ url: '/api/events', headers })).json();
  const seen = await list(admin);
  assert.deepEqual(seen.map((e) => e.type).sort(), ['core.error.http', 'core.error.ui', 'core.error.ui']);
  assert.equal(seen.find((e) => e.type === 'core.error.http').payload.where, 'GET /api/boom/:id');
  assert.deepEqual(await list(viewer), []);
  const id = repos.events._all[0]._id;
  assert.equal((await app.inject({ method: 'POST', url: `/api/events/${id}/ack`, headers: viewer })).statusCode, 403);
});
