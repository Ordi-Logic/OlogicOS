// Accès MySQL / MariaDB via le connecteur cœur (ctx.connectors.mysql) : aucun pilote importé ici.
// Un pool borné (3 connexions) par instance est tenu par le connecteur ; la base se choisit par `database`, jamais par un `USE` écrit ici.
import { MyErr, checkDbName } from './validate.js';

/** Cible construite à CHAQUE appel depuis la config déchiffrée. */
export function targetOf(config, { database, timeoutMs = 8000 } = {}) {
  const db = database ?? (typeof config.defaultDatabase === 'string' && config.defaultDatabase.trim() ? config.defaultDatabase.trim() : undefined);
  return {
    host: String(config.host ?? '').trim(),
    port: Number(config.port) || 3306,
    username: config.username, password: config.password,
    ...(db ? { database: checkDbName(db) } : {}),
    sslEnabled: config.sslEnabled === true,
    ignoreSslErrors: config.ignoreSslErrors !== false,
    timeoutMs,
  };
}

/** Code exposable : jamais le message brut du serveur (peut contenir hôte, schéma, identifiants). */
export function codeOf(e) {
  if (e instanceof MyErr) return e.code;
  if (typeof e?.code === 'string') return e.code === 'MYSQL_ERROR' ? 'error' : e.code; // ConnectorError : TIMEOUT, CONNECT, AUTH, TLS, PERMISSION…
  return 'error';
}

/**
 * Exécute fn({ query, userQuery, utility, kill, ownThreadIds, quote }) avec le pool de l'instance ; erreurs normalisées en codes.
 * `database` n'est PAS une base par défaut du pool : il est passé à `userQuery`/`query` (opts.database) pour un `USE` ponctuel.
 */
export async function run(ctx, config, fn, opts = {}) {
  try {
    return await ctx.connectors.mysql.withPool(targetOf(config, { timeoutMs: opts.timeoutMs }), fn);
  } catch (e) { throw new MyErr(codeOf(e)); }
}

export const rowsOf = (r) => r?.rows ?? [];

/** Détection du moteur depuis `SELECT VERSION()` + `@@version_comment`. */
export function detectEngine(row) {
  const version = String(row?.version ?? '');
  const comment = String(row?.flavor ?? '');
  const flavor = /mariadb/i.test(`${version} ${comment}`) ? 'mariadb' : 'mysql';
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(version);
  const [major, minor, patch] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [null, null, null];
  const label = flavor === 'mariadb' ? 'MariaDB' : 'MySQL';
  return { flavor, label, major, minor, patch, versionNumber: m ? m[0] : null, version: m ? `${label} ${m[0]}` : label };
}

/** `SHOW REPLICA STATUS` existe depuis MySQL 8.0.22 / MariaDB 10.5.1 ; `SHOW SLAVE STATUS` a disparu de MySQL 8.4. */
export const preferReplicaSyntax = (e) => (e.flavor === 'mariadb'
  ? (e.major > 10 || (e.major === 10 && (e.minor > 5 || (e.minor === 5 && (e.patch ?? 0) >= 1))))
  : (e.major > 8 || (e.major === 8 && (e.minor > 0 || (e.patch ?? 0) >= 22))));
