// Accès aux bases attachées au site : identifiants via `ctx.databases.resolve` (backend seul, jamais renvoyés/journalisés/émis),
// exécution via `ctx.connectors` (jamais de pilote importé ici). Erreurs ramenées à des codes génériques.
import { DslError } from './where-dsl.js';

export const MAX_ROWS = 1000;
export const MAX_TIMEOUT_MS = 5000;
const CRED_TTL_MS = 30_000;
const CACHE_MAX = 200;
const ENGINE_CONNECTOR = { postgres: 'pg', mysql: 'mysql', mssql: 'mssql', mongodb: 'mongo' };

export class DataError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/** Code public d'une erreur interne : liste fermée, aucun détail de pilote ni d'hôte. */
export function publicCode(err) {
  if (err instanceof DataError || err instanceof DslError) return err.code;
  const c = String(err?.code ?? '');
  if (c === 'TIMEOUT') return 'DB_TIMEOUT';
  if (c === 'AUTH' || c === 'CONNECT' || c === 'INVALID_TARGET') return 'DB_UNAVAILABLE';
  return 'DB_ERROR';
}

/** Définition d'une base attachée (config) → valeurs bornées. */
export function normalizeDb(d) {
  const tables = (Array.isArray(d?.tables) ? d.tables : []).map((t) => ({
    name: String(t?.name ?? ''), columns: (Array.isArray(t?.columns) ? t.columns : []).map(String), key: t?.key ? String(t.key) : undefined,
  })).filter((t) => t.name && t.columns.length);
  return {
    alias: String(d?.alias ?? ''), dbInstanceId: String(d?.dbInstanceId ?? ''), database: d?.database ? String(d.database) : undefined, tables,
    maxRows: Math.min(Math.max(Number(d?.maxRows) || 100, 1), MAX_ROWS),
    timeoutMs: Math.min(Math.max(Number(d?.timeoutMs) || 3000, 500), MAX_TIMEOUT_MS),
  };
}

export function createDbAccess({ ctx, now = () => Date.now() }) {
  const creds = new Map();
  const cache = new Map();

  async function credsOf(id) {
    const hit = creds.get(id);
    if (hit && hit.exp > now()) return hit.v;
    if (!ctx.databases) throw new DataError('DB_UNAVAILABLE');
    const known = (await ctx.databases.list()).find((x) => x.sourceInstanceId === id);
    if (!known) throw new DataError('DB_SOURCE_NOT_FOUND');
    let v;
    try { v = await ctx.databases.resolve(id); } catch { throw new DataError('DB_SOURCE_NOT_FOUND'); }
    creds.set(id, { v, exp: now() + CRED_TTL_MS });
    return v;
  }

  function targetOf(c, db) {
    const base = { timeoutMs: db.timeoutMs };
    switch (c.engine) {
      case 'postgres': return { ...base, host: c.host, port: c.port, username: c.username, password: c.password, sslMode: c.sslMode, database: db.database };
      case 'mysql': return { ...base, host: c.host, port: c.port, username: c.username, password: c.password, sslEnabled: c.sslEnabled, ignoreSslErrors: c.ignoreSslErrors, database: db.database };
      case 'mssql': return { ...base, host: c.host, port: c.port, instanceName: c.instanceName, username: c.username, password: c.password, encrypt: c.encrypt, trustServerCertificate: c.trustServerCertificate, database: db.database };
      case 'mongodb': return { ...base, uri: c.uri, db: db.database };
      default: throw new DataError('DB_UNAVAILABLE');
    }
  }

  const rowsOf = (r) => ({ rows: r?.rows ?? [], affected: r?.affectedRows ?? (r?.rows?.length ?? 0) });

  async function execute(c, db, plan) {
    const conn = ctx.connectors?.[ENGINE_CONNECTOR[c.engine]];
    if (!conn) throw new DataError('DB_UNAVAILABLE');
    const target = targetOf(c, db);
    if (plan.kind === 'mongo') {
      return conn.withDb(target, async (mdb) => {
        const col = mdb.collection(plan.collection);
        const opts = { maxTimeMS: db.timeoutMs };
        switch (plan.op) {
          case 'find': {
            const docs = await col.find(plan.filter, { ...opts, projection: plan.projection }).sort(plan.sort).skip(plan.skip).limit(plan.limit).toArray();
            return { rows: docs, affected: docs.length };
          }
          case 'insertOne': { const r = await col.insertOne(plan.doc); return { rows: [{ ...plan.doc, _id: String(r.insertedId) }], affected: 1 }; }
          case 'updateOne': { const r = await col.updateOne(plan.filter, { $set: plan.set }); return { rows: [], affected: r.modifiedCount ?? r.matchedCount ?? 0, matched: r.matchedCount ?? 0 }; }
          case 'deleteOne': { const r = await col.deleteOne(plan.filter); return { rows: [], affected: r.deletedCount ?? 0, matched: r.deletedCount ?? 0 }; }
          case 'introspect': {
            const cols = await mdb.listCollections({}, { nameOnly: true }).toArray();
            const rows = [];
            for (const c of cols.slice(0, 200)) {
              if (c.name.startsWith('system.')) continue;
              const one = await mdb.collection(c.name).findOne({}, { maxTimeMS: db.timeoutMs });
              rows.push({ t: c.name, c: Object.keys(one ?? {}).join(',') });
            }
            return { rows, affected: rows.length };
          }
          default: throw new DataError('DB_ERROR');
        }
      });
    }
    const maxRows = plan.maxRows ?? db.maxRows;
    if (c.engine === 'postgres') return conn.withPool(target, async (p) => rowsOf(plan.write ? await p.query(plan.text, plan.values, { maxRows }) : await p.readOnlyQuery(plan.text, { values: plan.values, maxRows })));
    if (c.engine === 'mysql') return conn.withPool(target, async (p) => rowsOf(plan.write ? await p.query(plan.text, plan.values, { maxRows }) : await p.userQuery(plan.text, { readOnly: true, values: plan.values, maxRows })));
    return conn.withPool(target, async (p) => rowsOf(await p.query(plan.text, plan.values, { maxRows, rollback: !plan.write })));
  }

  return {
    /** Exécute un plan de query-builder sur la base attachée `db` (normalizeDb). `cacheSeconds` (0–300) : lecture seulement. */
    async run(db, plan, { cacheSeconds = 0 } = {}) {
      const cacheable = cacheSeconds > 0 && !plan.write && (plan.kind === 'sql' || plan.op === 'find');
      const key = cacheable ? `${db.dbInstanceId}|${db.database ?? ''}|${JSON.stringify(plan)}` : null;
      if (key) { const h = cache.get(key); if (h && h.exp > now()) return h.v; }
      try {
        const c = await credsOf(db.dbInstanceId);
        const v = await execute(c, db, plan);
        if (key) {
          if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
          cache.set(key, { v, exp: now() + Math.min(cacheSeconds, 300) * 1000 });
        }
        return v;
      } catch (err) { throw new DataError(publicCode(err)); }
    },
    /** Tables/collections et colonnes visibles du compte (aide à la saisie de la liste blanche) : requêtes fixes, lecture seule. */
    async introspect(db) {
      const engine = await this.engineOf(db);
      const SQLS = {
        postgres: "SELECT table_schema AS s, table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2, ordinal_position",
        mysql: 'SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position',
        mssql: 'SELECT TABLE_SCHEMA AS s, TABLE_NAME AS t, COLUMN_NAME AS c FROM INFORMATION_SCHEMA.COLUMNS ORDER BY 1, 2, ORDINAL_POSITION',
      };
      const plan = engine === 'mongodb' ? { kind: 'mongo', op: 'introspect' } : { kind: 'sql', engine, text: SQLS[engine], values: engine === 'mssql' ? {} : [], maxRows: 20_000 };
      const { rows } = await this.run({ ...db, maxRows: 20_000 }, plan);
      const tables = new Map();
      for (const r of rows) {
        const name = engine === 'mongodb' || !r.s || r.s === 'public' || r.s === 'dbo' ? r.t : `${r.s}.${r.t}`;
        if (!tables.has(name)) tables.set(name, []);
        if (engine === 'mongodb') tables.get(name).push(...String(r.c).split(',').filter(Boolean)); else tables.get(name).push(r.c);
      }
      const ID = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
      return [...tables].filter(([n]) => n.split('.').every((p) => ID.test(p))).slice(0, 500).map(([name, columns]) => ({ name, columns: columns.filter((c) => ID.test(c)).slice(0, 200) })).filter((t) => t.columns.length);
    },
    /** Moteur de la base attachée (pour choisir le dialecte). */
    async engineOf(db) { return (await credsOf(db.dbInstanceId)).engine; },
    /** Santé : `ok` | `down` (aucun détail). */
    async ping(db) {
      try {
        const c = await credsOf(db.dbInstanceId);
        const conn = ctx.connectors?.[ENGINE_CONNECTOR[c.engine]];
        await conn.ping(targetOf(c, db));
        return true;
      } catch { return false; }
    },
    forget() { creds.clear(); cache.clear(); },
  };
}
