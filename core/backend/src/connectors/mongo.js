import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { ConnectorError, redact } from './errors.js';

/**
 * Accès à une base MongoDB EXTERNE (≠ ctx.db qui est la base interne du cœur, isolée par module).
 * target : { uri, db?, timeoutMs? }. Clients poolés par URI, fermés après `idleMs` d'inactivité.
 */
export function createMongoConnector({ idleMs = 60_000, defaultTimeoutMs = 5000, clientFactory = (uri, opts) => new MongoClient(uri, opts) } = {}) {
  const pool = new Map();

  function validate(t) {
    if (typeof t?.uri !== 'string' || !/^mongodb(\+srv)?:\/\//.test(t.uri)) throw new ConnectorError('INVALID_TARGET', 'uri mongodb:// ou mongodb+srv:// requise');
  }

  async function client(t) {
    validate(t);
    const key = createHash('sha256').update(`${t.uri}|${t.timeoutMs ?? ''}`).digest('hex');
    let e = pool.get(key);
    if (!e) {
      const timeout = t.timeoutMs ?? defaultTimeoutMs;
      const c = clientFactory(t.uri, { serverSelectionTimeoutMS: timeout, connectTimeoutMS: timeout, maxPoolSize: 5 });
      e = { c, connecting: c.connect().catch((err) => { pool.delete(key); throw err; }), timer: null, key };
      pool.set(key, e);
    }
    clearTimeout(e.timer);
    try { await e.connecting; } catch (err) { throw new ConnectorError(/auth/i.test(err.message) ? 'AUTH' : 'CONNECT', redact(`MongoDB : ${err.message}`), { cause: err }); }
    return e;
  }

  const schedule = (e) => {
    e.timer = setTimeout(() => { pool.delete(e.key); e.c.close().catch(() => {}); }, idleMs);
    e.timer.unref?.();
  };

  return {
    /** Exécute fn(db) sur la base ciblée (target.db ou celle de l'URI). */
    async withDb(target, fn) {
      const e = await client(target);
      try { return await fn(e.c.db(target.db)); } finally { schedule(e); }
    },
    async ping(target) {
      return this.withDb(target, async (db) => { const t0 = Date.now(); await db.command({ ping: 1 }); return { ok: true, ms: Date.now() - t0 }; });
    },
    async close() {
      await Promise.all([...pool.values()].map((e) => { clearTimeout(e.timer); return e.c.close().catch(() => {}); }));
      pool.clear();
    },
  };
}
