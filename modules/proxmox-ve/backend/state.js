// État en mémoire par instance (dernier snapshot, anneau d'historique, mémoire des alertes).
// La persistance Mongo (ctx.db) est best-effort : si elle est indisponible, ce module reste fonctionnel.
const MAX_RING = 120;
const MAX_INSTANCES = 200;
const MAX_SEEN = 500;
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) {
    if (states.size >= MAX_INSTANCES) states.delete(states.keys().next().value);
    s = { snapshot: null, ring: [], lastAt: 0, failures: 0, prevStatus: null, slow: null, purgeAt: 0, running: null, activeStorage: new Set(), seenTasks: null, recent: new Map(), updates: null, updatesAt: 0, installs: new Map(), installsLoaded: false, kv: new Map() };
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

/** Mémorise une action du module sur un vmid (évite de signaler un arrêt voulu comme « inattendu »). */
export function noteAction(id, vmid) {
  const s = stateOf(id);
  s.recent.set(Number(vmid), Date.now());
  if (s.recent.size > MAX_SEEN) s.recent.delete(s.recent.keys().next().value);
}

export function rememberTasks(id, upids) {
  const s = stateOf(id);
  s.seenTasks = new Set([...(s.seenTasks ?? []), ...upids].slice(-MAX_SEEN));
}

const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };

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
  } catch (e) { ctx.logger?.warn?.({ err: e.code ?? 'db' }, 'proxmox-ve: persistance ignorée'); }
}

export async function loadLatest(ctx, id) {
  const s = stateOf(id);
  if (s.snapshot) return s.snapshot;
  try {
    const doc = await col(ctx, id, 'state')?.findOne({ key: 'last' });
    if (doc?.value) { s.snapshot = doc.value; return s.snapshot; }
  } catch { /* base indisponible : pas d'historique */ }
  return null;
}

/** Petites valeurs durables de l'instance (liste des mises à jour, clés d'hôte épinglées, installations ouvertes). Mémoire d'abord, Mongo en best-effort. */
export async function loadValue(ctx, id, key) {
  const { kv } = stateOf(id);
  if (kv.has(key)) return kv.get(key);
  try {
    const doc = await col(ctx, id, 'state')?.findOne({ key });
    if (doc?.value !== undefined && doc?.value !== null) { kv.set(key, doc.value); return doc.value; }
  } catch { /* base indisponible */ }
  return null;
}

export async function saveValue(ctx, id, key, value) {
  stateOf(id).kv.set(key, value);
  try { await col(ctx, id, 'state')?.updateOne({ key }, { $set: { value, ts: new Date() } }, { upsert: true }); } catch { /* idem */ }
}

export async function dropValue(ctx, id, key) {
  stateOf(id).kv.delete(key);
  try { await col(ctx, id, 'state')?.deleteMany({ key }); } catch { /* idem */ }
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
  ctx.events.emit('proxmox-ve.action', { action, target, result }, { instanceId: instance.id, severity: 'info', persist: true });
}
