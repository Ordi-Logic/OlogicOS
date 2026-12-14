// Politiques d'escalade : validation, sélection, planification des paliers et envoi via le hub d'intégrations.
// Aucune config de canal en dur : les paliers référencent des instances du hub (`integrationId`).
import { SEVERITY_RANK } from './classify.js';

const MAX_STEPS = 6;
const EMAILS = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

export function validatePolicy(p) {
  const errors = [];
  if (typeof p?.name !== 'string' || !p.name.trim() || p.name.length > 120) errors.push('name: invalid');
  if (p?.lang != null && !['fr', 'en'].includes(p.lang)) errors.push('lang: invalid');
  const m = p?.match ?? {};
  if (m.minSeverity != null && !['info', 'warning', 'critical'].includes(m.minSeverity)) errors.push('match.minSeverity: invalid');
  for (const k of ['modules', 'instanceIds']) if (m[k] != null && (!Array.isArray(m[k]) || m[k].length > 50 || m[k].some((x) => typeof x !== 'string' || x.length > 64))) errors.push(`match.${k}: invalid`);
  const steps = p?.steps;
  if (!Array.isArray(steps) || steps.length > MAX_STEPS) errors.push('steps: invalid');
  else steps.forEach((s, i) => {
    if (!Number.isInteger(s?.afterMin) || s.afterMin < 0 || s.afterMin > 10_080) errors.push(`steps[${i}].afterMin: invalid`);
    if (!['notification', 'email'].includes(s?.channel)) errors.push(`steps[${i}].channel: invalid`);
    if (typeof s?.integrationId !== 'string' || !s.integrationId || s.integrationId.length > 64) errors.push(`steps[${i}].integrationId: invalid`);
    if (s?.onlySeverity != null && s.onlySeverity !== 'critical') errors.push(`steps[${i}].onlySeverity: invalid`);
    if (s?.to != null && (typeof s.to !== 'string' || s.to.length > 500 || (s.to && !s.to.split(/[,;]\s*/).every((x) => EMAILS.test(x.trim()))))) errors.push(`steps[${i}].to: invalid`);
  });
  return errors;
}

/** Normalise une politique validée (champs connus uniquement, paliers triés). */
export function normalizePolicy(p) {
  return {
    name: p.name.trim(), enabled: p.enabled !== false, priority: Number.isInteger(p.priority) ? p.priority : 100,
    lang: p.lang === 'en' ? 'en' : 'fr', notifyOnResolve: p.notifyOnResolve === true,
    match: { modules: p.match?.modules ?? [], instanceIds: p.match?.instanceIds ?? [], minSeverity: p.match?.minSeverity ?? 'warning' },
    steps: [...p.steps].map((s) => ({ afterMin: s.afterMin, channel: s.channel, integrationId: s.integrationId, ...(s.to ? { to: s.to } : {}), ...(s.onlySeverity ? { onlySeverity: 'critical' } : {}) })).sort((a, b) => a.afterMin - b.afterMin),
  };
}

/** Première politique active (par priorité croissante) correspondant à l'incident. `policies` déjà triées. */
export function pickPolicy(policies, inc) {
  return policies.find((p) => p.enabled !== false && p.steps?.length
    && (!p.match?.modules?.length || p.match.modules.includes(inc.sourceModule))
    && (!p.match?.instanceIds?.length || p.match.instanceIds.includes(String(inc.sourceInstanceId)))
    && (SEVERITY_RANK[inc.severity] ?? 0) >= (SEVERITY_RANK[p.match?.minSeverity ?? 'warning'] ?? 1)) ?? null;
}

/** Premier palier applicable à partir de `fromIndex` (saute les paliers réservés aux critiques). */
export function nextStep(policy, inc, fromIndex) {
  for (let i = fromIndex; i < policy.steps.length; i++) {
    const s = policy.steps[i];
    if (s.onlySeverity === 'critical' && inc.severity !== 'critical') continue;
    return { index: i, step: s, at: +new Date(inc.escalationBase ?? inc.firstSeenAt) + s.afterMin * 60_000 };
  }
  return null;
}

const LABEL = { critical: { fr: 'CRITIQUE', en: 'CRITICAL' }, warning: { fr: 'AVERTISSEMENT', en: 'WARNING' }, info: { fr: 'INFO', en: 'INFO' } };

/** Contenu bilingue d'une notification (aucun secret : titre, source, compteurs). */
export function buildMessage(inc, lang = 'fr', { resolved = false } = {}) {
  const fr = lang !== 'en';
  const head = resolved ? (fr ? 'RÉTABLI' : 'RESOLVED') : LABEL[inc.severity]?.[fr ? 'fr' : 'en'] ?? inc.severity;
  const title = `[${head}] ${(inc.title?.[fr ? 'fr' : 'en'] ?? inc.fingerprint)}`.slice(0, 200);
  const lines = fr
    ? [`Source : ${inc.sourceModule}${inc.sourceInstanceName ? ` / ${inc.sourceInstanceName}` : ''}`, `Occurrences : ${inc.occurrenceCount}`, `Depuis : ${new Date(inc.firstSeenAt).toISOString()}`, `Incident : ${inc._id}`]
    : [`Source: ${inc.sourceModule}${inc.sourceInstanceName ? ` / ${inc.sourceInstanceName}` : ''}`, `Occurrences: ${inc.occurrenceCount}`, `Since: ${new Date(inc.firstSeenAt).toISOString()}`, `Incident: ${inc._id}`];
  return { title, message: lines.join('\n'), severity: resolved ? 'info' : inc.severity };
}

/** Envoie un palier via le hub. Ne lève jamais : { ok, code }. */
export async function sendStep(ctx, step, inc, policy, opts = {}) {
  const { title, message, severity } = buildMessage(inc, policy.lang, opts);
  try {
    if (!ctx.integrations) return { ok: false, code: 'UNAVAILABLE' };
    if (step.channel === 'email') {
      return await ctx.integrations.email.send({ instanceId: step.integrationId, ...(step.to ? { to: step.to } : {}), subject: title, hud: { title, message, severity, lang: policy.lang } });
    }
    return await ctx.integrations.notify({ instanceId: step.integrationId, severity, title, message });
  } catch (e) {
    return { ok: false, code: typeof e?.code === 'string' ? e.code : 'FAILED' };
  }
}
