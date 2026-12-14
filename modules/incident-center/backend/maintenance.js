// Fenêtres de maintenance : activité (ponctuelle ou récurrente hebdomadaire, heure locale du serveur) et ciblage. Pur.

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function validateMaintenance(m) {
  const errors = [];
  if (typeof m?.name !== 'string' || !m.name.trim() || m.name.length > 120) errors.push('name: invalid');
  if (m?.reason != null && (typeof m.reason !== 'string' || m.reason.length > 200)) errors.push('reason: invalid');
  const t = m?.target ?? {};
  for (const k of ['moduleId', 'instanceId', 'entityId']) if (t[k] != null && (typeof t[k] !== 'string' || t[k].length > 128)) errors.push(`target.${k}: invalid`);
  if (m?.kind === 'once') {
    const s = Date.parse(m.start); const e = Date.parse(m.end);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) errors.push('window: invalid');
    else if (e - s > 30 * 86_400_000) errors.push('window: too_long');
  } else if (m?.kind === 'recurring') {
    const r = m.recurrence ?? {};
    if (!Array.isArray(r.daysOfWeek) || !r.daysOfWeek.length || r.daysOfWeek.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) errors.push('recurrence.daysOfWeek: invalid');
    if (typeof r.startTime !== 'string' || !HHMM.test(r.startTime)) errors.push('recurrence.startTime: invalid');
    if (!Number.isInteger(r.durationMin) || r.durationMin < 1 || r.durationMin > 1440) errors.push('recurrence.durationMin: invalid');
  } else errors.push('kind: invalid');
  return errors;
}

/** Fenêtre [début, fin[ (ms) active à `now`, ou null. */
export function activeWindow(m, now = Date.now()) {
  if (m.enabled === false) return null;
  if (m.kind === 'once') {
    const s = +new Date(m.start); const e = +new Date(m.end);
    return now >= s && now < e ? { start: s, end: e } : null;
  }
  const r = m.recurrence;
  if (!r) return null;
  const [h, mi] = r.startTime.split(':').map(Number);
  for (const back of [0, 1]) { // aujourd'hui, et hier (fenêtre passant minuit)
    const d = new Date(now); d.setDate(d.getDate() - back);
    if (!r.daysOfWeek.includes(d.getDay())) continue;
    d.setHours(h, mi, 0, 0);
    const s = +d; const e = s + r.durationMin * 60_000;
    if (now >= s && now < e) return { start: s, end: e };
  }
  return null;
}

/** Prochaine ouverture (ms) d'une fenêtre planifiée, ou null (UI : « à venir »). */
export function nextStart(m, now = Date.now()) {
  if (m.enabled === false) return null;
  if (m.kind === 'once') { const s = +new Date(m.start); return s > now ? s : null; }
  const r = m.recurrence; if (!r) return null;
  const [h, mi] = r.startTime.split(':').map(Number);
  for (let i = 0; i < 8; i++) {
    const d = new Date(now); d.setDate(d.getDate() + i); d.setHours(h, mi, 0, 0);
    if (r.daysOfWeek.includes(d.getDay()) && +d > now) return +d;
  }
  return null;
}

/** Une maintenance couvre une alerte si chaque critère renseigné correspond (absent = joker). */
export function matches(m, { moduleId, instanceId, entityId }) {
  const t = m.target ?? {};
  return (!t.moduleId || t.moduleId === moduleId) && (!t.instanceId || t.instanceId === String(instanceId ?? '')) && (!t.entityId || t.entityId === entityId);
}

const specificity = (m) => ['moduleId', 'instanceId', 'entityId'].filter((k) => m.target?.[k]).length;

/** Maintenance active la plus précise couvrant l'alerte, ou null. */
export function findActive(list, alert, now = Date.now()) {
  return list.filter((m) => matches(m, alert) && activeWindow(m, now)).sort((a, b) => specificity(b) - specificity(a))[0] ?? null;
}
