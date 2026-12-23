// Outils MCP : `noInstance`, `approvalSecrets` et dispense d'instanceId du cœur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { semanticErrors } from './module-loader/index.js';
import { createToolRuntime } from './mcp/runtime.js';

test('manifeste : noInstance exige readOnly ou destructive ; approvalSecrets exige destructive', () => {
  const m = (tool) => ({ id: 'x', apiVersion: 1, instanceConfig: { schema: [] }, mcp: { tools: [{ name: 'x_a', description: 'd', handler: 'h', ...tool }] } });
  assert.equal(semanticErrors(m({ noInstance: true, destructive: true }), 'x').length, 0);
  assert.equal(semanticErrors(m({ noInstance: true, readOnly: true }), 'x').length, 0);
  assert.equal(semanticErrors(m({ noInstance: true }), 'x').length, 1);
  const inputSchema = { type: 'object', properties: { host: {}, password: {} } };
  const approvalSecrets = { fields: ['password'], bind: ['host'] };
  assert.equal(semanticErrors(m({ destructive: true, inputSchema, approvalSecrets }), 'x').length, 0);
  assert.equal(semanticErrors(m({ readOnly: true, inputSchema, approvalSecrets }), 'x').length, 1);
  assert.equal(semanticErrors(m({ destructive: true, inputSchema: { ...inputSchema, required: ['password'] }, approvalSecrets }), 'x').length, 1);
  assert.equal(semanticErrors(m({ destructive: true, inputSchema, approvalSecrets: { fields: ['nope'], bind: ['host'] } }), 'x').length, 1);
});

test('runtime : sans instanceId → unique instance visible ; plusieurs instances → instanceId requis', async () => {
  const mk = (singleton, ids) => {
    const registry = new Map([['x', { moduleId: 'x', status: 'loaded', manifest: { singleton, mcp: { tools: [{ name: 'x_get', description: 'd', handler: 'get', readOnly: true }] } }, ctx: {}, handlers: { mcp: { get: async (_a, c) => ({ id: c.instance.id }) } } }]]);
    const service = { list: async () => ids.map((id) => ({ id })), getDecrypted: async (id) => ({ id, moduleId: 'x', enabled: true }) };
    return createToolRuntime({ registry, service, repos: {}, bus: { emit() {} }, config: { mcpToolTimeoutMs: 2000 }, log: { error() {} } });
  };
  const p = { type: 'internal', name: 't', modules: ['*'] };
  for (const singleton of [true, false]) assert.deepEqual((await mk(singleton, ['only1']).callTool(p, 'x_get', {})).value, { id: 'only1' }, `singleton=${singleton}`);
  const several = await mk(false, ['i1', 'i2']).callTool(p, 'x_get', {});
  assert.equal(several.isError, true);
  assert.match(several.message, /instanceId/);
});

test('runtime : outil noInstance sans instanceId, handler appelé avec instance null', async () => {
  let seen;
  const registry = new Map([['x', { moduleId: 'x', status: 'loaded', manifest: { mcp: { tools: [{ name: 'x_make', description: 'd', handler: 'make', destructive: true, noInstance: true, inputSchema: { type: 'object', properties: { a: { type: 'string' } } } }] } }, ctx: {}, handlers: { mcp: { make: async (args, c) => { seen = { args, instance: c.instance }; return { ok: true }; } } } }]]);
  const rt = createToolRuntime({ registry, service: { getDecrypted: async () => { throw new Error('ne doit pas être appelé'); } }, repos: {}, bus: { emit() {} }, config: { mcpToolTimeoutMs: 2000 }, log: { error() {} } });
  const r = await rt.callTool({ type: 'internal', name: 't', modules: ['*'] }, 'x_make', { a: '1' });
  assert.equal(r.isError, false); assert.equal(seen.instance, null); assert.deepEqual(seen.args, { a: '1' });
});

test('runtime : outil noInstance, instanceId transmis seulement si l\'outil le déclare', async () => {
  const seen = {};
  const tool = (name, properties) => ({ name, description: 'd', handler: name, readOnly: true, noInstance: true, inputSchema: { type: 'object', properties, additionalProperties: false } });
  const handler = (name) => async (args, c) => { seen[name] = { args, instance: c.instance }; return { ok: true }; };
  const registry = new Map([['x', { moduleId: 'x', status: 'loaded', manifest: { mcp: { tools: [tool('x_plain', {}), tool('x_own', { instanceId: { type: 'string' } })] } }, ctx: {}, handlers: { mcp: { x_plain: handler('x_plain'), x_own: handler('x_own') } } }]]);
  const rt = createToolRuntime({ registry, service: { getDecrypted: async () => { throw new Error('ne doit pas être appelé'); }, list: async () => [{ id: 'i2', moduleId: 'x', name: 'Hôte Deux' }] }, repos: {}, bus: { emit() {} }, config: { mcpToolTimeoutMs: 2000 }, log: { error() {} } });
  const p = { type: 'internal', name: 't', modules: ['*'] };
  for (const name of ['x_plain', 'x_own']) assert.equal((await rt.callTool(p, name, { instanceId: 'i1' })).isError, false, name);
  assert.deepEqual(seen.x_plain, { args: {}, instance: null });
  assert.deepEqual(seen.x_own, { args: { instanceId: 'i1' }, instance: null });
  assert.equal((await rt.callTool(p, 'x_own', { instanceId: 'hote deux' })).isError, false);
  assert.deepEqual(seen.x_own.args, { instanceId: 'i2' });
  assert.equal((await rt.callTool(p, 'x_own', {})).isError, false);
  assert.deepEqual(seen.x_own.args, {});
});
