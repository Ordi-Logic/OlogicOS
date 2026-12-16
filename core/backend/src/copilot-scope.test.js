// Le Co-Pilote agit avec les droits de l'appelant : allowedModules de l'utilisateur (ou portée de la clé MCP) et outils cœur réservés aux admins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolRuntime } from './mcp/runtime.js';
import { runAgent } from '../../../modules/ologicos-copilot/backend/agent.js';
import { askDiagnostic } from '../../../modules/ologicos-copilot/backend/mcp.js';
import { normalizeConfig } from '../../../modules/ologicos-copilot/backend/validate.js';
import { providerOf } from '../../../modules/ologicos-copilot/backend/providers/index.js';
import { principalFor } from './module-loader/index.js';

const INSTANCES = [
  { id: 'fw1', moduleId: 'opnsense', name: 'pare-feu-direction', enabled: true, config: { host: '10.0.0.1' } },
  { id: 'p1', moduleId: 'ping-monitor', name: 'ping-public', enabled: true, config: {} },
];
const ADMIN_TOOLS = ['core_trigger_system_update', 'core_create_instance', 'core_configure_instance_alerts', 'core_get_performance', 'core_check_system_updates'];

function world() {
  const updates = [];
  const updater = { apply: async (o) => { updates.push(o); return { historyId: 'h1', tag: 'v9', version: '9.0.0' }; } };
  const runtime = createToolRuntime({
    registry: new Map(), service: { list: async () => INSTANCES }, repos: {}, bus: { emit() {} },
    config: { mcpToolTimeoutMs: 5000 }, log: { error() {} }, getUpdater: () => updater,
  });
  const p = (o) => principalFor('ologicos-copilot', o);
  const ctx = {
    db: { collection: () => ({ findOne: async () => null }) }, logger: { warn() {} }, events: { emit() {} },
    policy: { get: () => ({ confirmDestructiveTools: true }) }, connectors: {},
    mcp: {
      listTools: (o) => runtime.describeTools(p(o)),
      callTool: (n, a, o = {}) => runtime.callTool(p(o), n, a, { signal: o.signal }),
      precheck: (n, a, o) => runtime.precheck(p(o), n, a),
    },
  };
  return { ctx, runtime, updates };
}

/** Fait jouer au « modèle » une suite d'appels d'outils ; retourne les résultats d'outils et les outils proposés. */
async function withModel(t, calls, run) {
  const provider = providerOf('ollama'); const original = provider.chat;
  t.after(() => { provider.chat = original; });
  const results = []; const offered = new Set(); let turn = 0;
  provider.chat = async ({ messages, tools }) => {
    for (const x of tools) offered.add(x.name);
    const last = messages.at(-1);
    if (last.role === 'tool') results.push(last.content);
    const c = calls[turn++];
    return c ? { text: '', toolCalls: [{ id: `c${turn}`, name: c, args: {} }] } : { text: 'fin', toolCalls: [] };
  };
  await run();
  return { results: results.join('\n'), offered };
}
const config = { providerType: 'ollama', baseUrl: 'http://x', modelName: 'm' };
const chat = (ctx, actor, mode = 'full') => runAgent({
  ctx, instance: {}, config: { ...normalizeConfig(config), routingEnabled: false }, userText: 'go', actor, mode,
  approve: async () => ({ decision: 'approved', by: actor.id }),
});

test('opérateur restreint : ne voit pas les autres modules et ne peut pas déclencher de mise à jour', async (t) => {
  const { ctx, updates } = world();
  const actor = { id: 'op1', role: 'operator', allowedModules: ['ping-monitor'] };
  const r = await withModel(t, ['ologicos_list_instances', 'core_trigger_system_update'], () => chat(ctx, actor));
  assert.match(r.results, /ping-public/);
  assert.doesNotMatch(r.results, /pare-feu-direction|10\.0\.0\.1/);
  for (const n of ADMIN_TOOLS) assert.ok(!r.offered.has(n), n);
  assert.deepEqual(updates, []);
});

test('allowedModules vide ne vaut jamais « tous les modules »', async (t) => {
  const { ctx } = world();
  const r = await withModel(t, ['ologicos_list_instances'], () => chat(ctx, { id: 'op2', role: 'operator', allowedModules: [] }));
  assert.doesNotMatch(r.results, /pare-feu-direction|ping-public/);
});

test('viewer restreint : la lecture est bornée aussi', async (t) => {
  const { ctx } = world();
  const r = await withModel(t, ['ologicos_list_instances'], () => chat(ctx, { id: 'v1', role: 'viewer', allowedModules: ['ping-monitor'] }, 'readonly'));
  assert.doesNotMatch(r.results, /pare-feu-direction/);
});

test('administrateur : accès complet, mise à jour possible après approbation', async (t) => {
  const { ctx, updates } = world();
  const r = await withModel(t, ['ologicos_list_instances', 'core_trigger_system_update'], () => chat(ctx, { id: 'a1', role: 'admin', allowedModules: '*' }));
  assert.match(r.results, /pare-feu-direction/);
  assert.equal(updates.length, 1);
});

test('runtime : les outils cœur d\'administration sont refusés à tout principal non admin, même appelés directement', async () => {
  const { runtime, updates } = world();
  for (const role of ['operator', 'viewer']) {
    const principal = { name: 'x', modules: ['*'], readOnly: false, role };
    for (const n of ADMIN_TOOLS) {
      assert.equal((await runtime.callTool(principal, n, {})).isError, true, `${role} ${n}`);
      assert.equal((await runtime.precheck(principal, n, {})).ok, false, `precheck ${role} ${n}`);
    }
  }
  assert.deepEqual(updates, []);
});

test('ask_diagnostic : hérite de la portée de la clé MCP appelante', async (t) => {
  const { ctx } = world();
  const r = await withModel(t, ['ologicos_list_instances'], () => askDiagnostic({ question: 'état ?' }, {
    ...ctx, instance: { config: { ...config, routingEnabled: false } }, principal: { type: 'key', name: 'k', modules: ['ologicos-copilot'], readOnly: true },
  }));
  assert.doesNotMatch(r.results, /pare-feu-direction|ping-public/);
});
