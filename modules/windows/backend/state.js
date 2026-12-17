// État par instance : snapshot, anneau d'historique, alertes actives. Persistance Mongo best-effort
// (collections mod_windows_{metrics,state,actions}).
const MAX_RING = 120;
const MAX_INSTANCES = 500;
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) {
    if (states.size >= MAX_INSTANCES) states.delete(states.keys().next().value);
    s = { snapshot: null, alerts: null, ring: [], lastAt: 0, failures: 0, running: null, purgeAt: 0 };
    states.set(id, s);
  }
  return s;
}
export const forget = (id) => states.delete(id);

const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };

export function pushSample(id, sample) {
  const s = stateOf(id);
  s.ring.push(sample);
  if (s.ring.length > MAX_RING) s.ring.shift();
}

export async function persist(ctx, id, sample) {
  const s = stateOf(id);
  try {
    if (sample) await col(ctx, id, 'metrics')?.insertOne({ ...sample, ts: new Date(sample.ts) });
    await col(ctx, id, 'state')?.updateOne({ key: 'last' }, { $set: { value: s.snapshot, alerts: s.alerts, ts: new Date() } }, { upsert: true });
    if (Date.now() - s.purgeAt > 3_600_000) {
      s.purgeAt = Date.now();
      await col(ctx, id, 'actions')?.deleteMany({ ts: { $lt: new Date(Date.now() - 30 * 86_400_000) } });
    }
  } catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'windows: persistance ignorée'); }
}

export async function loadLatest(ctx, id) {
  const s = stateOf(id);
  if (s.snapshot) return s.snapshot;
  try {
    const doc = await col(ctx, id, 'state')?.findOne({ key: 'last' });
    if (doc?.value) { s.snapshot = doc.value; s.alerts ??= doc.alerts ?? null; return s.snapshot; }
  } catch { /* base indisponible */ }
  return null;
}

export async function loadHistory(ctx, id, limit = 60) {
  const s = stateOf(id);
  if (s.ring.length >= limit) return s.ring.slice(-limit);
  try {
    const rows = await col(ctx, id, 'metrics')?.find({}, { sort: { ts: -1 }, limit }).toArray();
    if (rows?.length > s.ring.length) return rows.reverse().map(({ _id, instanceId, ...r }) => ({ ...r, ts: new Date(r.ts).toISOString() }));
  } catch { /* idem */ }
  return s.ring.slice(-limit);
}

/** Journal d'audit du module (30 j) + événement persisté. `target` ne contient jamais de secret. */
export async function audit(ctx, instance, action, target, result, userId) {
  try { await col(ctx, instance.id, 'actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target, result }); } catch { /* l'événement persisté reste */ }
  ctx.events.emit('windows.action', { action, target, result, by: userId ?? null }, { instanceId: instance.id, severity: 'info', persist: true });
}
