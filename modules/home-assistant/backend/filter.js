// Filtrage des entités à l'ingestion : domaines autorisés + motif (glob ou /regex/) sur entity_id et friendly_name.
// Le motif vient de la configuration d'instance (non fiable) : longueur et nombre bornés, regex limitées à un sous-ensemble sûr.
export const DEFAULT_DOMAINS = 'sensor,binary_sensor,switch,climate,light,cover,scene,script,camera,automation';
export const ALWAYS_DOMAIN = 'update';
const DOMAIN_RE = /^[a-z][a-z0-9_]{0,40}$/;
const ENTITY_ID_RE = /^[a-z][a-z0-9_]{0,40}\.[a-z0-9_]{1,100}$/;
const MAX_PATTERN_LEN = 100;
const MAX_PATTERNS = 20;

export const isEntityId = (v) => typeof v === 'string' && ENTITY_ID_RE.test(v);
export const domainOf = (entityId) => String(entityId).split('.', 1)[0];

export function parseDomains(str) {
  const out = new Set();
  for (const d of String(str ?? DEFAULT_DOMAINS).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (!DOMAIN_RE.test(d)) throw Object.assign(new Error('domaine invalide'), { code: 'INVALID_CONFIG' });
    out.add(d);
  }
  return out;
}

const escapeRe = (s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');
const globToRegExp = (g) => new RegExp(`^${escapeRe(g).replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');

// Regex acceptée : pas de référence arrière, pas de groupe quantifié (évite le backtracking catastrophique).
const UNSAFE_REGEX = /\\\d|\([^)]*\)[+*{]|\(\?[<=!]/;

export function compilePatterns(str) {
  const raw = String(str ?? '').trim();
  if (!raw) return [];
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length > MAX_PATTERNS) throw Object.assign(new Error('trop de motifs'), { code: 'INVALID_CONFIG' });
  return parts.map((p) => {
    if (p.length > MAX_PATTERN_LEN) throw Object.assign(new Error('motif trop long'), { code: 'INVALID_CONFIG' });
    if (p.length > 2 && p.startsWith('/') && p.endsWith('/')) {
      const body = p.slice(1, -1);
      if (UNSAFE_REGEX.test(body)) throw Object.assign(new Error('regex non autorisée'), { code: 'INVALID_CONFIG' });
      try { return new RegExp(body, 'i'); } catch { throw Object.assign(new Error('regex invalide'), { code: 'INVALID_CONFIG' }); }
    }
    return globToRegExp(p);
  });
}

/** accepts(entityId, friendlyName?) : domaine autorisé ET (aucun motif OU un motif correspond à l'id ou au nom). */
export function createEntityFilter({ allowedDomains, entityFilterPattern } = {}) {
  const domains = parseDomains(allowedDomains);
  const patterns = compilePatterns(entityFilterPattern);
  return {
    domains,
    hasPattern: patterns.length > 0,
    domainAllowed: (entityId) => domains.has(domainOf(entityId)),
    accepts(entityId, friendlyName = '') {
      if (!isEntityId(entityId)) return false;
      // Les mises à jour sont toujours suivies (domaine `update`), quels que soient les domaines et motifs configurés.
      if (domainOf(entityId) === ALWAYS_DOMAIN) return true;
      if (!domains.has(domainOf(entityId))) return false;
      if (!patterns.length) return true;
      const name = String(friendlyName ?? '');
      return patterns.some((re) => re.test(entityId) || (name && re.test(name)));
    },
  };
}
