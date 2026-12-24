/**
 * Briques communes des déploiements poussés (satellites, instances de module) : citation shell, journal borné expurgé, erreur à code générique.
 * Jamais de sortie brute, de jeton ni de secret dans les journaux.
 */
export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\r/g;
const SECRET = /(olenr_|olsat_|secretref:)[A-Za-z0-9._:-]+|(--enroll-token|OLOGICOS_ENROLL_TOKEN[=:]?)\s*'?[^\s']+'?/gi;
const MAX_LINES = 200; const MAX_LINE = 300;

/**
 * Journal borné d'un déploiement : lignes sans séquences ANSI, jetons expurgés.
 * `secrets()` (optionnel) fournit les valeurs en clair à masquer (mots de passe générés) : toute occurrence devient `[expurgé]`.
 */
export function createDeployLog({ secrets = () => [] } = {}) {
  const lines = []; let partial = '';
  const scrub = (l) => {
    let t = l.replace(ANSI, '').replace(SECRET, '[expurgé]');
    // Le journal est découpé en lignes : un secret multiligne (clé privée) est masqué ligne par ligne.
    for (const s of secrets().flatMap((v) => (typeof v === 'string' ? v.split('\n') : []))) if (s.length >= 4) t = t.split(s).join('[expurgé]');
    return t;
  };
  const push = (l) => { const t = scrub(l).trimEnd().slice(0, MAX_LINE); if (t) { lines.push(t); if (lines.length > MAX_LINES) lines.shift(); } };
  return {
    add(text) { const parts = (partial + String(text ?? '')).split('\n'); partial = parts.pop() ?? ''; parts.forEach(push); },
    flush() { if (partial) { push(partial); partial = ''; } },
    snapshot() { return [...lines, ...(partial ? [scrub(partial).slice(0, MAX_LINE)] : [])]; },
  };
}

export class DeployError extends Error {
  constructor(code, statusCode = 502) { super(code); this.code = code; this.statusCode = statusCode; }
}
