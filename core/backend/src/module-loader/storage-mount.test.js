// Permission `storage:mount` : `ctx.storageMounts` réservé au module déclarant, `moduleId` imposé par le cœur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { loadModules } from './index.js';
import { createBus } from '../events/bus.js';

test('storage:mount : injecté seulement avec la permission', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ologicos-sm-'));
  try {
    for (const [id, permissions] of [['mounts', ['storage:mount']], ['plain', []]]) {
      await mkdir(path.join(dir, id, 'backend'), { recursive: true });
      await writeFile(path.join(dir, id, 'module.json'), JSON.stringify({ id, version: '1.0.0', apiVersion: 1, name: id, category: 'server', permissions, instanceConfig: { schema: [] } }));
      await writeFile(path.join(dir, id, 'backend', 'index.js'), 'export async function register(ctx) { ctx.storageMounts?.register({ moduleId: "autre" }); }');
    }
    const seen = [];
    const storage = { registerMounts: (moduleId) => seen.push(moduleId) };
    const registry = new Map();
    await loadModules({ app: Fastify({ logger: false }), modulesDir: dir, registry, bus: createBus(), crypto: {}, db: {}, getInstance: async () => null, storage });
    assert.equal(registry.get('plain').status, 'loaded');
    assert.deepEqual(seen, ['mounts']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
