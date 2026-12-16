import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolRuntime } from './runtime.js';

test('délai d\'un outil : timeoutSec du manifeste prolonge MCP_TOOL_TIMEOUT_MS, les autres outils gardent le défaut', async () => {
  const slow = () => new Promise((r) => setTimeout(() => r({ done: true }), 300));
  const tool = (name, extra) => ({ name, description: name, handler: 'slow', noInstance: true, readOnly: true, ...extra });
  const registry = new Map([['demo', {
    status: 'loaded', moduleId: 'demo', ctx: {}, handlers: { mcp: { slow } },
    manifest: { mcp: { tools: [tool('demo_short', {}), tool('demo_long', { timeoutSec: 5 })] } },
  }]]);
  const rt = createToolRuntime({ registry, service: {}, repos: {}, bus: { emit() {} }, config: { mcpToolTimeoutMs: 100 }, log: { error() {} } });
  const who = { name: 't', modules: '*', role: 'admin' };
  const short = await rt.callTool(who, 'demo_short');
  assert.equal(short.isError, true);
  assert.match(short.message, /délai dépassé \(100 ms\)/);
  const long = await rt.callTool(who, 'demo_long');
  assert.deepEqual(long.value, { done: true });
});
