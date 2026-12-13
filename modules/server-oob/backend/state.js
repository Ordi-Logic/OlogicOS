// État en mémoire par instance (snapshot, anneau d'historique, mode ventilateurs) + persistance Mongo best-effort via ctx.db.
const MAX_RING = 120;
const MAX_INSTANCES = 200;
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) {
    if (states.size >= MAX_INSTANCES) states.delete(states.keys().next().value);
    s = {
      snapshot: null, ring: [], lastAt: 0, failures: 0, prevStatus: null, slow: null, purgeAt: 0, running: null,
      fan: { mode: 'auto', pct: null, latched: false, pending: false, since: null }, fanLoaded: false,
      blind: 0, hot: false, faultPsu: new Set(), selAt: 0,
    };
    states.set(id, s);
  }
  return s;
}

export function pushSample(id, sample) {
  const s = stateOf(id);
  s.ring.push(sample);
  if (s.ring.length > MAX_RING) s.ring.shift();
}

export const forget = (id) => states.delete(id);

const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };

/** Recharge le mode ventilateurs persisté (survit à un redémarrage : un mode manuel doit rester surveillé). */
export async function loadFan(ctx, id) {
  const s = stateOf(id);
  if (s.fanLoaded) return s.fan;
  s.fanLoaded = true;
  try {
    const doc = await col(ctx, id, 'state')?.findOne({ key: 'fan' });
    if (doc?.value && (doc.value.mode === 'manual' || doc.value.mode === 'auto')) s.fan = { ...s.fan, ...doc.value };
  } catch { /* base indisponible : on repart en auto */ }
  return s.fan;
}

export async function saveFan(ctx, id) {
  const s = stateOf(id);
  try { await col(ctx, id, 'state')?.updateOne({ key: 'fan' }, { $set: { value: s.fan, ts: new Date() } }, { upsert: true }); }
  catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'server-oob: état ventilateurs non persisté'); }
}

export async function persistSnapshot(ctx, id, snapshot, sample) {
  const samples = col(ctx, id, 'samples');
  const st = col(ctx, id, 'state');
  const s = stateOf(id);
  try {
    await samples?.insertOne({ ...sample, ts: new Date(sample.ts) });
    await st?.updateOne({ key: 'last' }, { $set: { value: snapshot, ts: new Date(snapshot.ts) } }, { upsert: true });
    if (Date.now() - s.purgeAt > 3_600_000) { // purge horaire (pas d'index TTL via le scope)
      s.purgeAt = Date.now();
      await samples?.deleteMany({ ts: { $lt: new Date(Date.now() - 7 * 86_400_000) } });
      await col(ctx, id, 'actions')?.deleteMany({ ts: { $lt: new Date(Date.now() - 30 * 86_400_000) } });
    }
  } catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'server-oob: persistance ignorée'); }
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

export async function audit(ctx, instance, action, target, result, userId) {
  try {
    await col(ctx, instance.id, 'actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target, result });
  } catch { /* l'audit durable reste l'événement persisté */ }
  ctx.events.emit('server-oob.action', { action, target, result }, { instanceId: instance.id, severity: 'info', persist: true });
}
