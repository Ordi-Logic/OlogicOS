// Opérations longues (déploiement, script, installation) : état en mémoire (sortie comprise), résumé sans sortie persisté.
// Un verrou par clé : une seule opération à la fois sur une application (ou sur l'hôte).
import { randomUUID } from 'node:crypto';
import { PmError } from './validate.js';

const MAX_OPS = 100;
const MAX_LOG = 100_000;
const ops = new Map();
const locks = new Map();

const view = ({ done, ...o }) => ({ ...o });
export const getOperation = (instanceId, id) => { const o = ops.get(id); return o && o.instanceId === instanceId ? view(o) : null; };
export const listOperations = (instanceId) => [...ops.values()].filter((o) => o.instanceId === instanceId).reverse().map(({ log, done, ...o }) => o);
export function forgetOperations(instanceId) { for (const [k, o] of ops) if (o.instanceId === instanceId) ops.delete(k); }

/** start(ctx, instance, { kind, app, by }, async ({ step, write }) => result) → opération (promesse `done`, jamais rejetée). */
export function startOperation(ctx, instance, { kind, app = null, by = null }, fn) {
  const hostKey = `${instance.id}`;
  const key = app ? `${instance.id}/${app}` : hostKey;
  const busy = locks.has(key) || locks.has(hostKey) || (!app && [...locks.keys()].some((k) => k.startsWith(`${hostKey}/`)));
  if (busy) throw new PmError('operation_in_progress');
  const op = { id: randomUUID(), instanceId: instance.id, kind, app, by, status: 'running', step: null, code: null, startedAt: new Date().toISOString(), endedAt: null, log: '' };
  locks.set(key, op.id);
  ops.set(op.id, op);
  for (const [k, o] of ops) { if (ops.size <= MAX_OPS) break; if (o.status !== 'running') ops.delete(k); }
  const write = (text) => { op.log = (op.log + text).slice(-MAX_LOG); };
  const step = (name) => { op.step = name; write(`\n── ${name} ──\n`); };
  op.done = (async () => {
    try {
      const result = await fn({ step, write });
      op.status = 'ok';
      return { ok: true, ...result };
    } catch (e) {
      op.status = 'failed'; op.code = e.code ?? 'error';
      if (e.detail) write(`\n${e.detail}\n`);
      return { ok: false, code: op.code };
    } finally {
      op.endedAt = new Date().toISOString();
      locks.delete(key);
      const { log, done, ...summary } = op;
      try { await ctx.db.forInstance(instance.id).collection('operations').insertOne({ ...summary, ts: new Date() }); } catch { /* historique facultatif */ }
    }
  })();
  return op;
}
