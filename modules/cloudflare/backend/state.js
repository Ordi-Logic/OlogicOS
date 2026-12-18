// État en mémoire par instance (snapshot, mémoire des alertes, verrous d'écriture). Persistance Mongo best-effort.
const MAX_INSTANCES = 200;
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) {
    if (states.size >= MAX_INSTANCES) states.delete(states.keys().next().value);
    s = { snapshot: null, lastAt: 0, failures: 0, prevStatus: null, zonePrev: new Map(), tunnelPrev: new Map(), ddnsFailed: new Set(), expiryAlerted: false, running: null, lock: Promise.resolve(), ddnsRun: null };
    states.set(id, s);
  }
  return s;
}
export const forget = (id) => states.delete(id);

/** Sérialise les écritures DNS d'une instance (évite deux PATCH concurrents sur le même enregistrement). */
export function withLock(id, fn) {
  const s = stateOf(id);
  const run = s.lock.then(fn, fn);
  s.lock = run.catch(() => {});
  return run;
}

const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };

export async function persistSnapshot(ctx, id, snapshot) {
  try { await col(ctx, id, 'state')?.updateOne({ key: 'last' }, { $set: { value: snapshot, ts: new Date(snapshot.ts) } }, { upsert: true }); }
  catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'cloudflare: persistance ignorée'); }
}

export async function loadLatest(ctx, id) {
  const s = stateOf(id);
  if (s.snapshot) return s.snapshot;
  try {
    const doc = await col(ctx, id, 'state')?.findOne({ key: 'last' });
    if (doc?.value) { s.snapshot = doc.value; return s.snapshot; }
  } catch { /* base indisponible */ }
  return null;
}

export async function loadActions(ctx, id, limit = 50) {
  try {
    const rows = await col(ctx, id, 'actions')?.find({}, { sort: { ts: -1 }, limit }).toArray();
    return (rows ?? []).map(({ _id, instanceId, ...r }) => ({ ...r, ts: new Date(r.ts).toISOString() }));
  } catch { return []; }
}

/** Audit : collection durable + événement persisté. `target` ne contient jamais de secret (zone, type, nom). */
export async function audit(ctx, instance, action, target, result, userId) {
  try { await col(ctx, instance.id, 'actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target, result }); } catch { /* best-effort */ }
  ctx.events.emit('cloudflare.action', { action, target, result, by: userId ?? null }, { instanceId: instance.id, severity: 'info', persist: true });
}
