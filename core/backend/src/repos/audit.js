// Journal d'audit (collection audit_logs). Jamais de secret : `meta` est filtré par liste blanche de clés.
const META_KEYS = new Set(['fields', 'role', 'from', 'to', 'reason', 'section', 'channel', 'username', 'email', 'isActive', 'allowedModules', 'tier', 'state', 'satelliteId']);

export function sanitizeMeta(meta = {}) {
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (!META_KEYS.has(k)) continue;
    out[k] = typeof v === 'string' ? v.slice(0, 200) : Array.isArray(v) ? v.slice(0, 50).map((x) => String(x).slice(0, 60)) : v;
  }
  return out;
}

export function createAuditRepo(db) {
  const col = db.collection('audit_logs');
  return {
    insert: (doc) => col.insertOne({ ...doc, meta: sanitizeMeta(doc.meta) }),
    async list({ before, action, actor, limit = 50 } = {}) {
      const q = {};
      if (before) q.ts = { $lt: new Date(before) };
      if (action) q.action = { $regex: `^${String(action).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` };
      if (actor) q.actorEmail = String(actor).toLowerCase();
      return col.find(q).sort({ ts: -1 }).limit(Math.min(Math.max(limit, 1), 200)).toArray();
    },
  };
}
