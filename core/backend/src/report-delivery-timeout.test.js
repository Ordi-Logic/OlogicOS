// Une imprimante qui ne répond pas ne doit ni bloquer les notifications, ni masquer les canaux déjà livrés.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliverArchive } from '../../../modules-pro/report-builder/backend/delivery.js';

test('impression bloquée : notifications envoyées, seul le canal print est en TIMEOUT', async () => {
  const sent = [];
  let notifiedBeforePrintEnded = false;
  const ctx = {
    logger: { warn() {} },
    mcp: { callTool: () => new Promise((r) => setTimeout(() => { notifiedBeforePrintEnded = sent.length > 0; r({ found: true, value: { ok: true } }); }, 400)) },
    integrations: { notify: async (m) => { sent.push(m.instanceId); return { ok: true }; } },
  };
  const archive = { id: 'a1', status: 'ok', periodStart: 0, periodEnd: 1, generatedAt: 0, templateSnapshot: { name: { fr: 'R' }, sections: [] }, resolvedData: [], modulesUsed: [], failedSections: [] };
  const out = await deliverArchive(ctx, { id: 'i1' }, archive, { print: { printerInstanceId: 'p1' }, notify: ['n1'] }, { printTimeoutMs: 100, pdf: undefined });
  assert.deepEqual(sent, ['n1']);
  assert.deepEqual(out, [{ kind: 'print', instanceId: 'p1', ok: false, code: 'TIMEOUT' }, { kind: 'notify', instanceId: 'n1', ok: true }]);
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(notifiedBeforePrintEnded, true);
});
