import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';

const manifest = (extra) => ({
  id: 'pk-mod', version: '1.0.0', apiVersion: 1, category: 'test', name: 'pk-mod',
  instanceConfig: { schema: [{ key: 'name2', type: 'string' }] },
  mcp: { tools: [
    { name: 'pk_mod_ping', description: 'd', handler: 'ping', readOnly: true, inputSchema: { type: 'object', properties: {} } },
    { name: 'pk_mod_reboot', description: 'd', handler: 'reboot', destructive: true, inputSchema: { type: 'object', properties: {} } },
  ] },
  ui: { pocket: { quickActions: [{ id: 'ping', tool: 'pk_mod_ping', label: 'a' }, { id: 'reboot', tool: 'pk_mod_reboot', label: 'b' }] } },
  ...extra,
});

async function setup(mf = manifest()) {
  const dir = await mkdtemp(path.join(tmpdir(), 'mods-'));
  await mkdir(path.join(dir, 'pk-mod/backend'), { recursive: true });
  await writeFile(path.join(dir, 'pk-mod/module.json'), JSON.stringify(mf));
  await writeFile(path.join(dir, 'pk-mod/backend/index.js'), 'export async function register() { return { mcp: { ping: async () => ({ ok: 1 }), reboot: async () => ({ ok: 1 }) } }; }');
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', LOGIN_RATE_LIMIT: '1000', MODULES_DIR: dir, SCHEDULER_ENABLED: 'false' });
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  for (const [email, role] of [['admin@x.io', 'admin'], ['view@x.io', 'viewer']]) await repos.users.create({ email, passwordHash: pw, role });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  const tok = {};
  for (const [k, email] of [['admin', 'admin@x.io'], ['view', 'view@x.io']]) tok[k] = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken;
  const call = (who, payload) => app.inject({ method: 'POST', url: '/api/pocket/actions', payload, headers: who ? { authorization: `Bearer ${tok[who]}` } : {} });
  const inst = await app.inject({ method: 'POST', url: '/api/instances', payload: { moduleId: 'pk-mod', name: 'i1', config: { name2: 'x' } }, headers: { authorization: `Bearer ${tok.admin}` } });
  return { app, call, instStatus: inst.statusCode };
}

test('Pocket : exécution, RBAC et confirmation des outils destructifs', async (t) => {
  const { app, call, instStatus } = await setup(); t.after(() => app.close());
  assert.equal(instStatus, 201);
  assert.equal((await call(null, { moduleId: 'pk-mod', actionId: 'ping' })).statusCode, 401);
  assert.equal((await call('view', { moduleId: 'pk-mod', actionId: 'ping' })).statusCode, 403);
  assert.equal((await call('admin', { moduleId: 'pk-mod', actionId: 'ping' })).json().ok, true);
  assert.equal((await call('admin', { moduleId: 'pk-mod', actionId: 'reboot' })).statusCode, 409);
  assert.equal((await call('admin', { moduleId: 'pk-mod', actionId: 'reboot', confirmed: true })).statusCode, 200);
  assert.equal((await call('admin', { moduleId: 'pk-mod', actionId: 'inconnue' })).statusCode, 404);
  assert.equal((await call('admin', { moduleId: 'absent', actionId: 'ping' })).statusCode, 404);
});

test('Manifeste : action rapide vers un outil non déclaré → module refusé', async (t) => {
  const bad = manifest({ ui: { pocket: { quickActions: [{ id: 'x', tool: 'pk_mod_absent', label: 'a' }] } } });
  const { app, call } = await setup(bad); t.after(() => app.close());
  assert.equal((await call('admin', { moduleId: 'pk-mod', actionId: 'x' })).statusCode, 404);
});
