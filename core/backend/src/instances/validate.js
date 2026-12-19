import { MASK } from '../crypto/index.js';

export const isSecretField = (f) => f.type === 'secret' || f.encrypted === true;
const DURATION = /^\d+(ms|s|m|h|d)$/;
const isEmpty = (v) => v === undefined || v === null || v === '';

function checkValue(f, v) {
  switch (f.type) {
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'doit être un nombre';
      if (f.min !== undefined && v < f.min) return `doit être ≥ ${f.min}`;
      if (f.max !== undefined && v > f.max) return `doit être ≤ ${f.max}`;
      return null;
    case 'boolean':
      return typeof v === 'boolean' ? null : 'doit être un booléen';
    case 'select':
      return f.options?.includes(v) ? null : `doit être parmi : ${(f.options ?? []).join(', ')}`;
    case 'url':
      try {
        const u = new URL(v);
        return ['http:', 'https:'].includes(u.protocol) ? null : 'protocole http(s) attendu';
      } catch {
        return 'URL invalide';
      }
    case 'duration':
      return typeof v === 'string' && DURATION.test(v) ? null : 'durée attendue (ex: 30s, 5m)';
    default: // string, secret
      return typeof v === 'string' || (isSecretField(f) && typeof v === 'number') ? null : 'doit être une chaîne';
  }
}

/**
 * Valide `input` contre instanceConfig.schema du manifeste.
 * - create (partial=false) : champs requis imposés, défauts appliqués.
 * - update (partial=true)  : seules les clés fournies sont traitées.
 * Secrets : "" / undefined / "********" = inchangé ; null = effacer.
 * `covered` : champs fournis par une liaison au coffre-fort ; ni exigés, ni lus depuis `input`.
 * Retourne { config, secrets, clearSecrets, errors } (secrets en clair, à chiffrer par l'appelant).
 */
export function validateConfig(manifest, input = {}, { partial = false, existingSecrets = [], allowMissingSecrets = false, covered = null } = {}) {
  const fields = manifest.instanceConfig.schema;
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const errors = [];
  const config = {};
  const secrets = {};
  const clearSecrets = [];

  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { config, secrets, clearSecrets, errors: ['config: objet attendu'] };
  }
  for (const key of Object.keys(input)) if (!byKey.has(key)) errors.push(`${key}: champ inconnu`);

  for (const f of fields) {
    if (covered?.has(f.key)) continue;
    const provided = Object.hasOwn(input, f.key);
    const v = input[f.key];

    if (isSecretField(f)) {
      if (v === null) {
        if (f.required) errors.push(`${f.key}: requis`);
        else clearSecrets.push(f.key);
      } else if (provided && !isEmpty(v) && v !== MASK) {
        const err = checkValue(f, v);
        if (err) errors.push(`${f.key}: ${err}`);
        else secrets[f.key] = String(v);
      } else if (!partial && f.required && !allowMissingSecrets && !existingSecrets.includes(f.key)) {
        errors.push(`${f.key}: requis`);
      }
      continue;
    }

    if (!provided || isEmpty(v)) {
      if (provided && partial && f.required && f.default === undefined) errors.push(`${f.key}: requis`);
      else if (provided && partial) config[f.key] = f.default !== undefined ? f.default : ''; // champ optionnel vidé : l'ancienne valeur ne doit pas survivre
      else if (!partial) {
        if (f.default !== undefined) config[f.key] = f.default;
        else if (f.required) errors.push(`${f.key}: requis`);
      }
      continue;
    }
    const err = checkValue(f, v);
    if (err) errors.push(`${f.key}: ${err}`);
    else config[f.key] = v;
  }
  return { config, secrets, clearSecrets, errors };
}
