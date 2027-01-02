import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolRuntime } from './runtime.js';

test('outil appelé au nom d\'un utilisateur : le handler reçoit les seules instances visibles ; système et admin non filtrés', async () => {
  const seen = (_a, ctx) => ({ ids: ctx.principal.visibleInstanceIds ?? 'all' });
  const registry = new Map([['demo', {
    status: 'loaded', moduleId: 'demo', ctx: {}, handlers: { mcp: { seen } },
    manifest: { mcp: { tools: [{ name: 'demo_seen', description: 'x', handler: 'seen', noInstance: true, readOnly: true }] } },
  }]]);
  const service = { list: async () => [
    { id: 'shared', moduleId: 'demo', visibility: 'shared', ownerId: 'u2' },
    { id: 'mine', moduleId: 'demo', visibility: 'private', ownerId: 'u1' },
    { id: 'theirs', moduleId: 'demo', visibility: 'private', ownerId: 'u2' },
  ] };
  const rt = createToolRuntime({ registry, service, repos: {}, bus: { emit() {} }, config: { mcpToolTimeoutMs: 1000 }, log: { error() {} } });
  const ids = async (extra) => (await rt.callTool({ name: 't', modules: ['*'], ...extra }, 'demo_seen')).value.ids;
  assert.deepEqual(await ids({ userId: 'u1', role: 'viewer' }), ['shared', 'mine']);
  assert.equal(await ids({ userId: 'u3', role: 'admin' }), 'all');
  assert.equal(await ids({}), 'all');
});
