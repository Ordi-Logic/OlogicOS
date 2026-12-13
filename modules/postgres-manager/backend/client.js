// Accès PostgreSQL via le connecteur cœur (ctx.connectors.pg) : aucun pilote importé ici.
// Un pool borné par (instance, base) est tenu par le connecteur ; la base se choisit par `database`, jamais par un `\c` ou un `SET`.
import { PgErr } from './validate.js';

const SSL_MODES = new Set(['disable', 'prefer', 'require', 'verify-ca']);

/** Cible construite à CHAQUE appel depuis la config déchiffrée. */
export function targetOf(config, { database, timeoutMs = 8000 } = {}) {
  const db = database ?? (typeof config.defaultDatabase === 'string' && config.defaultDatabase.trim() ? config.defaultDatabase.trim() : 'postgres');
  return {
    host: String(config.host ?? '').trim(),
    port: Number(config.port) || 5432,
    username: config.username, password: config.password,
    database: db,
    sslMode: SSL_MODES.has(config.sslMode) ? config.sslMode : 'prefer',
    timeoutMs,
  };
}

/** Code exposable : jamais le message brut du serveur (peut contenir hôte, schéma, identifiants). */
export function codeOf(e) {
  if (e instanceof PgErr) return e.code;
  if (typeof e?.code === 'string') return e.code === 'PG_ERROR' ? 'error' : e.code; // ConnectorError : TIMEOUT, CONNECT, AUTH, TLS, PERMISSION…
  return 'error';
}

/** Exécute fn({ query, readOnlyQuery }) avec le pool de la base `database` (défaut : defaultDatabase) ; erreurs normalisées en codes. */
export async function run(ctx, config, fn, opts = {}) {
  try {
    return await ctx.connectors.pg.withPool(targetOf(config, opts), fn);
  } catch (e) { throw new PgErr(codeOf(e)); }
}

export const rowsOf = (r) => r?.rows ?? [];
