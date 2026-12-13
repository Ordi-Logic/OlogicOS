// Historique SMS / CDR dans MongoDB (collections mod_voip_ms_messages / _calls, filtre instanceId imposé par le scope).
// Idempotent : upsert sur (instanceId, id) → polling, webhook et envoi ne créent jamais de doublon.
const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };

/** Index uniques (dédup) — best-effort, appelé à l'enregistrement du module. */
export async function ensureIndexes(ctx) {
  if (!ctx.db) return;
  const run = async (name, spec, opts) => { try { await ctx.db.collection(name).createIndex(spec, opts); } catch (e) { ctx.logger?.warn?.({ collection: name, err: e.code ?? 'db' }, 'voip-ms: index non créé'); } };
  await run('messages', { instanceId: 1, id: 1 }, { unique: true, name: 'instance_id_unique' });
  await run('messages', { instanceId: 1, date: -1 }, { name: 'instance_date' });
  await run('messages', { instanceId: 1, contact: 1, date: -1 }, { name: 'instance_contact_date' });
  await run('calls', { instanceId: 1, uniqueid: 1 }, { unique: true, name: 'instance_uniqueid_unique' });
}

/** Insère les messages absents ; retourne uniquement ceux réellement nouveaux. */
export async function upsertMessages(ctx, instanceId, msgs) {
  const c = col(ctx, instanceId, 'messages');
  if (!c) return [];
  const fresh = [];
  for (const m of msgs) {
    const { id, ...rest } = m;
    const r = await c.updateOne({ id }, { $setOnInsert: rest }, { upsert: true });
    if (r?.upsertedCount > 0 || r?.upsertedId) fresh.push(m);
  }
  return fresh;
}

export async function latestMessageDate(ctx, instanceId) {
  const rows = await col(ctx, instanceId, 'messages')?.find({}, { sort: { date: -1 }, limit: 1 }).toArray();
  return rows?.[0]?.date ? new Date(rows[0].date) : null;
}

const clean = ({ _id, instanceId, ...r }) => ({ ...r, date: new Date(r.date).toISOString() });

/** Derniers messages (récent → ancien), filtres exacts côté base, texte côté JS. */
export async function listMessages(ctx, instanceId, { contact, did, direction, q, before, limit = 50 } = {}) {
  const f = {};
  if (contact) f.contact = contact;
  if (did) f.did = did;
  if (direction) f.direction = direction;
  if (before) f.date = { $lt: new Date(before) };
  let rows = (await col(ctx, instanceId, 'messages')?.find(f, { sort: { date: -1 }, limit: q ? 2000 : limit }).toArray()) ?? [];
  if (q) { const n = q.toLowerCase(); rows = rows.filter((r) => String(r.message).toLowerCase().includes(n)); }
  return rows.slice(0, limit).map(clean);
}

/** Fils regroupés par contact (sur les 2000 derniers messages). */
export async function listConversations(ctx, instanceId, { q } = {}) {
  const rows = (await col(ctx, instanceId, 'messages')?.find({}, { sort: { date: -1 }, limit: 2000 }).toArray()) ?? [];
  const needle = q?.toLowerCase();
  const map = new Map();
  for (const r of rows) {
    let t = map.get(r.contact);
    if (!t) { t = { contact: r.contact, did: r.did, last: clean(r), count: 0, matches: !needle }; map.set(r.contact, t); }
    t.count++;
    if (needle && (String(r.message).toLowerCase().includes(needle) || r.contact.includes(needle))) t.matches = true;
  }
  return [...map.values()].filter((t) => t.matches).map(({ matches, ...t }) => t);
}

export async function upsertCalls(ctx, instanceId, calls) {
  const c = col(ctx, instanceId, 'calls');
  if (!c) return 0;
  let n = 0;
  for (const call of calls) {
    const { uniqueid, ...rest } = call;
    const r = await c.updateOne({ uniqueid }, { $setOnInsert: rest }, { upsert: true });
    if (r?.upsertedCount > 0 || r?.upsertedId) n++;
  }
  return n;
}

export async function listCalls(ctx, instanceId, { filter = 'all', limit = 50 } = {}) {
  const f = {};
  if (filter === 'in' || filter === 'out') f.direction = filter;
  if (filter === 'missed') { f.direction = 'in'; f.answered = false; }
  const rows = (await col(ctx, instanceId, 'calls')?.find(f, { sort: { date: -1 }, limit }).toArray()) ?? [];
  return rows.map(clean);
}
