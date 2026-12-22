// Accès SQL Server via le connecteur cœur (ctx.connectors.mssql) : aucun pilote importé ici.
// Un pool par (instance, base) est tenu par le connecteur ; la base se choisit par `database`, jamais par un `USE`.
import { SqlErr } from './validate.js';

/** Cible construite à CHAQUE appel depuis la config déchiffrée. `sqlInstance` (instance nommée) remplace le port. */
export function targetOf(config, { database, timeoutMs = 8000 } = {}) {
  const inst = typeof config.sqlInstance === 'string' && config.sqlInstance.trim() ? config.sqlInstance.trim() : undefined;
  return {
    host: String(config.host ?? '').trim(),
    ...(inst ? { instanceName: inst } : { port: Number(config.port) || 1433 }),
    username: config.username, password: config.password,
    ...(database ? { database } : {}),
    encrypt: config.encrypt !== false,
    trustServerCertificate: config.trustServerCertificate !== false,
    timeoutMs,
  };
}

/** Code exposable : jamais le message brut du serveur (peut contenir hôte, schéma, identifiants). */
export function codeOf(e) {
  if (e instanceof SqlErr) return e.code;
  const n = e?.number;
  if (n === 229 || n === 230 || n === 262 || n === 297 || n === 300 || n === 15247 || n === 916) return 'PERMISSION';
  if (n === 4060 || n === 911) return 'DB_UNAVAILABLE';
  if (n === 1205) return 'DEADLOCK';
  if (n === 6104 || n === 6106 || n === 6107) return 'NOT_FOUND';
  if (n === 208 || n === 207) return 'INVALID_OBJECT';
  if (typeof e?.code === 'string') return e.code === 'MSSQL_ERROR' ? 'error' : e.code; // ConnectorError : TIMEOUT, CONNECT, AUTH, TLS…
  return 'error';
}

/** Exécute fn({ query }) avec le pool de la base `database` (défaut : celle du compte) ; erreurs normalisées en codes. */
export async function run(ctx, config, fn, opts = {}) {
  try {
    return await ctx.connectors.mssql.withPool(targetOf(config, opts), fn);
  } catch (e) { throw new SqlErr(codeOf(e)); }
}

export const rowsOf = (r) => r?.rows ?? [];
