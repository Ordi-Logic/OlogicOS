// Accès Oracle via le connecteur cœur (ctx.connectors.oracle, driver `oracledb` en mode Thin) : aucun pilote importé ici.
import { OraErr } from './validate.js';

/** Cible construite à CHAQUE appel depuis la config déchiffrée. `serviceName` (défaut) ou `sid`. */
export function targetOf(config, { timeoutMs = 8000 } = {}) {
  const sid = typeof config.sid === 'string' && config.sid.trim() ? config.sid.trim() : undefined;
  const service = typeof config.serviceName === 'string' && config.serviceName.trim() ? config.serviceName.trim() : undefined;
  return {
    host: String(config.host ?? '').trim(), port: Number(config.port) || 1521,
    ...(sid && !service ? { sid } : { serviceName: service }),
    username: config.username, password: config.password, tls: config.tls === true, timeoutMs,
  };
}

/** Code exposable : jamais le message brut du serveur (peut contenir hôte, schéma, identifiants). */
export function codeOf(e) {
  if (e instanceof OraErr) return e.code;
  if (typeof e?.code === 'string') return e.code === 'ORACLE_ERROR' ? 'error' : e.code; // ConnectorError : TIMEOUT, CONNECT, AUTH, PERMISSION…
  return 'error';
}

/** Exécute fn({ query, userQuery, kill }) ; erreurs normalisées en codes. */
export async function run(ctx, config, fn, opts = {}) {
  try {
    return await ctx.connectors.oracle.withPool(targetOf(config, opts), fn);
  } catch (e) { throw new OraErr(codeOf(e)); }
}

export const rowsOf = (r) => r?.rows ?? [];
