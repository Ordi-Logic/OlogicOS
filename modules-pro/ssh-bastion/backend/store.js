// Persistance best-effort (ctx.db) avec repli mémoire : audit, snippets, favoris/récents.
// Collections mod_ssh_bastion_{audit,snippets,favorites}. Le transcript n'est jamais renvoyé par les listes.
import { randomUUID } from 'node:crypto';

const AUDIT_TTL_DAYS = 90;
const mem = { audit: [], snippets: null, favorites: new Map() };
const col = (ctx, name) => { try { return ctx.db?.collection(name) ?? null; } catch { return null; } };
const clean = (d) => { if (!d) return d; const { _id, ...rest } = d; return rest; };

export const SEED_SNIPPETS = [
  ['linux', 'Journal d\'un service', 'journalctl -xeu <service> --no-pager | tail -n 100'],
  ['linux', 'Espace disque', 'df -hT -x tmpfs -x devtmpfs'],
  ['linux', 'Processus gourmands', 'ps aux --sort=-%cpu | head -n 15'],
  ['linux', 'Services en échec', 'systemctl --failed'],
  ['linux', 'Ports en écoute', 'ss -tulpn'],
  ['cisco-ios', 'Interfaces (résumé)', 'show ip interface brief'],
  ['cisco-ios', 'Configuration courante', 'show running-config'],
  ['cisco-ios', 'VLAN', 'show vlan brief'],
  ['cisco-ios', 'Table MAC', 'show mac address-table'],
  ['cisco-ios', 'Voisins LLDP', 'show lldp neighbors detail'],
  ['proxmox-zfs', 'État des pools ZFS', 'zpool status -v'],
  ['proxmox-zfs', 'Datasets ZFS', 'zfs list -o name,used,avail,mountpoint'],
  ['proxmox-zfs', 'Invités Proxmox', 'qm list; pct list'],
  ['proxmox-zfs', 'Statut du cluster', 'pvecm status'],
  ['docker-k3s', 'Conteneurs Docker', 'docker ps --format "table {{.Names}}\\t{{.Status}}\\t{{.Image}}"'],
  ['docker-k3s', 'Pods Kubernetes', 'kubectl get pods -A'],
  ['docker-k3s', 'Nœuds Kubernetes', 'kubectl get nodes -o wide'],
  ['docker-k3s', 'Événements récents', 'kubectl get events -A --sort-by=.lastTimestamp | tail -n 30'],
].map(([env, title, command], i) => ({ id: `seed-${i + 1}`, env, title, command, runDirect: !/<[a-z]+>/.test(command), builtin: true }));

// ── Audit ────────────────────────────────────────────────────────────────────────────────────
export async function auditStart(ctx, doc) {
  mem.audit.push(doc);
  if (mem.audit.length > 200) mem.audit.shift();
  try { await col(ctx, 'audit')?.insertOne({ ...doc }); } catch { /* repli mémoire */ }
}
export async function auditEnd(ctx, sessionId, patch) {
  const m = mem.audit.find((d) => d.sessionId === sessionId);
  if (m) Object.assign(m, patch);
  try { await col(ctx, 'audit')?.updateOne({ sessionId }, { $set: patch }); } catch { /* repli mémoire */ }
}
/** Liste (sans transcript), plus récentes d'abord. `userId` filtre pour un non-admin. */
export async function auditList(ctx, { userId, limit = 50 } = {}) {
  const filter = userId ? { userId } : {};
  try {
    const c = col(ctx, 'audit');
    if (c) return (await c.find(filter, { projection: { transcript: 0 } }).sort({ startedAt: -1 }).limit(limit).toArray()).map(clean);
  } catch { /* repli */ }
  return mem.audit.filter((d) => !userId || d.userId === userId).slice(-limit).reverse().map(({ transcript, ...d }) => d);
}
export async function auditGet(ctx, sessionId) {
  try { const c = col(ctx, 'audit'); if (c) { const d = await c.findOne({ sessionId }); if (d) return clean(d); } } catch { /* repli */ }
  return mem.audit.find((d) => d.sessionId === sessionId) ?? null;
}
export async function purge(ctx) {
  const limit = new Date(Date.now() - AUDIT_TTL_DAYS * 86_400_000);
  mem.audit = mem.audit.filter((d) => new Date(d.startedAt) >= limit);
  try { await col(ctx, 'audit')?.deleteMany({ startedAt: { $lt: limit } }); } catch { /* best-effort */ }
}

// ── Snippets ─────────────────────────────────────────────────────────────────────────────────
export async function snippetsList(ctx) {
  try {
    const c = col(ctx, 'snippets');
    if (c) {
      if ((await c.countDocuments({})) === 0) await c.insertMany(SEED_SNIPPETS.map((s) => ({ ...s })));
      return (await c.find({}).sort({ env: 1, title: 1 }).toArray()).map(clean);
    }
  } catch { /* repli */ }
  mem.snippets ??= SEED_SNIPPETS.map((s) => ({ ...s }));
  return mem.snippets;
}
export async function snippetUpsert(ctx, s) {
  const doc = { id: s.id ?? randomUUID(), env: s.env, title: s.title, command: s.command, runDirect: s.runDirect === true, builtin: false };
  try {
    const c = col(ctx, 'snippets');
    if (c) { await snippetsList(ctx); await c.updateOne({ id: doc.id }, { $set: doc }, { upsert: true }); return doc; }
  } catch { /* repli */ }
  mem.snippets ??= SEED_SNIPPETS.map((x) => ({ ...x }));
  const i = mem.snippets.findIndex((x) => x.id === doc.id);
  if (i >= 0) mem.snippets[i] = doc; else mem.snippets.push(doc);
  return doc;
}
export async function snippetDelete(ctx, id) {
  try { const c = col(ctx, 'snippets'); if (c) { await c.deleteOne({ id }); return; } } catch { /* repli */ }
  mem.snippets = (mem.snippets ?? []).filter((x) => x.id !== id);
}

// ── Favoris / récents par utilisateur ────────────────────────────────────────────────────────
const emptyPrefs = () => ({ favorites: [], recents: [] });
export async function prefsGet(ctx, userId) {
  try { const c = col(ctx, 'favorites'); if (c) { const d = await c.findOne({ userId }); return d ? { favorites: d.favorites ?? [], recents: d.recents ?? [] } : emptyPrefs(); } } catch { /* repli */ }
  return mem.favorites.get(userId) ?? emptyPrefs();
}
export async function prefsSet(ctx, userId, patch) {
  const cur = await prefsGet(ctx, userId);
  const next = { favorites: patch.favorites ?? cur.favorites, recents: patch.recents ?? cur.recents };
  mem.favorites.set(userId, next);
  try { await col(ctx, 'favorites')?.updateOne({ userId }, { $set: { userId, ...next } }, { upsert: true }); } catch { /* repli */ }
  return next;
}
export async function pushRecent(ctx, userId, targetId) {
  const cur = await prefsGet(ctx, userId);
  return prefsSet(ctx, userId, { recents: [targetId, ...cur.recents.filter((x) => x !== targetId)].slice(0, 10) });
}
export const _resetForTests = () => { mem.audit = []; mem.snippets = null; mem.favorites.clear(); };
