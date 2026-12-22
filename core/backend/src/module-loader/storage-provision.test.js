// Permission `storage:provision` : création d'une source S3 du gestionnaire de fichiers, et rien d'autre.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { loadModules } from './index.js';
import { createBus } from '../events/bus.js';

let dir;
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ologicos-sp-'));
  const mk = async (id, permissions) => {
    await mkdir(path.join(dir, id, 'backend'), { recursive: true });
    await writeFile(path.join(dir, id, 'module.json'), JSON.stringify({ id, version: '1.0.0', apiVersion: 1, name: id, category: 'server', permissions, instanceConfig: { schema: [] } }));
    await writeFile(path.join(dir, id, 'backend', 'index.js'), 'export async function register(ctx) { ctx.router.post("/p", async (req) => { try { return { r: await ctx.storageProvision?.createS3Source?.(req.body, { user: { _id: "u1" } }) ?? "absent" }; } catch (e) { return { err: e.statusCode }; } }); }');
  };
  await mk('prov', ['storage:provision']);
  await mk('plain', []);
});
after(() => rm(dir, { recursive: true, force: true }));

test('storage:provision : seul le module déclarant crée une instance file-manager s3, champs en liste blanche et accès fermés', async () => {
  const calls = [];
  const instancesService = { create: async (moduleId, body, user) => { calls.push({ moduleId, body, user }); return { id: 'i1' }; } };
  const app = Fastify({ logger: false });
  const registry = new Map();
  await loadModules({ app, modulesDir: dir, registry, bus: createBus(), crypto: {}, db: {}, getInstance: async () => null, instancesService });
  assert.equal(registry.get('prov').status, 'loaded');
  const post = async (mod, payload) => (await app.inject({ method: 'POST', url: `/api/modules/${mod}/p`, payload })).json();
  const ok = { name: 'sw', endpoint: 'http://h:8333', bucket: 'b', accessKeyId: 'AK', secretAccessKey: 'SK', transport: 'sftp', operatorAccess: 'write', host: 'evil' };
  assert.deepEqual((await post('prov', ok)).r, { id: 'i1' });
  assert.equal(calls[0].moduleId, 'file-manager');
  assert.equal(calls[0].body.visibility, 'private');
  assert.deepEqual(calls[0].user, { _id: 'u1' });
  const c = calls[0].body.config;
  assert.equal(c.transport, 's3');
  assert.equal(c.operatorAccess, 'none'); assert.equal(c.aiAccess, 'none'); assert.equal(c.shareAccess, 'none'); assert.equal(c.serveAccess, 'none');
  assert.equal(c.host, undefined, 'champs hors liste blanche ignorés');
  assert.equal((await post('prov', { ...ok, endpoint: 'ftp://x' })).err, 400);
  assert.equal((await post('prov', { ...ok, secretAccessKey: '' })).err, 400);
  assert.equal((await post('plain', ok)).r, 'absent');
});
