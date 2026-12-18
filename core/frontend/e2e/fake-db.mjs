// Base MongoDB factice en mémoire (sous-ensemble : _id/égalité, $lt, upsert, $set) pour les E2E de modules qui persistent via ctx.db.
export function fakeDb() {
  const cols = new Map();
  const match = (d, f) => Object.entries(f).every(([k, v]) => (v && typeof v === 'object' && !(v instanceof Date) ? (('$lt' in v ? d[k] < v.$lt : true) && ('$gte' in v ? d[k] >= v.$gte : true)) : d[k] === v));
  const make = () => {
    const rows = [];
    return {
      createIndex: async () => 'ok',
      findOne: async (f = {}) => structuredClone(rows.find((d) => match(d, f)) ?? null),
      find: (f = {}, opts = {}) => {
        let sortBy = null; let max = Infinity;
        const cur = { sort: (o) => { sortBy = Object.entries(o)[0]; return cur; }, limit: (n) => { max = n; return cur; },
          toArray: async () => { let r = rows.filter((d) => match(d, f)); if (sortBy) r = [...r].sort((a, b) => (a[sortBy[0]] > b[sortBy[0]] ? 1 : a[sortBy[0]] < b[sortBy[0]] ? -1 : 0) * sortBy[1]); const out = structuredClone(r.slice(0, max)); const pr = opts?.projection; if (pr) { const drop = Object.entries(pr).filter(([, v]) => v === 0).map(([k]) => k); for (const d of out) for (const k of drop) delete d[k]; } return out; } };
        return cur;
      },
      deleteOne: async (f = {}) => { const i = rows.findIndex((d) => match(d, f)); if (i >= 0) rows.splice(i, 1); return {}; },
      insertOne: async (d) => { rows.push(structuredClone(d)); return { insertedId: d._id }; },
      deleteMany: async (f = {}) => { for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], f)) rows.splice(i, 1); return {}; },
      updateOne: async (f, u, o = {}) => {
        let d = rows.find((x) => match(x, f));
        if (!d) { if (!o.upsert) return { matchedCount: 0 }; d = Object.fromEntries(Object.entries(f).filter(([, v]) => typeof v !== 'object')); rows.push(d); }
        Object.assign(d, structuredClone(u.$set ?? {}));
        return { matchedCount: 1 };
      },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); }, listCollections: () => ({ toArray: async () => [] }) };
}
