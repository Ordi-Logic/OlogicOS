// Tick 5 s : planification (cron / intervalle) + purge horaire de l'historique. Applique la config de l'instance unique.
let lastPurge = 0;
export async function tick(instance, ctx) {
  const { engine, store } = ctx;
  const c = instance.config ?? {};
  if (Number.isInteger(c.maxConcurrentRuns)) engine.cfg.maxConcurrentRuns = c.maxConcurrentRuns;
  if (Number.isInteger(c.defaultRunTimeoutSec)) engine.cfg.runTimeoutSec = c.defaultRunTimeoutSec;
  await engine.tick();
  if (Date.now() - lastPurge > 3_600_000) {
    lastPurge = Date.now();
    await store.purgeRuns(new Date(Date.now() - (Number.isInteger(c.retentionDays) ? c.retentionDays : 30) * 86_400_000)).catch(() => {});
  }
  return { status: 'ok' };
}
