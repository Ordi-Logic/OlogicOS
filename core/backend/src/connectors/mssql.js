import { createHash } from 'node:crypto';
import { lazyDriver } from './lazy.js';
import { ConnectorError, assertHost, assertPort, redact } from './errors.js';

const INSTANCE_RE = /^[A-Za-z0-9_$#-]{1,64}$/;
const DB_RE = /^[^\u0000-\u001f\]\[;'"`\\]{1,128}$/;
const PARAM_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const loadSql = lazyDriver('mssql', () => import('mssql'));
const typesOf = (sql) => ({ int: sql.Int, bigint: sql.BigInt, bit: sql.Bit, float: sql.Float, nvarchar: sql.NVarChar, datetime: sql.DateTime2 });

/** Convertit une erreur du driver en ConnectorError (le message brut n'est jamais exposé par les modules). */
export function mapError(err) {
  if (err instanceof ConnectorError) return err;
  const raw = String(err?.message ?? err);
  const c = err?.code;
  let code = 'MSSQL_ERROR';
  if (c === 'ELOGIN' || err?.number === 18456) code = 'AUTH';
  else if (c === 'ETIMEOUT' || c === 'ETIMEDOUT' || c === 'ECANCEL') code = 'TIMEOUT';
  else if (/certificate|self[- ]signed|TLS|SSL/i.test(raw)) code = 'TLS';
  else if (c === 'ESOCKET' || c === 'ECONNREFUSED' || c === 'ENOTFOUND' || c === 'EINSTLOOKUP' || c === 'ECONNRESET' || c === 'EHOSTUNREACH' || c === 'ECONNCLOSED') code = 'CONNECT';
  else if (err?.name === 'ConnectionError') code = 'CONNECT';
  const e = new ConnectorError(code, redact(`SQL Server : ${raw}`), { cause: err });
  if (typeof err?.number === 'number') e.number = err.number;
  return e;
}

function toInput(value, sql) {
  if (value && typeof value === 'object' && 'value' in value && 'type' in value) {
    const t = typesOf(sql)[value.type];
    if (!t) throw new ConnectorError('INVALID_TARGET', 'type de paramètre inconnu');
    return [t, value.value];
  }
  if (typeof value === 'boolean') return [sql.Bit, value];
  if (typeof value === 'number') return Number.isSafeInteger(value) ? (Math.abs(value) > 2 ** 31 - 1 ? [sql.BigInt, value] : [sql.Int, value]) : [sql.Float, value];
  if (value === null || value === undefined) return [sql.NVarChar, null];
  return [sql.NVarChar(4000), String(value)];
}

/**
 * Accès à un SQL Server EXTERNE. Un `ConnectionPool` par (hôte, port/instance, compte, base, options) : isolé par instance et
 * par base (le contexte de base est porté par le pool, jamais par un `USE` dans un lot). Fermeture après `idleMs` d'inactivité.
 * target : { host, port?, instanceName?, username, password, database?, encrypt?, trustServerCertificate?, timeoutMs? }
 */
export function createMssqlConnector({ idleMs = 60_000, defaultTimeoutMs = 8000, poolFactory = async (config) => { const sql = await loadSql(); return new sql.ConnectionPool(config); } } = {}) {
  const pool = new Map();

  function validate(t) {
    assertHost(t?.host);
    if (t.instanceName) { if (!INSTANCE_RE.test(String(t.instanceName))) throw new ConnectorError('INVALID_TARGET', 'nom d\'instance invalide'); } else assertPort(t.port, 1433);
    if (typeof t.username !== 'string' || !t.username || t.username.length > 128) throw new ConnectorError('INVALID_TARGET', 'identifiant requis');
    if (typeof t.password !== 'string') throw new ConnectorError('INVALID_TARGET', 'mot de passe requis');
    if (t.database !== undefined && (typeof t.database !== 'string' || !DB_RE.test(t.database))) throw new ConnectorError('INVALID_TARGET', 'base invalide');
  }

  function configOf(t) {
    const timeout = t.timeoutMs ?? defaultTimeoutMs;
    return {
      server: t.host,
      ...(t.instanceName ? {} : { port: assertPort(t.port, 1433) }),
      user: t.username, password: t.password, database: t.database,
      connectionTimeout: timeout, requestTimeout: 900_000,
      options: { encrypt: t.encrypt !== false, trustServerCertificate: t.trustServerCertificate === true, enableArithAbort: true, ...(t.instanceName ? { instanceName: t.instanceName } : {}), appName: 'ologicos' },
      pool: { max: 4, min: 0, idleTimeoutMillis: Math.max(idleMs, 1000) },
    };
  }

  async function entry(t) {
    validate(t);
    const key = createHash('sha256').update([t.host, t.port ?? '', t.instanceName ?? '', t.username, t.password, t.database ?? '', t.encrypt !== false, t.trustServerCertificate === true, t.timeoutMs ?? ''].join('|')).digest('hex');
    let e = pool.get(key);
    if (!e) {
      // Entrée posée AVANT tout await (pas de doublon de pool sous concurrence) ; le driver n'est chargé qu'ici.
      e = { p: null, key, timer: null, busy: 0, connecting: null };
      e.connecting = (async () => {
        const p = await poolFactory(configOf(t));
        e.p = p;
        p.on?.('error', () => {}); // une erreur de socket ne doit jamais faire tomber le processus
        try { await p.connect(); } catch (err) { pool.delete(key); p.close?.().catch?.(() => {}); throw err; }
      })();
      e.connecting.catch(() => { if (pool.get(key) === e) pool.delete(key); });
      pool.set(key, e);
    }
    clearTimeout(e.timer);
    try { await e.connecting; } catch (err) { throw err instanceof ConnectorError ? err : mapError(err); }
    return e;
  }

  const schedule = (e) => {
    if (e.busy > 0) return;
    e.timer = setTimeout(() => { pool.delete(e.key); e.p?.close().catch(() => {}); }, idleMs);
    e.timer.unref?.();
  };

  /** Exécute une requête paramétrée. opts : { timeoutMs, maxRows, rollback } → { rows, columns, truncated }. */
  async function run(e, text, params = {}, { timeoutMs = 15_000, maxRows = 5000, rollback = false } = {}) {
    if (typeof text !== 'string' || !text.trim()) throw new ConnectorError('INVALID_TARGET', 'requête vide');
    let tx = null;
    try {
      const sql = await loadSql();
      let req;
      if (rollback) { tx = e.p.transaction(); await tx.begin(); req = tx.request(); } else req = e.p.request();
      for (const [name, v] of Object.entries(params)) {
        if (!PARAM_RE.test(name)) throw new ConnectorError('INVALID_TARGET', 'nom de paramètre invalide');
        req.input(name, ...toInput(v, sql));
      }
      req.stream = true;
      return await new Promise((resolve, reject) => {
        const rows = []; let columns = null; let truncated = false; let settled = false; let timedOut = false;
        const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); fn(v); };
        const timer = setTimeout(() => { timedOut = true; try { req.cancel(); } catch { /* déjà terminé */ } done(reject, new ConnectorError('TIMEOUT', 'requête SQL trop longue')); }, timeoutMs);
        req.on('recordset', (cols) => { if (!columns) columns = Object.keys(cols ?? {}); });
        req.on('row', (row) => {
          if (columns && !columns.length) columns = Object.keys(row);
          if (rows.length >= maxRows) { if (!truncated) { truncated = true; try { req.cancel(); } catch { /* idem */ } } return; }
          rows.push(row);
        });
        req.on('error', (err) => { if (truncated && err?.code === 'ECANCEL') return; if (!timedOut) done(reject, mapError(err)); });
        req.on('done', () => done(resolve, { rows, columns: columns ?? [], truncated }));
        req.query(text);
      });
    } catch (err) { throw mapError(err); } finally {
      if (tx) await tx.rollback().catch(() => {});
    }
  }

  return {
    /** Exécute fn({ query }) avec le pool de la cible. query(sql, params, opts) ; seuls des paramètres typés (@nom) sont acceptés. */
    async withPool(target, fn) {
      const e = await entry(target);
      e.busy++;
      try { return await fn({ query: (text, params, opts) => run(e, text, params, { timeoutMs: target.timeoutMs ? Math.max(target.timeoutMs, 1000) : undefined, ...opts }) }); } finally { e.busy--; schedule(e); }
    },
    async ping(target) {
      return this.withPool(target, async ({ query }) => { const t0 = Date.now(); await query('SELECT 1 AS ok'); return { ok: true, ms: Date.now() - t0 }; });
    },
    async close() {
      await Promise.all([...pool.values()].map((e) => { clearTimeout(e.timer); return e.p?.close().catch(() => {}); }));
      pool.clear();
    },
    /** Pour les tests : nombre de pools ouverts. */
    get size() { return pool.size; },
  };
}
