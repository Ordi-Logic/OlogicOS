import { createHash } from 'node:crypto';
import { lazyDriver } from './lazy.js';
import { ConnectorError, assertHost, assertPort, redact } from './errors.js';

// Paquet npm officiel `oracledb` (dépôt oracle/node-oracledb), mode Thin uniquement : jamais d'Oracle Instant Client, jamais `initOracleClient()`.
const loadOracle = lazyDriver('oracledb', () => import('oracledb'));
const MAX_CONN = 3; // poolMax : plafond de connexions simultanées par instance
const SERVICE_RE = /^[A-Za-z0-9_.$#-]{1,128}$/;
const BIND_RE = /^[A-Za-z][A-Za-z0-9_]{0,29}$/;
const MAX_STR = 65_536;

const BY_ORA = new Map([
  [1017, 'AUTH'], [28000, 'AUTH'], [28001, 'AUTH'], [28009, 'PERMISSION'], [1045, 'PERMISSION'],
  [1031, 'PERMISSION'], [942, 'INVALID_OBJECT'], [904, 'INVALID_OBJECT'], [4043, 'INVALID_OBJECT'],
  [900, 'SYNTAX'], [923, 'SYNTAX'], [933, 'SYNTAX'], [936, 'SYNTAX'], [911, 'SYNTAX'], [1756, 'SYNTAX'],
  [1456, 'READ_ONLY'], [16000, 'READ_ONLY'], [60, 'DEADLOCK'], [54, 'LOCK_TIMEOUT'], [30006, 'LOCK_TIMEOUT'],
  [1013, 'TIMEOUT'], [3156, 'TIMEOUT'], [12170, 'TIMEOUT'], [12535, 'TIMEOUT'], [12541, 'CONNECT'], [12514, 'CONNECT'],
  [12505, 'CONNECT'], [12154, 'CONNECT'], [12545, 'CONNECT'], [3113, 'CONNECT'], [3114, 'CONNECT'], [12537, 'CONNECT'],
  [31, 'NOT_FOUND'], [30, 'NOT_FOUND'],
]);

/** Convertit une erreur du driver en ConnectorError : le message brut du serveur n'est jamais exposé par les modules. */
export function mapError(err) {
  if (err instanceof ConnectorError) return err;
  const raw = String(err?.message ?? err);
  const n = Number(err?.errorNum ?? /ORA-(\d{4,5})/.exec(raw)?.[1]);
  const c = String(err?.code ?? '');
  let code = 'ORACLE_ERROR';
  if (BY_ORA.has(n)) code = BY_ORA.get(n);
  else if (/DPI-1067|DPY-4024|NJS-123|call timeout|timed out|timeout/i.test(raw) || c === 'ETIMEDOUT') code = 'TIMEOUT';
  else if (/certificate|self[- ]signed|TLS|SSL|NZ[ER]-/i.test(raw) || /CERT/.test(c)) code = 'TLS';
  else if (/NJS-503|NJS-500|NJS-501|NJS-510|DPY-6001|DPY-6005|ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH|EAI_AGAIN|ENETUNREACH|EPIPE|connection (?:closed|lost)/i.test(`${raw} ${c}`)) code = 'CONNECT';
  const e = new ConnectorError(code, redact(`Oracle : ${code}`), { cause: err });
  if (Number.isInteger(n) && n > 0) e.oraCode = n;
  return e;
}

/** Valeurs non sérialisables en JSON → représentation sûre et bornée. */
function normalize(v) {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) return `0x${v.subarray(0, 64).toString('hex')}${v.length > 64 ? '…' : ''}`;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === 'string' && v.length > MAX_STR) return `${v.slice(0, MAX_STR)}…`;
  if (typeof v === 'object') return String(v);
  return v;
}
const normRow = (row) => { const o = {}; for (const k of Object.keys(row)) o[k] = normalize(row[k]); return o; };

const shape = (res, maxRows) => {
  const rows = Array.isArray(res?.rows) ? res.rows : [];
  const limit = Number.isInteger(maxRows) && maxRows > 0 ? maxRows : 5000;
  const truncated = rows.length > limit;
  const out = (truncated ? rows.slice(0, limit) : rows).map(normRow);
  const columns = Array.isArray(res?.metaData) && res.metaData.length ? res.metaData.map((m) => m.name) : Object.keys(out[0] ?? {});
  return { rows: out, columns, truncated, ...(Array.isArray(res?.rows) ? {} : { affectedRows: Number(res?.rowsAffected ?? 0) }) };
};

/**
 * Accès à un Oracle Database EXTERNE (12.1+), driver `oracledb` en mode Thin. Un pool borné (poolMax 3) par cible, fermé après `idleMs` d'inactivité.
 * target : { host, port?, serviceName | sid, username, password, tls?, timeoutMs? }
 */
export function createOracleConnector({ idleMs = 30_000, defaultTimeoutMs = 8000, poolFactory = null } = {}) {
  const pools = new Map();

  function validate(t) {
    assertHost(t?.host);
    assertPort(t.port, 1521);
    const id = t.serviceName ?? t.sid;
    if (typeof id !== 'string' || !SERVICE_RE.test(id)) throw new ConnectorError('INVALID_TARGET', 'service Oracle invalide');
    if (t.serviceName && t.sid) throw new ConnectorError('INVALID_TARGET', 'serviceName et sid exclusifs');
    if (typeof t.username !== 'string' || !t.username || t.username.length > 128 || /[\u0000-\u001f"]/.test(t.username)) throw new ConnectorError('INVALID_TARGET', 'identifiant requis');
    if (typeof t.password !== 'string') throw new ConnectorError('INVALID_TARGET', 'mot de passe requis');
  }

  /** Descripteur construit à partir de valeurs déjà validées (aucune concaténation de texte libre). */
  function connectString(t) {
    const proto = t.tls ? 'TCPS' : 'TCP';
    const data = t.sid ? `(SID=${t.sid})` : `(SERVICE_NAME=${t.serviceName})`;
    const host = t.host.includes(':') && !t.host.startsWith('[') ? `[${t.host}]` : t.host;
    return `(DESCRIPTION=(CONNECT_TIMEOUT=${Math.max(1, Math.ceil((t.timeoutMs ?? defaultTimeoutMs) / 1000))})(ADDRESS=(PROTOCOL=${proto})(HOST=${host.replace(/^\[|\]$/g, '')})(PORT=${assertPort(t.port, 1521)}))(CONNECT_DATA=${data}))`;
  }

  function configOf(t) {
    return {
      user: t.username, password: t.password, connectString: connectString(t),
      poolMin: 0, poolMax: MAX_CONN, poolIncrement: 1, poolTimeout: Math.max(1, Math.ceil(idleMs / 1000)),
      queueTimeout: Math.max(1000, t.timeoutMs ?? defaultTimeoutMs), stmtCacheSize: 20,
    };
  }

  async function entry(t) {
    validate(t);
    const key = createHash('sha256').update([t.host, t.port ?? '', t.serviceName ?? '', t.sid ?? '', t.username, t.password, t.tls ? '1' : '0', t.timeoutMs ?? ''].join('|')).digest('hex');
    let e = pools.get(key);
    if (!e) {
      // Entrée posée AVANT tout await (pas de doublon de pool sous concurrence) ; le driver n'est chargé qu'ici.
      e = { key, p: null, timer: null, busy: 0, own: new Set(), connecting: null };
      e.connecting = (async () => {
        const make = poolFactory ?? (await loadOracle()).createPool;
        e.p = await make(configOf(t));
      })();
      e.connecting.catch(() => { if (pools.get(key) === e) pools.delete(key); });
      pools.set(key, e);
    }
    e.busy++; // le minuteur d'inactivité ne doit pas fermer le pool pendant l'usage
    clearTimeout(e.timer);
    try { await e.connecting; } catch (err) { e.busy--; throw mapError(err); }
    return e;
  }

  const closePool = (e) => Promise.resolve(e.p?.close?.(0)).catch(() => {});
  const schedule = (e) => {
    if (e.busy > 0) return;
    e.timer = setTimeout(() => { pools.delete(e.key); closePool(e); }, idleMs);
    e.timer.unref?.();
  };

  /** Emprunte une connexion, exécute fn(conn, ctl), la rend (détruite si l'état est incertain). Watchdog applicatif. */
  async function withConn(e, timeoutMs, fn) {
    let conn; let timer; let destroy = false; let abandoned = false;
    const ctl = { destroy: () => { destroy = true; } };
    const release = async (c) => { try { await (destroy ? c.close({ drop: true }) : c.close()); } catch { /* déjà fermée */ } };
    try {
      const watchdog = new Promise((_, reject) => { timer = setTimeout(() => { destroy = true; abandoned = true; reject(new ConnectorError('TIMEOUT', 'requête SQL trop longue')); }, timeoutMs + 3000); });
      const run = (async () => {
        const c = await e.p.getConnection();
        if (abandoned) { destroy = true; await release(c); throw new ConnectorError('TIMEOUT', 'requête SQL trop longue'); }
        conn = c;
        c.callTimeout = Math.max(1000, Math.trunc(timeoutMs));
        return fn(c, ctl);
      })();
      run.catch(() => {}); // si le watchdog gagne, l'échec tardif de fn ne doit pas devenir un rejet non géré
      return await Promise.race([run, watchdog]);
    } catch (err) {
      destroy = destroy || /DPI-1080|DPY-4011|ORA-03113|ORA-03114|NJS-500|closed/i.test(String(err?.message));
      throw mapError(err);
    } finally {
      clearTimeout(timer);
      if (conn) await release(conn);
    }
  }

  const checkText = (text) => { if (typeof text !== 'string' || !text.trim() || text.includes('\u0000')) throw new ConnectorError('INVALID_TARGET', 'requête vide'); };
  /** Liaisons nommées (:nom) ou positionnelles (:1) uniquement ; jamais d'interpolation de valeur dans le texte SQL. */
  function checkBinds(binds) {
    if (binds === undefined || binds === null) return [];
    if (Array.isArray(binds)) return binds;
    if (typeof binds !== 'object') throw new ConnectorError('INVALID_TARGET', 'paramètres invalides');
    for (const k of Object.keys(binds)) if (!BIND_RE.test(k)) throw new ConnectorError('INVALID_TARGET', 'nom de paramètre invalide');
    return binds;
  }
  /** Un `;` final fait échouer Oracle (ORA-00911) : retiré ; une instruction unique est garantie par le driver (pas de lot). */
  const clean = (text) => text.trim().replace(/;+\s*$/, '');

  async function exec(conn, text, binds, { maxRows, autoCommit }) {
    const db = await loadOracle();
    return conn.execute(clean(text), binds, {
      outFormat: db.OUT_FORMAT_OBJECT, maxRows: (Number.isInteger(maxRows) && maxRows > 0 ? maxRows : 5000) + 1, autoCommit,
      fetchTypeHandler: (m) => {
        if (m.dbType === db.DB_TYPE_CLOB || m.dbType === db.DB_TYPE_NCLOB || m.dbType === db.DB_TYPE_LONG) return { type: db.DB_TYPE_VARCHAR };
        if (m.dbType === db.DB_TYPE_BLOB || m.dbType === db.DB_TYPE_LONG_RAW) return { type: db.DB_TYPE_RAW };
        return undefined;
      },
    });
  }

  /** Requête interne paramétrée, lecture catalogue (v$/dba_) : une seule instruction. */
  async function query(e, text, binds = [], { timeoutMs = 15_000, maxRows } = {}) {
    checkText(text); const b = checkBinds(binds);
    return withConn(e, timeoutMs, async (conn) => {
      const mr = maxRows ?? 5000;
      const res = await exec(conn, text, b, { maxRows: mr, autoCommit: true });
      return shape(res, mr);
    });
  }

  /**
   * Requête UTILISATEUR (texte brut, une seule instruction). `readOnly` (défaut) : garantie portée par le MOTEUR —
   * SET TRANSACTION READ ONLY (commande envoyée séparément) → requête → ROLLBACK ; toute écriture ou DDL échoue (ORA-01456).
   * Si le nettoyage échoue, la connexion est détruite. NB : un code PL/SQL en transaction autonome n'est pas borné par Oracle :
   * utiliser un compte de supervision sans droit d'écriture.
   */
  async function userQuery(e, text, { readOnly = true, timeoutMs = 15_000, maxRows = 500, binds } = {}) {
    checkText(text); const b = checkBinds(binds);
    return withConn(e, timeoutMs, async (conn, ctl) => {
      let started = false;
      try {
        if (readOnly) { await conn.execute('SET TRANSACTION READ ONLY'); started = true; }
        return shape(await exec(conn, text, b, { maxRows, autoCommit: !readOnly }), maxRows);
      } finally {
        try { if (started) await conn.rollback(); } catch { ctl.destroy(); } // session dans un état incertain : non rendue au pool
      }
    });
  }

  /** SID/SERIAL# de la session courante, mémorisés par pool : jamais tués par `kill` (supervision protégée). */
  async function remember(e, conn) {
    const res = await conn.execute("SELECT SYS_CONTEXT('USERENV','SID') AS SID FROM DUAL", [], { outFormat: (await loadOracle()).OUT_FORMAT_OBJECT });
    const sid = Number(res?.rows?.[0]?.SID);
    if (Number.isInteger(sid)) e.own.add(sid);
    return sid;
  }

  /** ALTER SYSTEM KILL SESSION 'sid,serial#[,@inst]' IMMEDIATE : entiers strictement validés (commande non préparable). */
  async function kill(e, sid, serial, inst) {
    if (!Number.isSafeInteger(sid) || sid < 1 || !Number.isSafeInteger(serial) || serial < 0) throw new ConnectorError('INVALID_TARGET', 'session invalide');
    if (inst !== undefined && (!Number.isSafeInteger(inst) || inst < 1)) throw new ConnectorError('INVALID_TARGET', 'instance invalide');
    return withConn(e, 15_000, async (conn) => {
      const own = await remember(e, conn);
      if (e.own.has(sid) || sid === own) throw new ConnectorError('FORBIDDEN', 'session de supervision protégée');
      await conn.execute(`ALTER SYSTEM KILL SESSION '${sid},${serial}${inst ? `,@${inst}` : ''}' IMMEDIATE`);
      return { ok: true };
    });
  }

  return {
    /** Exécute fn({ query, userQuery, kill }) avec le pool de la cible. Valeurs toujours liées (:nom). */
    async withPool(target, fn) {
      const e = await entry(target);
      const timeoutMs = target.timeoutMs ? Math.max(target.timeoutMs, 1000) : undefined;
      try {
        return await fn({
          query: (text, binds, opts) => query(e, text, binds, { timeoutMs, ...opts }),
          userQuery: (text, opts) => userQuery(e, text, { timeoutMs, ...opts }),
          kill: (sid, serial, inst) => kill(e, sid, serial, inst),
        });
      } finally { e.busy--; schedule(e); }
    },
    async ping(target) {
      return this.withPool(target, async ({ query: q }) => { const t0 = Date.now(); await q('SELECT 1 AS OK FROM DUAL'); return { ok: true, ms: Date.now() - t0 }; });
    },
    async close() {
      await Promise.all([...pools.values()].map((e) => { clearTimeout(e.timer); return closePool(e); }));
      pools.clear();
    },
    /** Pour les tests : nombre de pools ouverts. */
    get size() { return pools.size; },
  };
}
