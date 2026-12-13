// État en mémoire par instance (store maindata, snapshot, anneau d'échantillons, mémoire des alertes).
// La persistance (ctx.db → mod_qbittorrent_*) est best-effort : si elle est indisponible, le module reste fonctionnel.
import { createStore } from './parse.js';

const MAX_RING = 360;
const MAX_INSTANCES = 200;
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) {
    if (states.size >= MAX_INSTANCES) states.delete(states.keys().next().value);
    s = { store: createStore(), snapshot: null, ring: [], lastAt: 0, failures: 0, prevStatus: null, purgeAt: 0, running: null, torrentStates: null, connection: null, lowDisk: false };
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
const BIG = 2000;

export async function persistSnapshot(ctx, id, snapshot, sample) {
  const s = stateOf(id);
  try {
    await col(ctx, id, 'samples')?.insertOne({ ...sample, ts: new Date(sample.ts) });
    // Inventaire volumineux : on ne persiste que le résumé (le détail se recharge à la collecte suivante).
    const value = snapshot.torrents.length > BIG ? { ...snapshot, torrents: [] } : snapshot;
    await col(ctx, id, 'state')?.updateOne({ key: 'last' }, { $set: { value, ts: new Date(snapshot.ts) } }, { upsert: true });
    if (Date.now() - s.purgeAt > 3_600_000) { // purge horaire (pas d'index TTL via le scope)
      s.purgeAt = Date.now();
      await col(ctx, id, 'samples')?.deleteMany({ ts: { $lt: new Date(Date.now() - 7 * 86_400_000) } });
      await col(ctx, id, 'actions')?.deleteMany({ ts: { $lt: new Date(Date.now() - 30 * 86_400_000) } });
    }
  } catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'qbittorrent: persistance ignorée'); }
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

export async function loadHistory(ctx, id, limit = 120) {
  const s = stateOf(id);
  if (s.ring.length >= Math.min(limit, 5)) return s.ring.slice(-limit);
  try {
    const rows = await col(ctx, id, 'samples')?.find({}, { sort: { ts: -1 }, limit }).toArray();
    if (rows?.length) return rows.reverse().map(({ _id, instanceId, ...r }) => ({ ...r, ts: new Date(r.ts).toISOString() }));
  } catch { /* idem */ }
  return s.ring.slice(-limit);
}

/** Audit : collection durable + événement persisté. `target` : hashes tronqués, jamais d'URL ni de secret. */
export async function audit(ctx, instance, action, target, result, userId) {
  try { await col(ctx, instance.id, 'actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target, result }); } catch { /* best-effort */ }
  ctx.events.emit('qbittorrent.action', { action, target, result }, { instanceId: instance.id, severity: 'info', persist: true });
}
