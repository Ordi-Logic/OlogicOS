import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolRuntime } from './runtime.js';
import { principalFor } from '../module-loader/index.js';

function setup(check) {
  const ran = [];
  const registry = new Map([['demo', {
    status: 'loaded', moduleId: 'demo', ctx: {}, handlers: { mcp: { apply: (_a, { instance }) => { ran.push(instance.id); return { done: true }; } } },
    manifest: { mcp: { tools: [{ name: 'demo_apply', description: 'x', handler: 'apply', destructive: true }] } },
  }]]);
  const instances = ['a', 'b'].map((id) => ({ id, name: `host-${id}`, moduleId: 'demo', enabled: true }));
  const find = async (id) => { const i = instances.find((x) => x.id === id); if (!i) throw new Error('introuvable'); return i; };
  const service = { list: async () => instances, get: find, getDecrypted: find };
  const rt = createToolRuntime({ registry, service, repos: {}, bus: { emit() {} }, config: { mcpToolTimeoutMs: 1000 }, log: { error() {}, warn() {} } });
  rt.addGuard('guardian', { tools: ['demo_apply'], check: check ?? (({ instanceId }) => (instanceId === 'a' ? { message: 'protégée' } : null)) });
  return { rt, ran };
}
const user = { type: 'user', name: 'u', modules: '*', role: 'admin' };

test('garde : refus à l\'appel et avant approbation, y compris par nom d\'instance', async () => {
  const { rt, ran } = setup();
  for (const instanceId of ['a', 'host-a']) {
    const r = await rt.callTool(user, 'demo_apply', { instanceId });
    assert.equal(r.message, 'protégée');
    assert.deepEqual(await rt.precheck(user, 'demo_apply', { instanceId }), { ok: false, message: 'protégée' });
  }
  assert.equal((await rt.callTool(user, 'demo_apply', { instanceId: 'b' })).isError, false);
  assert.deepEqual(ran, ['b']);
});

test('garde : appel groupé, seule l\'instance protégée est écartée', async () => {
  const { rt, ran } = setup();
  const r = await rt.callTool(user, 'demo_apply', { instanceIds: ['a', 'b'] });
  assert.equal(r.value.okCount, 1);
  assert.equal((await rt.precheck(user, 'demo_apply', { instanceIds: ['a', 'b'] })).ok, false);
  assert.deepEqual(ran, ['b']);
});

test('garde : seul le module propriétaire passe, et une garde en erreur refuse', async () => {
  const { rt, ran } = setup();
  assert.equal((await rt.callTool(principalFor('other'), 'demo_apply', { instanceId: 'a' })).isError, true);
  assert.equal((await rt.callTool(principalFor('guardian'), 'demo_apply', { instanceId: 'a' })).isError, false);
  assert.deepEqual(ran, ['a']);
  const broken = setup(() => { throw new Error('base indisponible'); });
  assert.equal((await broken.rt.callTool(user, 'demo_apply', { instanceId: 'b' })).isError, true);
  assert.deepEqual(broken.ran, []);
});
