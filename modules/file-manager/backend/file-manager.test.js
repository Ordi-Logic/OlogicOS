import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTransfers } from './transfers.js';
import { createMcp } from './mcp.js';

function fakeCtx(transferImpl) {
  const emitted = []; const opened = []; let closed = 0;
  return {
    emitted, opened, closed: () => closed,
    logger: {}, db: null,
    events: { emit: (type, payload) => emitted.push({ type, payload }) },
    realtime: { emitToUser: () => {} },
    storage: {
      open: async (caller, ref, opts = {}) => { opened.push({ caller, ref, write: !!opts.write }); return { ref, close: async () => { closed++; } }; },
      transfer: transferImpl,
    },
  };
}

test('transfert : réussite, handles fermés, droits demandés selon copie ou déplacement', async () => {
  const ctx = fakeCtx(async (_s, _from, _d, to, o) => { o.onProgress({ files: 2, totalFiles: 2, bytes: 10, totalBytes: 10 }); return { skipped: 1, path: to }; });
  const tr = createTransfers(ctx);
  const caller = { role: 'operator' };
  const v = await tr.start({ caller, userId: 'u1', by: 'u1', from: 'a', to: 'b', items: tr.itemsFor(['x/f.txt'], 'dest') }).done;
  assert.equal(v.status, 'done'); assert.equal(v.files, 2); assert.equal(v.skipped, 1);
  assert.deepEqual(v.items, [{ from: 'x/f.txt', to: 'dest/f.txt' }]);
  assert.deepEqual(ctx.opened.map((o) => [o.ref, o.write]), [['b', true], ['a', false]]);
  assert.equal(ctx.closed(), 2);
  await tr.start({ caller, by: 'u1', from: 'a', to: 'b', items: [{ from: 'f', to: 'f' }], move: true }).done;
  assert.equal(ctx.opened.at(-1).write, true);
});

test('transfert : un échec rapporte un code, jamais un message', async () => {
  const ctx = fakeCtx(async () => { throw Object.assign(new Error('password=hunter2 refused'), { code: 'AUTH' }); });
  const tr = createTransfers(ctx);
  const v = await tr.start({ caller: {}, by: 'u', from: 'a', to: 'b', items: [{ from: 'f', to: 'f' }] }).done;
  assert.equal(v.status, 'failed'); assert.equal(v.error, 'AUTH');
  assert.ok(!JSON.stringify([v, ctx.emitted]).includes('hunter2'));
});

test('transfert : annulation, et un autre utilisateur ne peut pas annuler', async () => {
  const ctx = fakeCtx((_s, _f, _d, _t, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('stop')))));
  const tr = createTransfers(ctx);
  const { view, done } = tr.start({ caller: {}, userId: 'u1', by: 'u1', from: 'a', to: 'b', items: [{ from: 'f', to: 'f' }] });
  await new Promise((r) => setTimeout(r, 20));
  assert.throws(() => tr.cancel(view.id, 'u2'), (e) => e.code === 'NOT_FOUND');
  tr.cancel(view.id, 'u1');
  assert.equal((await done).status, 'cancelled');
});

test('MCP : l’appelant est toujours marqué ai, avec le rôle de l’utilisateur ou null', async () => {
  const callers = [];
  const ctx = { storage: { list: async (c) => { callers.push(c); return [{ ref: 'system:x', name: 'X', type: 's3', kind: 'system', access: 'read' }]; } } };
  const mcp = createMcp(createTransfers(fakeCtx()));
  assert.deepEqual(await mcp.listStorages({}, { ...ctx, principal: { role: 'operator' } }), [{ storage: 'system:x', name: 'X', type: 's3', kind: 'system', access: 'read' }]);
  await mcp.listStorages({}, { ...ctx, principal: {} });
  assert.deepEqual(callers, [{ role: 'operator', ai: true }, { role: null, ai: true }]);
});

test('MCP : l’IA ne suit pas le transfert d’un utilisateur', async () => {
  const tr = createTransfers(fakeCtx(async () => ({ skipped: 0 })));
  const { view, done } = tr.start({ caller: {}, userId: 'u1', by: 'u1', from: 'a', to: 'b', items: [{ from: 'f', to: 'f' }] });
  await done;
  await assert.rejects(createMcp(tr).transferStatus({ transferId: view.id }, {}), (e) => e.code === 'NOT_FOUND');
});

test('manifeste : tout outil déclare readOnly ou destructive', () => {
  const m = JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8'));
  for (const t of m.mcp.tools) assert.ok(t.readOnly === true || t.destructive === true, t.name);
});
