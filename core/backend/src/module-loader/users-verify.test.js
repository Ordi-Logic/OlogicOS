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
    await writeFile(path.join(dir, id, 'backend', 'index.js'), 'export async function register(ctx) { ctx.router.post("/v", async (req) => { const r = await ctx.users?.verifyPassword?.(req.body.id, req.body.pw, req.body.opts); return { r: r ?? "absent", keys: Object.keys(ctx.users ?? {}) }; }); }');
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
  const call = async (mod, id, pw, opts) => (await app.inject({ method: 'POST', url: `/api/modules/${mod}/v`, payload: { id, pw, opts } })).json();
  assert.deepEqual((await call('verifier', 'ok', 'portail-secret')).r, { ok: true });
  assert.deepEqual((await call('verifier', 'ok', 'faux')).r, { ok: false, reason: 'BAD_PASSWORD' });
  const reasons = { off: 'INACTIVE', tfa: 'TWO_FACTOR', nopw: 'NO_PASSWORD', absent: 'UNKNOWN' };
  for (const [id, reason] of Object.entries(reasons)) assert.deepEqual((await call('verifier', id, 'portail-secret')).r, { ok: false, reason }, id);
  assert.deepEqual((await call('verifier', 'ok', '')).r, { ok: false, reason: 'INVALID' });
  // Second facteur : ignoré seulement sur demande explicite du module (FTP) ; le mot de passe reste exigé, un compte inactif reste refusé.
  assert.deepEqual((await call('verifier', 'tfa', 'portail-secret', { allowTwoFactor: true })).r, { ok: true });
  assert.deepEqual((await call('verifier', 'tfa', 'faux', { allowTwoFactor: true })).r, { ok: false, reason: 'BAD_PASSWORD' });
  assert.deepEqual((await call('verifier', 'off', 'portail-secret', { allowTwoFactor: true })).r, { ok: false, reason: 'INACTIVE' });
  const v = await call('verifier', 'ok', 'portail-secret');
  assert.deepEqual(v.keys, ['verifyPassword', 'verifyAppPassword'], 'ni hash, ni résolution, ni hash NT exposés');
  assert.equal((await call('plain', 'ok', 'portail-secret')).r, 'absent', 'sans la permission : aucune API');
  await app.close();
});
