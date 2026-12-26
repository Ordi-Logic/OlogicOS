import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { verifyAction, verifyInstances } from '../../../modules/ologicos-copilot/backend/reliability.js';

// Sous-module facultatif : sans lui, les tests qui lisent son manifeste sont ignorés.
const safeUpdates = new URL('../../../modules-homelab/safe-updates/module.json', import.meta.url);
const skip = !existsSync(safeUpdates) && 'sous-module modules-homelab absent';
const def = skip ? null : JSON.parse(readFileSync(safeUpdates)).mcp.tools.find((t) => t.name === 'safe_updates_start');
const allowed = new Map([['safe_updates_get_run', { readOnly: true }]]);
const check = (status) => {
  const reads = [];
  const read = async (tool, args) => { reads.push(args); return { found: true, value: { status } }; };
  return verifyAction({ def, args: {}, result: { runId: 'r1' }, allowed, read, attempts: 1 }).then((r) => ({ r, reads }));
};

test('mise à jour encadrée : en cours → attente sur le run lancé', { skip }, async () => {
  const { r, reads } = await check('running');
  assert.deepEqual(reads, [{ runId: 'r1' }]);
  assert.equal(r.ok, false);
  assert.equal(r.background, true);
  assert.deepEqual(r.condition, { path: 'status', op: 'neq', value: 'running' });
});

test('mise à jour encadrée : déjà finie → l\'état relu est rendu, même en échec', { skip }, async () => {
  const { r } = await check('failed');
  assert.equal(r.ok, true);
  assert.deepEqual(r.state, { status: 'failed' });
});

test('mises à jour Linux en lot : chaque hôte est relu avec son propre run', async () => {
  const linux = JSON.parse(readFileSync(new URL('../../../modules/linux-host-monitor/module.json', import.meta.url)));
  for (const name of ['linux_host_monitor_apply_security_updates', 'linux_host_monitor_apply_all_updates']) {
    const tool = linux.mcp.tools.find((t) => t.name === name);
    const reads = [];
    const read = async (_t, args) => { reads.push(args); return { found: true, value: { status: args.runId === 'r1' ? 'running' : 'done' } }; };
    const out = await verifyInstances({
      def: tool, args: { instanceIds: ['a', 'b', 'c', 'd'], confirm: true }, attempts: 1, read,
      allowed: new Map([['linux_host_monitor_get_update_run', { readOnly: true }]]),
      result: { results: [{ instanceId: 'a', ok: true, value: { runId: 'r1' } }, { instanceId: 'b', ok: true, value: { runId: 'r2' } }, { instanceId: 'c', ok: false }, { instanceId: 'd', ok: true, value: { nothingToDo: true } }] },
    });
    assert.deepEqual(reads, [{ instanceId: 'a', runId: 'r1' }, { instanceId: 'b', runId: 'r2' }]);
    assert.deepEqual(out.map((o) => [o.instanceId, o.ok]), [['a', false], ['b', true]]);
  }
});
