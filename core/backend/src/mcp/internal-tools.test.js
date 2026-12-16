// Outils MCP `internal` : services inter-modules, invisibles et non appelables hors d'un appel de module qui le demande explicitement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolRuntime } from './runtime.js';
import { principalFor } from '../module-loader/index.js';

const manifest = {
  id: 'demo', version: '1.0.0',
  mcp: { tools: [
    { name: 'demo_public', description: 'x', handler: 'pub', readOnly: true, noInstance: true },
    { name: 'demo_hidden', description: 'x', handler: 'hid', readOnly: true, noInstance: true, internal: true },
  ] },
};
let calls = 0;
const registry = new Map([['demo', { moduleId: 'demo', status: 'loaded', manifest, ctx: {}, handlers: { mcp: { pub: () => 'ok', hid: () => { calls++; return 'secret rows'; } } } }]]);
const rt = createToolRuntime({ registry, service: { list: async () => [] }, repos: {}, bus: { emit() {} }, config: { mcpToolTimeoutMs: 2000 }, log: { error() {} } });

const outsiders = {
  'clé /mcp': { type: 'key', name: 'k', modules: ['*'], readOnly: false },
  'clé /mcp qui prétend être interne': { type: 'key', name: 'k', modules: ['*'], internal: true },
  'module sans opt-in (Co-Pilote)': principalFor('ologicos-copilot', { modules: ['*'] }),
  'module admin sans opt-in': principalFor('ologicos-copilot', { modules: ['*'], role: 'admin' }),
  'pocket / principal nu': { name: 'pocket:1', modules: ['*'] },
};

for (const [label, p] of Object.entries(outsiders)) {
  test(`outil internal : ${label} ne le voit ni ne l'appelle`, async () => {
    const names = rt.describeTools(p).map((t) => t.name);
    assert.ok(names.includes('demo_public'));
    assert.ok(!names.includes('demo_hidden'));
    assert.ok(!rt.listTools(p).some((t) => t.name === 'demo_hidden'));
    assert.deepEqual(await rt.callTool(p, 'demo_hidden', {}), { found: false });
    assert.equal((await rt.precheck(p, 'demo_hidden', {})).ok, false);
    const mods = await rt.callTool(p, 'ologicos_list_modules', {});
    assert.deepEqual(mods.value[0].tools, ['demo_public']);
  });
}

test('outil internal : appelable avec { internal: true }, toujours borné aux modules du principal', async () => {
  calls = 0;
  const r = await rt.callTool(principalFor('report-builder', { internal: true, modules: ['demo'], readOnly: true }), 'demo_hidden', {});
  assert.equal(r.value, 'secret rows');
  assert.deepEqual(await rt.callTool(principalFor('report-builder', { internal: true, modules: ['other'] }), 'demo_hidden', {}), { found: false });
  assert.equal(calls, 1);
});
