// Permission `users:verify` : vérification du mot de passe du portail pour les protocoles à mot de passe en clair (FTP).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { loadModules } from './index.js';
import { createBus } from '../events/bus.js';
import { hashPassword } from '../auth/password.js';

let dir;
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ologicos-uv-'));
  const mk = async (id, permissions) => {
    await mkdir(path.join(dir, id, 'backend'), { recursive: true });
    await writeFile(path.join(dir, id, 'module.json'), JSON.stringify({ id, version: '1.0.0', apiVersion: 1, name: id, category: 'server', permissions, instanceConfig: { schema: [] } }));
    await writeFile(path.join(dir, id, 'backend', 'index.js'), 'export async function register(ctx) { ctx.router.post("/v", async (req) => { const r = await ctx.users?.verifyPassword?.(req.body.id, req.body.pw); return { r: r ?? "absent", keys: Object.keys(ctx.users ?? {}) }; }); }');
  };
  await mk('verifier', ['users:verify']);
  await mk('plain', []);
});
after(() => rm(dir, { recursive: true, force: true }));

test('users:verify : seul un module qui la déclare reçoit verifyPassword ; refus des comptes inactifs, inconnus et 2FA', async () => {
  const hash = await hashPassword('portail-secret');
  const rows = {
    ok: { _id: 'ok', passwordHash: hash, isActive: true },
    off: { _id: 'off', passwordHash: hash, isActive: false },
    tfa: { _id: 'tfa', passwordHash: hash, isActive: true, twoFactor: { enabled: true } },
    nopw: { _id: 'nopw', isActive: true },
  };
  const users = { findById: async (id) => rows[id] ?? null };
  const app = Fastify({ logger: false });
  const registry = new Map();
  await loadModules({ app, modulesDir: dir, registry, bus: createBus(), crypto: {}, db: {}, getInstance: async () => null, users });
  assert.equal(registry.get('verifier').status, 'loaded', JSON.stringify(registry.get('verifier')?.error ?? registry.get('verifier')));
  const call = async (mod, id, pw) => (await app.inject({ method: 'POST', url: `/api/modules/${mod}/v`, payload: { id, pw } })).json();
  assert.deepEqual((await call('verifier', 'ok', 'portail-secret')).r, { ok: true });
  assert.deepEqual((await call('verifier', 'ok', 'faux')).r, { ok: false });
  for (const id of ['off', 'tfa', 'nopw', 'absent']) assert.deepEqual((await call('verifier', id, 'portail-secret')).r, { ok: false }, id);
  assert.deepEqual((await call('verifier', 'ok', '')).r, { ok: false });
  const v = await call('verifier', 'ok', 'portail-secret');
  assert.deepEqual(v.keys, ['verifyPassword'], 'ni hash, ni résolution, ni hash NT exposés');
  assert.equal((await call('plain', 'ok', 'portail-secret')).r, 'absent', 'sans la permission : aucune API');
  await app.close();
});
