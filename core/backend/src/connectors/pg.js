import { createHash } from 'node:crypto';
import { lazyDriver } from './lazy.js';
import { ConnectorError, assertHost, assertPort, redact } from './errors.js';

const loadPg = lazyDriver('pg', () => import('pg'));
const loadCursor = lazyDriver('pg-cursor', () => import('pg-cursor'));
const DB_RE = /^[^\u0000-\u001f"\\]{1,63}$/;
const SSL_MODES = new Set(['disable', 'prefer', 'require', 'verify-ca']);
const MAX_CONN = 3; // plafond de connexions simultanées par (hôte, port, compte), toutes bases confondues
const CURSOR_CLOSE_MS = 1000; // attente maximale de la fermeture d'un curseur

/** Convertit une erreur du driver en ConnectorError : le message brut du serveur n'est jamais exposé par les modules. */
export function mapError(err) {
  if (err instanceof ConnectorError) return err;
  const raw = String(err?.message ?? err);
  const c = String(err?.code ?? '');
  let code = 'PG_ERROR';
  if (c === '28P01' || c === '28000') code = 'AUTH';
  else if (c === '57014' || c === 'ETIMEDOUT' || /timeout exceeded|Connection terminated due to connection timeout/i.test(raw)) code = 'TIMEOUT';
  else if (c === '42501') code = 'PERMISSION';
  else if (c === '3D000') code = 'DB_UNAVAILABLE';
  else if (c === '40P01') code = 'DEADLOCK';
  else if (c === '25006') code = 'READ_ONLY';
  else if (c === '42P01' || c === '42703' || c === '42883') code = 'INVALID_OBJECT';
  else if (c === '42601' || c === '42P02' || c === '42804' || c === '22P02') code = 'SYNTAX';
  else if (c === '55P03') code = 'LOCK_TIMEOUT';
  else if (/certificate|self[- ]signed|TLS|SSL/i.test(raw) || c === 'DEPTH_ZERO_SELF_SIGNED_CERT' || c === 'SELF_SIGNED_CERT_IN_CHAIN') code = 'TLS';
  else if (['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EHOSTUNREACH', 'EAI_AGAIN', 'ENETUNREACH', 'EPIPE'].includes(c) || /Connection terminated|ECONNRESET/i.test(raw)) code = 'CONNECT';
  const e = new ConnectorError(code, redact(`PostgreSQL : ${code}`), { cause: err });
  if (/^[0-9A-Z]{5}$/.test(c)) e.sqlstate = c;
  return e;
}

/** Valeurs non sérialisables en JSON → représentation sûre et bornée (bytea en hexadécimal tronqué). */
function normalize(v) {
  if (Buffer.isBuffer(v)) return `\\x${v.subarray(0, 64).toString('hex')}${v.length > 64 ? '…' : ''}`;
  if (typeof v === 'bigint') return v.toString();
  return v;
}
const normRow = (row) => { for (const k of Object.keys(row)) row[k] = normalize(row[k]); return row; };

const isSslRefusal = (err) => /does not support SSL|SSL connection|server does not support/i.test(String(err?.message ?? ''));

/**
 * Accès à un PostgreSQL EXTERNE. Un `pg.Pool` borné (max 3, min 0) par (hôte, port, compte, base, TLS) ; un sémaphore par
 * (hôte, port, compte) plafonne en plus le total à 3 connexions simultanées quelle que soit la base, pour ne jamais saturer
 * `max_connections` de la cible. Pools fermés après `idleMs` d'inactivité.
 * target : { host, port?, username, password, database?, sslMode?, timeoutMs? }
 */
export function createPgConnector({
  idleMs = 30_000, defaultTimeoutMs = 8000,
  poolFactory = async (config) => { const pg = await loadPg(); return new pg.Pool(config); },
  cursorFactory = async (text, values) => { const Cursor = await loadCursor(); return new Cursor(text, values); },
} = {}) {
  const pools = new Map();
  const sems = new Map();

  function validate(t) {
    assertHost(t?.host);
    assertPort(t.port, 5432);
    if (typeof t.username !== 'string' || !t.username || t.username.length > 63) throw new ConnectorError('INVALID_TARGET', 'identifiant requis');
    if (typeof t.password !== 'string') throw new ConnectorError('INVALID_TARGET', 'mot de passe requis');
    if (t.database !== undefined && (typeof t.database !== 'string' || !DB_RE.test(t.database))) throw new ConnectorError('INVALID_TARGET', 'base invalide');
    if (t.sslMode !== undefined && !SSL_MODES.has(t.sslMode)) throw new ConnectorError('INVALID_TARGET', 'sslMode invalide');
  }

  function sslOf(mode) {
    if (mode === 'disable') return false;
    if (mode === 'verify-ca') return { rejectUnauthorized: true, checkServerIdentity: () => undefined }; // comme libpq : CA vérifiée, pas le nom d'hôte
    return { rejectUnauthorized: false }; // require / prefer : chiffré sans vérification
  }

  function configOf(t, ssl) {
    const timeout = t.timeoutMs ?? defaultTimeoutMs;
    return {
      host: t.host, port: assertPort(t.port, 5432), user: t.username, password: t.password, database: t.database ?? 'postgres',
      ssl, max: MAX_CONN, min: 0, idleTimeoutMillis: idleMs, connectionTimeoutMillis: timeout,
      application_name: 'OlogicOS', statement_timeout: 15_000, idle_in_transaction_session_timeout: 30_000, lock_timeout: 5000,
    };
  }

  function sem(t) {
    const key = `${t.host}|${t.port ?? 5432}|${t.username}`;
    let s = sems.get(key);
    if (!s) { s = { n: 0, q: [], key }; sems.set(key, s); }
    return s;
  }
  const acquire = (s) => new Promise((resolve) => { if (s.n < MAX_CONN) { s.n++; resolve(); } else s.q.push(resolve); });
  const release = (s) => { const next = s.q.shift(); if (next) next(); else s.n--; };

  /**
   * Budget de connexions OUVERTES (et pas seulement en cours d'usage) par (hôte, port, compte) : chaque base a son pool, et un pool
   * inactif garde ses sockets jusqu'à `idleMs`. Avant d'ouvrir une connexion, on ferme donc les pools des AUTRES bases qui n'ont
   * aucune connexion en cours d'usage (`active === 0`) tant que le total atteint le plafond. Les connexions en cours d'usage sont
   * déjà bornées par le sémaphore.
   */
  const openCount = (s) => { let n = 0; for (const e of pools.values()) if (e.sem === s && e.p) n += e.p.totalCount ?? 0; return n; };
  /** Sérialise « faire de la place puis ouvrir » par compte : sans cela, des ouvertures concurrentes voient toutes le même budget libre. */
  const gated = (s, fn) => { const run = (s.gate ?? Promise.resolve()).then(fn, fn); s.gate = run.then(() => {}, () => {}); return run; };
  async function makeRoom(s) {
    while (openCount(s) >= MAX_CONN) {
      let victim = null;
      for (const v of pools.values()) if (v.sem === s && v.p && (v.p.idleCount ?? 0) > 0) { victim = v; break; }
      if (!victim) return; // tout est en usage : le sémaphore borne déjà ce cas
      // on ferme UNE connexion inactive (un pool peut avoir une connexion en usage et une inactive) : connect() rend l'inactive, release(true) la détruit
      const c = await victim.p.connect().catch(() => null);
      if (!c) return;
      c.release(true);
    }
  }

  /** `held` : l'appelant détient déjà un créneau du sémaphore (réouverture depuis withClient). */
  async function open(t, sslMode, s, held = false) {
    const p = await poolFactory(configOf(t, sslOf(sslMode)));
    p.on?.('error', () => {}); // une erreur de socket inactive ne doit jamais faire tomber le processus
    if (!held) await acquire(s); // la connexion d'amorçage compte aussi dans le plafond
    try { const c = await gated(s, async () => { await makeRoom(s); return p.connect(); }); c.release(); } catch (err) { await p.end?.().catch?.(() => {}); throw err; } finally { if (!held) release(s); }
    return p;
  }

  async function entry(t) {
    validate(t);
    const mode = t.sslMode ?? 'prefer';
    const key = createHash('sha256').update([t.host, t.port ?? '', t.username, t.password, t.database ?? '', mode, t.timeoutMs ?? ''].join('|')).digest('hex');
    let e = pools.get(key);
    if (!e) {
      e = { key, timer: null, busy: 0, active: 0, sem: sem(t), p: null, connecting: null, mode, reopen: null, reopening: null };
      e.reopen = () => open(t, e.mode, e.sem, true);
      e.connecting = (async () => {
        try { return await open(t, mode, e.sem); } catch (err) {
          if (mode === 'prefer' && isSslRefusal(err)) { e.mode = 'disable'; return open(t, 'disable', e.sem); } // « prefer » : repli en clair si le serveur ne parle pas TLS
          throw err;
        }
      })().then((p) => { e.p = p; }, (err) => { pools.delete(key); throw err; });
      pools.set(key, e);
    }
    e.busy++; // dès maintenant : le minuteur d'inactivité ne doit pas fermer le pool pendant l'attente
    clearTimeout(e.timer);
    try { await e.connecting; } catch (err) { e.busy--; throw mapError(err); }
    return e;
  }

  /** Pool courant de l'entrée (rouvert s'il a été fermé pour libérer du budget de connexions). Appelé avec un créneau détenu. */
  async function poolOf(e) {
    if (e.p) return e.p;
    e.reopening ??= e.reopen().then((p) => { e.p = p; return p; }).finally(() => { e.reopening = null; });
    return e.reopening;
  }

  const schedule = (e) => {
    if (e.busy > 0) return;
    e.timer = setTimeout(() => { pools.delete(e.key); e.p?.end().catch(() => {}); }, idleMs);
    e.timer.unref?.();
  };

  /**
   * Lit au plus `maxRows` lignes. TOUJOURS via un curseur : il utilise le protocole étendu (Parse/Bind/Execute), qui refuse les
   * instructions multiples. (`client.query({ text, values: [] })` retomberait en protocole simple, qui accepte « a; b ».)
   */
  async function readRows(client, text, values, maxRows) {
    const limit = Number.isInteger(maxRows) && maxRows > 0 ? maxRows : 5000;
    const cur = client.query(await cursorFactory(text, values));
    try {
      const rows = await cur.read(limit + 1);
      const columns = (cur._result?.fields ?? []).map((f) => f.name);
      const truncated = rows.length > limit;
      const out = (truncated ? rows.slice(0, limit) : rows).map(normRow);
      return { rows: out, columns: columns.length ? columns : Object.keys(out[0] ?? {}), truncated };
    } finally {
      // Connexion morte : pg-cursor n'appelle jamais le rappel. Attente bornée, puis connexion détruite.
      let timer;
      await new Promise((resolve) => {
        timer = setTimeout(() => { client.suspect = true; resolve(); }, CURSOR_CLOSE_MS);
        try { cur.close(() => resolve()); } catch { resolve(); }
      });
      clearTimeout(timer);
    }
  }

  /** Emprunte une connexion (sémaphore + pool), exécute fn(client), la rend (détruite si l'état est incertain). */
  async function withClient(e, timeoutMs, fn) {
    await acquire(e.sem);
    e.active++;
    let client; let destroy = false; let timer;
    try {
      const p = await poolOf(e);
      client = await gated(e.sem, async () => { if ((p.idleCount ?? 0) === 0) await makeRoom(e.sem); return p.connect(); });
      const watchdog = new Promise((_, reject) => { timer = setTimeout(() => { destroy = true; reject(new ConnectorError('TIMEOUT', 'requête SQL trop longue')); }, timeoutMs + 3000); });
      return await Promise.race([fn(client), watchdog]);
    } catch (err) { destroy = destroy || err?.destroy === true || (!(err instanceof ConnectorError) && /Connection terminated|ECONN/.test(String(err?.message))); throw mapError(err); } finally {
      clearTimeout(timer);
      if (client) client.release(destroy || client.suspect === true);
      e.active--;
      release(e.sem);
    }
  }

  const checkText = (text) => { if (typeof text !== 'string' || !text.trim()) throw new ConnectorError('INVALID_TARGET', 'requête vide'); };
  const checkValues = (values) => { if (!Array.isArray(values)) throw new ConnectorError('INVALID_TARGET', 'paramètres invalides'); return values; };

  /** Requête paramétrée ($1…) en auto-commit : une seule instruction (protocole étendu). `reset` : DISCARD ALL ensuite. */
  function query(e, text, values = [], { timeoutMs = 15_000, maxRows, reset = false } = {}) {
    checkText(text); checkValues(values);
    return withClient(e, timeoutMs, async (client) => {
      await client.query({ text: "SELECT set_config('statement_timeout', $1, false)", values: [String(Math.max(1, Math.trunc(timeoutMs)))] });
      try { return await readRows(client, text, values, maxRows ?? 5000); } finally {
        // reset : la requête peut avoir modifié la session (SET ROLE, search_path…) → on la remet à zéro avant de la rendre au pool
        // oxlint-disable-next-line eslint/no-unsafe-finally -- voulu : une session non réinitialisée ne doit pas être réutilisée, quitte à remplacer le résultat
        if (reset) { try { await client.query('DISCARD ALL'); } catch (err) { throw Object.assign(new ConnectorError('CONNECT', 'session PostgreSQL à recycler', { cause: err }), { destroy: true }); } }
      }
    });
  }

  const QI = '"(?:[^"]|"")+"';
  const UTILITY_RE = new RegExp(`^(?:VACUUM \\(ANALYZE\\)|REINDEX TABLE) ${QI}\\.${QI}$`);
  /**
   * Commande de maintenance (VACUUM (ANALYZE) / REINDEX TABLE) sur une relation « schéma ».« table » DÉJÀ quotée par l'appelant.
   * Protocole simple (ces commandes sont refusées dans un pipeline étendu) : le motif est donc strict — verbe fixe, deux identifiants
   * quotés, aucun `;` possible hors guillemets — ce qui exclut toute instruction supplémentaire.
   */
  function utility(e, text, { timeoutMs = 300_000 } = {}) {
    if (typeof text !== 'string' || !UTILITY_RE.test(text) || text.includes('\u0000')) throw new ConnectorError('INVALID_TARGET', 'commande non autorisée');
    return withClient(e, timeoutMs, async (client) => {
      await client.query({ text: "SELECT set_config('statement_timeout', $1, false)", values: [String(Math.max(1, Math.trunc(timeoutMs)))] });
      await client.query(text);
      return { ok: true };
    });
  }

  /**
   * Requête UTILISATEUR en lecture seule garantie par le moteur. Commandes envoyées SÉPARÉMENT (une concaténation
   * « BEGIN READ ONLY; … ; ROLLBACK » laisserait `COMMIT; …` sortir de la transaction) ; la requête part en protocole étendu
   * (une seule instruction). Le SELECT préalable fixe le snapshot : `SET transaction_read_only = off` n'est alors plus possible.
   */
  function readOnlyQuery(e, text, { timeoutMs = 15_000, maxRows = 500, values = [] } = {}) {
    checkText(text); checkValues(values);
    return withClient(e, timeoutMs, async (client) => {
      let started = false;
      try {
        await client.query('BEGIN READ ONLY');
        started = true;
        await client.query({
          text: "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', '3000', true), set_config('idle_in_transaction_session_timeout', '20000', true)",
          values: [String(Math.max(1, Math.trunc(timeoutMs)))],
        });
        return await readRows(client, text, values, maxRows);
      } finally {
        if (started) {
          // oxlint-disable-next-line eslint/no-unsafe-finally -- voulu : une session non réinitialisée ne doit pas être réutilisée, quitte à remplacer le résultat
          try { await client.query('ROLLBACK'); await client.query('DISCARD ALL'); } catch (err) { throw Object.assign(new ConnectorError('CONNECT', 'session PostgreSQL à recycler', { cause: err }), { destroy: true }); }
        }
      }
    });
  }

  return {
    /** Exécute fn({ query, readOnlyQuery, utility }) avec le pool de la cible. Valeurs toujours paramétrées ($1…). */
    async withPool(target, fn) {
      const e = await entry(target); // incrémente e.busy
      const timeoutMs = target.timeoutMs ? Math.max(target.timeoutMs, 1000) : undefined;
      try {
        return await fn({
          query: (text, values, opts) => query(e, text, values, { timeoutMs, ...opts }),
          readOnlyQuery: (text, opts) => readOnlyQuery(e, text, { timeoutMs, ...opts }),
          utility: (text, opts) => utility(e, text, { ...opts }),
        });
      } finally { e.busy--; schedule(e); }
    },
    async ping(target) {
      return this.withPool(target, async ({ query: q }) => { const t0 = Date.now(); await q('SELECT 1 AS ok'); return { ok: true, ms: Date.now() - t0 }; });
    },
    async close() {
      await Promise.all([...pools.values()].map((e) => { clearTimeout(e.timer); return e.p?.end().catch(() => {}); }));
      pools.clear();
    },
    /** Pour les tests : nombre de pools ouverts. */
    get size() { return pools.size; },
  };
}
