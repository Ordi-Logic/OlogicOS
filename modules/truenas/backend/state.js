// État en mémoire par instance (dernier snapshot, anneau d'historique, mémoire des alertes) + persistance best-effort (ctx.db).
const MAX_RING = 120;
const MAX_INSTANCES = 200;
const POOL_USAGE_EVERY_MS = 5 * 60_000;
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) {
    if (states.size >= MAX_INSTANCES) states.delete(states.keys().next().value);
    s = { snapshot: null, ring: [], lastAt: 0, failures: 0, prevStatus: null, purgeAt: 0, usageAt: 0, running: null, prev: null, slow: null, slowAt: 0, datasets: null, datasetsAt: 0, lock: Promise.resolve() };
    states.set(id, s);
  }
  return s;
}
export const forget = (id) => states.delete(id);

export function pushSample(id, sample) {
  const s = stateOf(id);
  s.ring.push(sample);
  if (s.ring.length > MAX_RING) s.ring.shift();
}

/** Sérialise les actions qui modifient l'état d'une même instance. */
export function withLock(id, fn) {
  const s = stateOf(id);
  const run = s.lock.then(fn, fn);
  s.lock = run.catch(() => {});
  return run;
}

const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };
const DAY = 86_400_000;

export async function persistSnapshot(ctx, id, snapshot, sample) {
  const s = stateOf(id);
  try {
    await col(ctx, id, 'samples')?.insertOne({ ...sample, ts: new Date(sample.ts) });
    await col(ctx, id, 'state')?.updateOne({ key: 'last' }, { $set: { value: snapshot, ts: new Date(snapshot.ts) } }, { upsert: true });
    // Historique d'occupation : un document par pool toutes les 5 min.
    if (Date.now() - s.usageAt >= POOL_USAGE_EVERY_MS && snapshot.pools?.length) {
      s.usageAt = Date.now();
      const docs = snapshot.pools.map((p) => ({ ts: new Date(snapshot.ts), pool: p.name, size: p.size, allocated: p.allocated, free: p.free, pct: p.pct, fragmentation: p.fragmentation, status: p.status }));
      await col(ctx, id, 'pool_usage')?.insertMany(docs);
    }
    if (Date.now() - s.purgeAt > 3_600_000) { // purge horaire
      s.purgeAt = Date.now();
      await col(ctx, id, 'samples')?.deleteMany({ ts: { $lt: new Date(Date.now() - 7 * DAY) } });
      await col(ctx, id, 'pool_usage')?.deleteMany({ ts: { $lt: new Date(Date.now() - 90 * DAY) } });
      await col(ctx, id, 'actions')?.deleteMany({ ts: { $lt: new Date(Date.now() - 30 * DAY) } });
    }
  } catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'truenas: persistance ignorée'); }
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

export async function loadHistory(ctx, id, limit = 60) {
  const s = stateOf(id);
  if (s.ring.length) return s.ring.slice(-limit);
  try {
    const rows = await col(ctx, id, 'samples')?.find({}, { sort: { ts: -1 }, limit }).toArray();
    if (rows?.length) return rows.reverse().map(({ _id, instanceId, ...r }) => ({ ...r, ts: new Date(r.ts).toISOString() }));
  } catch { /* idem */ }
  return [];
}

/** Historique d'occupation d'un pool sur `days` jours (≤ 90), ≤ 600 points. */
export async function loadPoolHistory(ctx, id, pool, days = 7) {
  try {
    const since = new Date(Date.now() - days * DAY);
    const rows = await col(ctx, id, 'pool_usage')?.find({ pool, ts: { $gte: since } }, { sort: { ts: -1 }, limit: 600 }).toArray();
    return (rows ?? []).reverse().map((r) => ({ ts: new Date(r.ts).toISOString(), pct: r.pct, allocated: r.allocated, size: r.size, status: r.status }));
  } catch { return []; }
}

/** Audit : collection durable + événement persisté. `target` ne contient jamais de secret (noms, ids). */
export async function audit(ctx, instance, action, target, result, userId) {
  try { await col(ctx, instance.id, 'actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target, result }); } catch { /* l'événement persisté reste */ }
  ctx.events.emit('truenas.action', { action, target, result }, { instanceId: instance.id, severity: 'info', persist: true });
}
