// État en mémoire par instance (dernier instantané, mémoire des alertes). Persistance Mongo best-effort.
const MAX = 200;
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) {
    if (states.size >= MAX) states.delete(states.keys().next().value);
    s = { snapshot: null, lastAt: 0, failures: 0, prevStatus: null };
    states.set(id, s);
  }
  return s;
}
export const forget = (id) => states.delete(id);

const col = (ctx, id) => { try { return ctx.db?.forInstance(id).collection('state') ?? null; } catch { return null; } };

export async function persistSnapshot(ctx, id, snapshot) {
  try { await col(ctx, id)?.updateOne({ key: 'last' }, { $set: { value: snapshot, ts: new Date(snapshot.ts) } }, { upsert: true }); }
  catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'wordpress: persistance ignorée'); }
}

export async function loadLatest(ctx, id) {
  const s = stateOf(id);
  if (s.snapshot) return s.snapshot;
  try {
    const doc = await col(ctx, id)?.findOne({ key: 'last' });
    if (doc?.value) { s.snapshot = doc.value; return s.snapshot; }
  } catch { /* base indisponible */ }
  return null;
}

/** Audit des mutations : collection durable + événement persisté. `target` ne contient jamais de secret. */
export async function audit(ctx, instance, action, target, userId) {
  try { await ctx.db?.forInstance(instance.id).collection('actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target }); } catch { /* best-effort */ }
  ctx.events.emit('wordpress.action', { action, target, by: userId ?? null }, { instanceId: instance.id, severity: 'info', persist: true });
}
