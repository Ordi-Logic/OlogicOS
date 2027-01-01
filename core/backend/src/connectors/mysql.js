import { createHash } from 'node:crypto';
import { lazyDriver } from './lazy.js';
import { ConnectorError, assertHost, assertPort, redact } from './errors.js';

const loadMysql = lazyDriver('mysql2', () => import('mysql2/promise'));
const MAX_CONN = 3; // connectionLimit du pool, donc plafond de connexions simultanées par instance
const DB_RE = /^[^\u0000-\u001f`\\]{1,64}$/;
const QI = '`(?:[^`]|``)+`';
const UTILITY_RE = new RegExp(`^(?:ANALYZE|OPTIMIZE) TABLE ${QI}\\.${QI}$`);
const quote = (name) => `\`${String(name).replaceAll('`', '``')}\``;

const BY_ERRNO = new Map([
  [1045, 'AUTH'], [1044, 'PERMISSION'], [1142, 'PERMISSION'], [1143, 'PERMISSION'], [1227, 'PERMISSION'], [1370, 'PERMISSION'],
  [1049, 'DB_UNAVAILABLE'], [1046, 'DB_UNAVAILABLE'], [1064, 'SYNTAX'], [1065, 'SYNTAX'], [1149, 'SYNTAX'],
  [1146, 'INVALID_OBJECT'], [1054, 'INVALID_OBJECT'], [1305, 'INVALID_OBJECT'], [1109, 'INVALID_OBJECT'],
  [1792, 'READ_ONLY'], [1290, 'READ_ONLY'], [1213, 'DEADLOCK'], [1205, 'LOCK_TIMEOUT'],
  [3024, 'TIMEOUT'], [1969, 'TIMEOUT'], [1317, 'TIMEOUT'], [1094, 'NOT_FOUND'], [1095, 'FORBIDDEN'],
]);

/** Convertit une erreur du driver en ConnectorError : le message brut du serveur n'est jamais exposé par les modules. */
export function mapError(err) {
  if (err instanceof ConnectorError) return err;
  const raw = String(err?.message ?? err);
  const c = String(err?.code ?? '');
  const n = Number(err?.errno);
  let code = 'MYSQL_ERROR';
  if (BY_ERRNO.has(n)) code = BY_ERRNO.get(n);
  else if (c === 'ETIMEDOUT' || /timeout|timed out/i.test(raw)) code = 'TIMEOUT';
  else if (/certificate|self[- ]signed|TLS|SSL/i.test(raw) || /CERT/.test(c)) code = 'TLS';
  else if (['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EHOSTUNREACH', 'EAI_AGAIN', 'ENETUNREACH', 'EPIPE', 'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR'].includes(c)
    || /Connection lost|closed state|ECONNRESET/i.test(raw)) code = 'CONNECT';
  const e = new ConnectorError(code, redact(`MySQL : ${code}`), { cause: err });
  if (Number.isInteger(n) && n > 0) e.errno = n;
  return e;
}

/** Valeurs non sérialisables en JSON → représentation sûre et bornée. */
function normalize(v) {
  if (Buffer.isBuffer(v)) return `0x${v.subarray(0, 64).toString('hex')}${v.length > 64 ? '…' : ''}`;
  if (typeof v === 'bigint') return v.toString();
  return v;
}
const normRow = (row) => { const o = {}; for (const k of Object.keys(row)) o[k] = normalize(row[k]); return o; };

const shape = (res, maxRows) => {
  const [rows, fields] = res;
  if (!Array.isArray(rows)) return { rows: [], columns: [], truncated: false, affectedRows: Number(rows?.affectedRows ?? 0) };
  const limit = Number.isInteger(maxRows) && maxRows > 0 ? maxRows : 5000;
  const truncated = rows.length > limit;
  const out = (truncated ? rows.slice(0, limit) : rows).map(normRow);
  const columns = Array.isArray(fields) && fields.length ? fields.map((f) => f.name) : Object.keys(out[0] ?? {});
  return { rows: out, columns, truncated };
};

/**
 * Exécute une requête en ne GARDANT que `maxRows` + 1 lignes (la ligne en trop signale la troncature) : le serveur les envoie toutes, mais
 * elles sont jetées au fil de l'eau. Vaut en écriture aussi, où `sql_select_limit` n'est pas posé. Rend `[rows, fields]` comme `query()`.
 * Un seul jeu de résultats est conservé (le premier, pour une procédure). Sans connexion `mysql2` sous-jacente (tests) : `query()`.
 */
export function queryBounded(conn, text, values, maxRows) {
  const core = conn.connection;
  if (typeof core?.query !== 'function') return values?.length ? conn.query(text, values) : conn.query(text);
  const keep = (Number.isInteger(maxRows) && maxRows > 0 ? maxRows : 5000) + 1;
  return new Promise((resolve, reject) => {
    const rows = []; let fields; let header = null; let sets = 0;
    const done = (fn, v) => { core.removeListener('error', lost); fn(v); };
    const lost = (e) => done(reject, e);
    core.once('error', lost); // connexion perdue : mysql2 prévient la connexion, pas la requête sans rappel
    const q = values?.length ? core.query(text, values) : core.query(text);
    q.on('fields', (f) => { if (++sets === 1) fields = f; });
    q.on('result', (row) => {
      if (sets > 1) return;
      if (!fields) header = row; // écriture : en-tête OK (affectedRows), pas une ligne
      else if (rows.length < keep) rows.push(row);
    });
    q.on('error', lost);
    q.on('end', () => done(resolve, [header ?? rows, fields]));
  });
}

/**
 * Accès à un MySQL / MariaDB EXTERNE. Un `mysql2` Pool borné (connectionLimit 3, idle 30 s, connectTimeout 8 s) par cible ; pool unique par
 * instance (la base se change par `USE`). Pools fermés après `idleMs` d'inactivité.
 * target : { host, port?, username, password, database?, sslEnabled?, ignoreSslErrors?, timeoutMs? }
 */
export function createMysqlConnector({ idleMs = 30_000, defaultTimeoutMs = 8000, poolFactory = null } = {}) {
  const pools = new Map();

  function validate(t) {
    assertHost(t?.host);
    assertPort(t.port, 3306);
    if (typeof t.username !== 'string' || !t.username || t.username.length > 80) throw new ConnectorError('INVALID_TARGET', 'identifiant requis');
    if (typeof t.password !== 'string') throw new ConnectorError('INVALID_TARGET', 'mot de passe requis');
    if (t.database !== undefined && t.database !== '' && (typeof t.database !== 'string' || !DB_RE.test(t.database))) throw new ConnectorError('INVALID_TARGET', 'base invalide');
  }

  function configOf(t) {
    return {
      host: t.host, port: assertPort(t.port, 3306), user: t.username, password: t.password, ...(t.database ? { database: t.database } : {}),
      ssl: t.sslEnabled ? { rejectUnauthorized: t.ignoreSslErrors === false } : undefined,
      connectionLimit: MAX_CONN, maxIdle: MAX_CONN, idleTimeout: idleMs, connectTimeout: Math.max(1000, t.timeoutMs ?? defaultTimeoutMs),
      waitForConnections: true, queueLimit: 0, multipleStatements: false, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
      charset: 'utf8mb4', connectAttributes: { program_name: 'OlogicOS' },
    };
  }

  async function entry(t) {
    validate(t);
    const make = poolFactory ?? (await loadMysql()).createPool; // seul await : le reste est synchrone (pas de doublon de pool)
    const key = createHash('sha256').update([t.host, t.port ?? '', t.username, t.password, t.database ?? '', t.sslEnabled ? '1' : '0', t.ignoreSslErrors === false ? 'v' : 'i', t.timeoutMs ?? ''].join('|')).digest('hex');
    let e = pools.get(key);
    if (!e) {
      const p = make(configOf(t));
      p.on?.('error', () => {}); // une erreur de socket inactive ne doit jamais faire tomber le processus
      e = { key, p, timer: null, busy: 0, flavor: null, threads: new Set(), defaultDb: t.database || null };
      p.on?.('connection', (c) => { const id = c?.threadId; if (id) e.threads.add(id); });
      pools.set(key, e);
    }
    e.busy++; // le minuteur d'inactivité ne doit pas fermer le pool pendant l'usage
    clearTimeout(e.timer);
    return e;
  }

  const schedule = (e) => {
    if (e.busy > 0) return;
    e.timer = setTimeout(() => { pools.delete(e.key); e.p.end().catch(() => {}); }, idleMs);
    e.timer.unref?.();
  };

  /** Emprunte une connexion, exécute fn(conn), la rend (détruite si l'état est incertain). Watchdog applicatif. */
  async function withConn(e, timeoutMs, fn) {
    let conn; let timer; let destroy = false; let abandoned = false;
    const track = (c) => { if (c?.threadId) e.threads.add(c.threadId); };
    const ctl = { destroy: () => { destroy = true; } };
    try {
      const watchdog = new Promise((_, reject) => { timer = setTimeout(() => { destroy = true; abandoned = true; reject(new ConnectorError('TIMEOUT', 'requête SQL trop longue')); }, timeoutMs + 3000); });
      const run = (async () => {
        const c = await e.p.getConnection();
        if (abandoned) { c.destroy(); throw new ConnectorError('TIMEOUT', 'requête SQL trop longue'); } // le chien de garde a déjà gagné : ne pas fuiter la connexion
        conn = c; track(c);
        return fn(c, ctl);
      })();
      run.catch(() => {}); // si le watchdog gagne, l'échec tardif de fn ne doit pas devenir un rejet non géré
      return await Promise.race([run, watchdog]);
    } catch (err) {
      destroy = destroy || err?.destroy === true || /Connection lost|closed state|ECONN|PROTOCOL_/.test(`${err?.code} ${err?.message}`);
      throw mapError(err);
    } finally {
      clearTimeout(timer);
      if (conn) { if (destroy) conn.destroy(); else conn.release(); }
    }
  }

  const checkText = (text) => { if (typeof text !== 'string' || !text.trim() || text.includes('\u0000')) throw new ConnectorError('INVALID_TARGET', 'requête vide'); };
  const checkValues = (values) => { if (!Array.isArray(values)) throw new ConnectorError('INVALID_TARGET', 'paramètres invalides'); return values; };
  const secs = (ms) => Math.max(1, Math.ceil(ms / 1000));

  /** Détecte le moteur (MariaDB : max_statement_time en secondes ; MySQL : max_execution_time en ms). Mémorisé par pool. */
  async function flavorOf(e, conn) {
    if (e.flavor) return e.flavor;
    const [rows] = await conn.query('SELECT VERSION() AS v, @@version_comment AS c');
    e.flavor = /mariadb/i.test(`${rows?.[0]?.v} ${rows?.[0]?.c}`) ? 'mariadb' : 'mysql';
    return e.flavor;
  }
  async function setTimeout_(e, conn, timeoutMs) {
    const f = await flavorOf(e, conn);
    await conn.query(f === 'mariadb' ? `SET SESSION max_statement_time = ${secs(timeoutMs)}` : `SET SESSION max_execution_time = ${Math.max(1, Math.trunc(timeoutMs))}`);
  }
  async function resetTimeout(e, conn) {
    await conn.query(e.flavor === 'mariadb' ? 'SET SESSION max_statement_time = 0' : 'SET SESSION max_execution_time = 0');
  }
  /** Sélectionne la base demandée ; renvoie vrai si la connexion doit être détruite après usage (aucune base par défaut à restaurer). */
  async function useDb(e, conn, database) {
    if (!database) return false;
    if (typeof database !== 'string' || !DB_RE.test(database)) throw new ConnectorError('INVALID_TARGET', 'base invalide');
    await conn.query(`USE ${quote(database)}`);
    return !e.defaultDb;
  }
  const restoreDb = async (e, conn, database) => { if (database && e.defaultDb) await conn.query(`USE ${quote(e.defaultDb)}`); };

  /** Requête interne paramétrée (`?`) en auto-commit : une seule instruction (multipleStatements désactivé). */
  async function query(e, text, values = [], { timeoutMs = 15_000, maxRows, database } = {}) {
    checkText(text); checkValues(values);
    return withConn(e, timeoutMs, async (conn, ctl) => {
      if (await useDb(e, conn, database)) ctl.destroy();
      try {
        await setTimeout_(e, conn, timeoutMs);
        return shape(await conn.query(text, values), maxRows ?? 5000);
      } finally { try { await resetTimeout(e, conn); await restoreDb(e, conn, database); } catch { ctl.destroy(); } }
    });
  }

  /**
   * Requête UTILISATEUR (texte brut, une seule instruction). `readOnly` (défaut) : garantie portée par le MOTEUR — commandes envoyées
   * SÉPARÉMENT (jamais concaténées) : SET SESSION TRANSACTION READ ONLY → START TRANSACTION READ ONLY → requête → ROLLBACK → retour en READ WRITE.
   * `sql_select_limit` borne côté serveur le nombre de lignes lues. Si le nettoyage échoue, la connexion est détruite.
   */
  async function userQuery(e, text, { readOnly = true, timeoutMs = 15_000, maxRows = 500, database, values } = {}) {
    checkText(text);
    if (values !== undefined) checkValues(values);
    return withConn(e, timeoutMs, async (conn, ctl) => {
      let started = false; let dirty = false;
      try {
        if (await useDb(e, conn, database)) ctl.destroy();
        await setTimeout_(e, conn, timeoutMs);
        dirty = true;
        if (readOnly) {
          // sql_select_limit tronquerait aussi un INSERT … SELECT : réservé au mode lecture seule
          await conn.query(`SET SESSION sql_select_limit = ${Number(maxRows) + 1}`);
          await conn.query('SET SESSION TRANSACTION READ ONLY');
          await conn.query('START TRANSACTION READ ONLY');
          started = true;
        }
        return shape(await queryBounded(conn, text, values, maxRows), maxRows);
      } catch (err) { if (!(err instanceof ConnectorError) && ['PROTOCOL_CONNECTION_LOST'].includes(err?.code)) ctl.destroy(); throw err; } finally {
        try {
          if (started) await conn.query('ROLLBACK');
          if (dirty) {
            if (readOnly) { await conn.query('SET SESSION TRANSACTION READ WRITE'); await conn.query('SET SESSION sql_select_limit = DEFAULT'); }
            await resetTimeout(e, conn);
            await restoreDb(e, conn, database);
          }
        } catch { ctl.destroy(); } // session dans un état incertain : on ne la rend pas au pool
      }
    });
  }

  /** Commande de maintenance (ANALYZE|OPTIMIZE TABLE) sur `base`.`table` DÉJÀ quotés par l'appelant : motif strict, aucune instruction supplémentaire. */
  async function utility(e, text, { timeoutMs = 300_000 } = {}) {
    if (typeof text !== 'string' || !UTILITY_RE.test(text) || text.includes('\u0000')) throw new ConnectorError('INVALID_TARGET', 'commande non autorisée');
    return withConn(e, timeoutMs, async (conn) => shape(await conn.query(text), 20));
  }

  /** KILL QUERY|CONNECTION <id> : entier strictement validé (KILL n'est pas préparable) ; ne tue jamais une connexion du pool de OlogicOS. */
  async function kill(e, id, type) {
    if (!Number.isSafeInteger(id) || id < 1) throw new ConnectorError('INVALID_TARGET', 'identifiant de thread invalide');
    if (type !== 'query' && type !== 'connection') throw new ConnectorError('INVALID_TARGET', 'type invalide');
    return withConn(e, 10_000, async (conn) => {
      if (e.threads.has(id) || id === conn.threadId) throw new ConnectorError('FORBIDDEN', 'thread de supervision protégé');
      await conn.query(`KILL ${type === 'query' ? 'QUERY' : 'CONNECTION'} ${id}`);
      return { ok: true };
    });
  }

  return {
    /** Exécute fn({ query, userQuery, utility, kill, ownThreadIds }) avec le pool de la cible. Valeurs toujours paramétrées (?). */
    async withPool(target, fn) {
      const e = await entry(target);
      const timeoutMs = target.timeoutMs ? Math.max(target.timeoutMs, 1000) : undefined;
      try {
        return await fn({
          query: (text, values, opts) => query(e, text, values, { timeoutMs, ...opts }),
          userQuery: (text, opts) => userQuery(e, text, { timeoutMs, ...opts }),
          utility: (text, opts) => utility(e, text, { ...opts }),
          kill: (id, type) => kill(e, id, type),
          ownThreadIds: () => [...e.threads],
          quote,
        });
      } finally { e.busy--; schedule(e); }
    },
    async ping(target) {
      return this.withPool(target, async ({ query: q }) => { const t0 = Date.now(); await q('SELECT 1 AS ok'); return { ok: true, ms: Date.now() - t0 }; });
    },
    quote,
    async close() {
      await Promise.all([...pools.values()].map((e) => { clearTimeout(e.timer); return e.p.end().catch(() => {}); }));
      pools.clear();
    },
    /** Pour les tests : nombre de pools ouverts. */
    get size() { return pools.size; },
  };
}
