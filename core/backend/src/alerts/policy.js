// Politique d'alerte par instance : validation stricte + résolution (défauts du manifeste ⊕ surcharges de l'instance).
// Pur, sans E/S. Seuls les écarts aux valeurs par défaut sont stockés dans `module_instances.alertPolicies`.

export const SEVERITY_OVERRIDES = ['default', 'info', 'warning', 'critical'];
export const POLICY_KEYS = ['enabled', 'consecutiveCount', 'cooldownMinutes', 'severityOverride', 'thresholdOverride'];
export const MAX_COOLDOWN_MIN = 1440;
const DEFAULT_INTERVAL_SEC = 60;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const definitionsOf = (manifest) => manifest?.alertDefinitions ?? [];
export const definitionFor = (manifest, eventKey) => definitionsOf(manifest).find((d) => d.eventKey === eventKey) ?? null;

/** Valeurs effectives d'une alerte : défauts du manifeste surchargés par la politique stockée. */
export function effectivePolicy(def, stored = {}) {
  const s = isPlainObject(stored) ? stored : {};
  const sev = s.severityOverride && s.severityOverride !== 'default' ? s.severityOverride : null;
  return {
    eventKey: def.eventKey,
    enabled: typeof s.enabled === 'boolean' ? s.enabled : def.defaultEnabled !== false,
    consecutiveCount: Number.isInteger(s.consecutiveCount) ? s.consecutiveCount : (def.defaultConsecutiveCount ?? 1),
    cooldownMinutes: Number.isFinite(s.cooldownMinutes) ? s.cooldownMinutes : 0,
    severityOverride: sev,
    severity: sev ?? def.defaultSeverity ?? null,
    threshold: def.defaultThreshold ? (Number.isFinite(s.thresholdOverride) ? s.thresholdOverride : def.defaultThreshold.value) : null,
  };
}

/**
 * Valide une politique partielle pour UNE alerte. `null` sur un champ = retour à la valeur par défaut (champ supprimé).
 * Retourne { policy, errors } où policy ne contient que les champs fournis non nuls.
 */
export function validateOne(def, input) {
  const errors = [];
  const policy = {};
  const k = def.eventKey;
  if (!isPlainObject(input)) return { policy, errors: [`${k}: objet attendu`] };
  for (const key of Object.keys(input)) if (!POLICY_KEYS.includes(key)) errors.push(`${k}.${key}: champ inconnu`);
  const has = (key) => Object.hasOwn(input, key) && input[key] !== null && input[key] !== undefined;
  if (has('enabled')) typeof input.enabled === 'boolean' ? (policy.enabled = input.enabled) : errors.push(`${k}.enabled: booléen attendu`);
  if (has('consecutiveCount')) {
    const v = input.consecutiveCount;
    Number.isInteger(v) && v >= 1 && v <= 20 ? (policy.consecutiveCount = v) : errors.push(`${k}.consecutiveCount: entier entre 1 et 20`);
  }
  if (has('cooldownMinutes')) {
    const v = input.cooldownMinutes;
    Number.isInteger(v) && v >= 0 && v <= MAX_COOLDOWN_MIN ? (policy.cooldownMinutes = v) : errors.push(`${k}.cooldownMinutes: entier entre 0 et ${MAX_COOLDOWN_MIN}`);
  }
  if (has('severityOverride')) {
    SEVERITY_OVERRIDES.includes(input.severityOverride) ? (policy.severityOverride = input.severityOverride) : errors.push(`${k}.severityOverride: ${SEVERITY_OVERRIDES.join('|')}`);
  }
  if (has('thresholdOverride')) {
    const v = input.thresholdOverride; const t = def.defaultThreshold;
    if (!t) errors.push(`${k}.thresholdOverride: cette alerte n'a pas de seuil`);
    else if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(`${k}.thresholdOverride: nombre attendu`);
    else if ((t.min !== undefined && v < t.min) || (t.max !== undefined && v > t.max)) errors.push(`${k}.thresholdOverride: entre ${t.min ?? '-∞'} et ${t.max ?? '+∞'}`);
    else policy.thresholdOverride = v;
  }
  return { policy, errors };
}

/** Valide un dictionnaire complet { eventKey: policy } (remplacement). Un eventKey à `null`/{} est retiré. */
export function validateAll(manifest, input) {
  const errors = []; const out = {};
  if (!isPlainObject(input)) return { alertPolicies: out, errors: ['alertPolicies: objet attendu'] };
  for (const [eventKey, raw] of Object.entries(input)) {
    const def = definitionFor(manifest, eventKey);
    if (!def) { errors.push(`${eventKey}: alerte inconnue pour ce module`); continue; }
    if (raw === null) continue;
    const { policy, errors: e } = validateOne(def, raw);
    errors.push(...e);
    if (Object.keys(policy).length) out[eventKey] = policy;
  }
  return { alertPolicies: out, errors };
}

/** Intervalle de polling d'une instance en secondes : config.pollingIntervalSec, sinon intervalle du job, sinon 60 s. */
export function intervalSecOf(instance, jobIntervalMs) {
  const c = Number(instance?.config?.pollingIntervalSec);
  if (Number.isFinite(c) && c > 0) return c;
  if (Number.isFinite(jobIntervalMs) && jobIntervalMs > 0) return Math.max(1, Math.round(jobIntervalMs / 1000));
  return DEFAULT_INTERVAL_SEC;
}
