// État par instance : snapshot, anneau d'historique, compteurs, cache des mises à jour, verrou des opérations paquets.
// Persistance Mongo best-effort via ctx.db (collections mod_linux_host_monitor_{samples,state,actions}).
const MAX_RING = 120;
const MAX_INSTANCES = 200;
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) {
    if (states.size >= MAX_INSTANCES) states.delete(states.keys().next().value);
    s = {
      snapshot: null, ring: [], lastAt: 0, failures: 0, prevStatus: null, running: null, purgeAt: 0,
      prevCpu: null, prevNet: null, prevIo: null, prevAt: 0,
      diskHigh: new Set(), failedUnits: new Set(), rebootRequired: null,
      updates: null, updatesAt: 0, updatesRunning: null, pkgBusy: null, applyRun: null,
    };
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

const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };

export async function persistSnapshot(ctx, id, snapshot, sample) {
  const s = stateOf(id);
  try {
    await col(ctx, id, 'samples')?.insertOne({ ...sample, ts: new Date(sample.ts) });
    await col(ctx, id, 'state')?.updateOne({ key: 'last' }, { $set: { value: snapshot, ts: new Date(snapshot.ts) } }, { upsert: true });
    if (Date.now() - s.purgeAt > 3_600_000) {
      s.purgeAt = Date.now();
      await col(ctx, id, 'samples')?.deleteMany({ ts: { $lt: new Date(Date.now() - 7 * 86_400_000) } });
      await col(ctx, id, 'actions')?.deleteMany({ ts: { $lt: new Date(Date.now() - 30 * 86_400_000) } });
    }
  } catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'linux-host-monitor: persistance ignorée'); }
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

export async function persistUpdates(ctx, id, updates) {
  try { await col(ctx, id, 'state')?.updateOne({ key: 'updates' }, { $set: { value: updates, ts: new Date() } }, { upsert: true }); } catch { /* best-effort */ }
}
export async function loadUpdates(ctx, id) {
  const s = stateOf(id);
  if (s.updates) return s.updates;
  try {
    const doc = await col(ctx, id, 'state')?.findOne({ key: 'updates' });
    if (doc?.value) { s.updates = doc.value; return s.updates; }
  } catch { /* base indisponible */ }
  return null;
}

/** Journal d'audit (30 j) + événement persisté. `target` ne contient jamais de secret. */
export async function audit(ctx, instance, action, target, result, userId) {
  try { await col(ctx, instance.id, 'actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target, result }); } catch { /* l'événement persisté reste */ }
  ctx.events.emit('linux-host-monitor.action', { action, target, result }, { instanceId: instance.id, severity: 'info', persist: true });
}
