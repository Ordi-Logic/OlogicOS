// Détection de fraîcheur (RPO) : fonction pure, `now` injecté. Aucune I/O.
const H = 3_600_000;

/**
 * Classe un actif : failed > stale > warning > healthy.
 * Champs lus : lastSuccessAt, lastRunAt, lastRunStatus ('ok'|'warning'|'failed'|null), verifyState ('ok'|'failed'|'none'|'na').
 */
export function classify(a, now, maxAgeH) {
  const success = a.lastSuccessAt ? Date.parse(a.lastSuccessAt) : NaN;
  const run = a.lastRunAt ? Date.parse(a.lastRunAt) : NaN;
  const ageH = Number.isFinite(success) ? Math.max(0, Math.round(((now - success) / H) * 10) / 10) : null;
  // Échec : dernier job en erreur et aucun succès plus récent que lui.
  if (a.lastRunStatus === 'failed' && (!Number.isFinite(success) || (Number.isFinite(run) && run > success))) return { state: 'failed', reason: 'last_run_failed', rpoAgeH: ageH };
  if (!Number.isFinite(success)) return { state: 'stale', reason: 'never', rpoAgeH: null };
  if (now - success > maxAgeH * H) return { state: 'stale', reason: 'age', rpoAgeH: ageH };
  if (a.lastRunStatus === 'warning') return { state: 'warning', reason: 'run_warning', rpoAgeH: ageH };
  if (a.verifyState === 'failed') return { state: 'warning', reason: 'verify_failed', rpoAgeH: ageH };
  if (a.verifyState === 'none') return { state: 'warning', reason: 'not_verified', rpoAgeH: ageH };
  return { state: 'healthy', reason: null, rpoAgeH: ageH };
}

export function summarize(assets) {
  const c = { total: assets.length, healthy: 0, warning: 0, stale: 0, failed: 0 };
  for (const a of assets) c[a.state] += 1;
  return { ...c, protected: c.total - c.stale - c.failed };
}
