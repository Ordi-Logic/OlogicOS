// État en mémoire par instance (snapshot, anneau d'historique, compteurs) + persistance Mongo best-effort via ctx.db.
const MAX_RING = 120;
const MAX_INSTANCES = 200;
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) {
    if (states.size >= MAX_INSTANCES) states.delete(states.keys().next().value);
    s = { snapshot: null, ring: [], lastAt: 0, failures: 0, prevStatus: null, purgeAt: 0, running: null, counters: new Map(), slow: null, slowAt: 0, slowRunning: null, wan: new Map(), tunnels: new Map(), poeFault: new Set(), cap: null, net: null, netSig: null, snmpTables: null, snmpTablesAt: 0, snmpNb: null, snmpNbAt: 0, neighSig: null };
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

export async function persistSnapshot(ctx, id, snapshot, sample, modelId) {
  const s = stateOf(id);
  try {
    await col(ctx, id, 'samples')?.insertOne({ ...sample, ts: new Date(sample.ts) });
    await col(ctx, id, 'state')?.updateOne({ key: 'last' }, { $set: { value: snapshot, ts: new Date(snapshot.ts) } }, { upsert: true });
    // Suivi d'usage des modèles (empêche la suppression d'un modèle utilisé) : purgé avec l'instance.
    if (modelId) await col(ctx, id, 'usage')?.updateOne({ modelId }, { $set: { ts: new Date() } }, { upsert: true });
    if (Date.now() - s.purgeAt > 3_600_000) {
      s.purgeAt = Date.now();
      await col(ctx, id, 'samples')?.deleteMany({ ts: { $lt: new Date(Date.now() - 7 * 86_400_000) } });
      await col(ctx, id, 'actions')?.deleteMany({ ts: { $lt: new Date(Date.now() - 30 * 86_400_000) } });
    }
  } catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'network-devices: persistance ignorée'); }
}

/** Inventaire réseau détaillé (pools, baux, ARP, hôtes résolus) : Mongo `network` (clé `last`), hors du snapshot pour le garder léger. */
export async function persistNetwork(ctx, id, net) {
  try { await col(ctx, id, 'network')?.updateOne({ key: 'last' }, { $set: { value: net, ts: new Date(net.at) } }, { upsert: true }); } catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'network-devices: inventaire non persisté'); }
}
export async function loadNetwork(ctx, id) {
  const s = stateOf(id);
  if (s.net) return s.net;
  try { const doc = await col(ctx, id, 'network')?.findOne({ key: 'last' }); if (doc?.value) { s.net = doc.value; return s.net; } } catch { /* base indisponible */ }
  return null;
}

export async function modelInUse(ctx, modelId) {
  try { return (await ctx.db.collection('usage').countDocuments({ modelId })) > 0; } catch { return false; }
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
  try { await col(ctx, instance.id, 'actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target, result }); } catch { /* l'événement persisté reste */ }
  ctx.events.emit('network-devices.action', { action, target, result }, { instanceId: instance.id, severity: 'info', persist: true });
}
