// Accès MongoDB via le connecteur cœur (ctx.connectors.mongo) : aucun pilote importé ici.
// Le pool est tenu par le connecteur (clé = URI complète + délai ; fermeture après inactivité).
// TLS est porté par l'URI (paramètres tls / tlsAllowInvalidCertificates) donc par la clé de pool.
const URI_RE = /^mongodb(\+srv)?:\/\/[^\s]+$/;

export class MongoErr extends Error {
  constructor(code, message) { super(message ?? code); this.code = code; }
}

export function withTlsParams(uri, { tlsEnabled = false, allowInvalidCertificates = false } = {}) {
  if (typeof uri !== 'string' || !URI_RE.test(uri)) throw new MongoErr('invalid_target');
  if (!tlsEnabled && !allowInvalidCertificates) return uri;
  const [head0, query = ''] = uri.split('?');
  const rest = head0.replace(/^mongodb(\+srv)?:\/\//, '');
  const head = rest.includes('/') ? head0 : `${head0}/`;
  const q = new URLSearchParams(query);
  q.set('tls', 'true');
  if (allowInvalidCertificates) q.set('tlsAllowInvalidCertificates', 'true');
  return `${head}?${q.toString()}`;
}

export function targetOf(config, { db, timeoutMs = 8000 } = {}) {
  return { uri: withTlsParams(config.connectionUri, { tlsEnabled: config.tlsEnabled === true, allowInvalidCertificates: config.allowInvalidCertificates === true }), ...(db ? { db } : {}), timeoutMs };
}

/** Code d'erreur exposable : jamais le message brut du serveur (peut contenir hôte ou identifiants). */
export function codeOf(e) {
  if (e instanceof MongoErr) return e.code;
  if (typeof e?.code === 'string') return e.code; // ConnectorError (TIMEOUT, CONNECT, AUTH, TLS…)
  const n = e?.code;
  if (n === 13 || n === 18 || e?.codeName === 'Unauthorized' || e?.codeName === 'AuthenticationFailed') return 'AUTH';
  if (n === 50 || e?.codeName === 'MaxTimeMSExpired') return 'TIMEOUT';
  if (n === 26 || e?.codeName === 'NamespaceNotFound') return 'NOT_FOUND';
  if (n === 85 || n === 86 || n === 68 || n === 276) return 'INDEX_ERROR';
  return 'error';
}

/** Exécute fn(db) sur la base `db` (défaut : admin) avec le pool du connecteur ; erreurs normalisées en codes. */
export async function run(ctx, config, fn, opts = {}) {
  try {
    return await ctx.connectors.mongo.withDb(targetOf(config, { db: opts.db ?? 'admin', timeoutMs: opts.timeoutMs }), fn);
  } catch (e) { throw new MongoErr(codeOf(e)); }
}
