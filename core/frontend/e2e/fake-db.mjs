// Base MongoDB factice en mémoire (sous-ensemble : _id/égalité, $lt, upsert, $set) pour les E2E de modules qui persistent via ctx.db.
export function fakeDb() {
  const cols = new Map();
  const match = (d, f) => Object.entries(f).every(([k, v]) => (v && typeof v === 'object' && !(v instanceof Date) ? ('$lt' in v ? d[k] < v.$lt : true) : d[k] === v));
  const make = () => {
    const rows = [];
    return {
      createIndex: async () => 'ok',
      findOne: async (f = {}) => structuredClone(rows.find((d) => match(d, f)) ?? null),
      find: (f = {}) => ({ toArray: async () => structuredClone(rows.filter((d) => match(d, f))) }),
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
