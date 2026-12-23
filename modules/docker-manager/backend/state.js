// État par instance : dernier snapshot (mémoire + Mongo best-effort), compteurs d'alerte, journal d'audit.
// Collections (préfixées mod_docker-manager_ par ctx.db) : state, actions.
const MAX_INSTANCES = 200;
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) {
    if (states.size >= MAX_INSTANCES) states.delete(states.keys().next().value);
    s = { snapshot: null, lastAt: 0, failures: 0, prevStatus: null, running: null, purgeAt: 0, unhealthy: new Set(), crashLoop: new Set(), restartHist: new Map(), restartingPolls: new Map() };
    states.set(id, s);
  }
  return s;
}
export const forget = (id) => states.delete(id);

const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };

export async function persistSnapshot(ctx, id, snapshot) {
  const s = stateOf(id);
  try {
    await col(ctx, id, 'state')?.updateOne({ key: 'last' }, { $set: { value: snapshot, ts: new Date(snapshot.ts) } }, { upsert: true });
    if (Date.now() - s.purgeAt > 3_600_000) {
      s.purgeAt = Date.now();
      await col(ctx, id, 'actions')?.deleteMany({ ts: { $lt: new Date(Date.now() - 30 * 86_400_000) } });
    }
  } catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'docker-manager: persistance ignorée'); }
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

/** Journal d'audit (30 j) + événement persisté. `target` ne contient jamais de secret. */
export async function audit(ctx, instance, action, target, result, userId) {
  try { await col(ctx, instance.id, 'actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target, result }); } catch { /* l'événement persisté reste */ }
  try { ctx.events.emit('docker-manager.container-action', { action, target, result, by: userId ?? null }, { instanceId: instance.id, severity: 'info', persist: true }); } catch { /* bus indisponible */ }
}

export async function listActions(ctx, id, limit = 50) {
  try { return (await col(ctx, id, 'actions')?.find({}, { sort: { ts: -1 }, limit }).toArray())?.map(({ _id, instanceId, ...r }) => ({ ...r, ts: new Date(r.ts).toISOString() })) ?? []; } catch { return []; }
}
