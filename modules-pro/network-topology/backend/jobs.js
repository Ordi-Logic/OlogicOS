let lastPurge = 0;
export async function rebuild(instance, ctx, { signal } = {}) {
  const { engine, store } = ctx;
  const c = instance.config ?? {};
  const days = Number.isFinite(c.offlineRetentionDays) ? c.offlineRetentionDays : 14;
  engine.setConfig({ autoRebuildSec: Number.isFinite(c.autoRebuildSec) ? c.autoRebuildSec : 60, offlineRetentionDays: days });
  if (engine.due()) await engine.build({ signal });
  if (Date.now() - lastPurge > 3_600_000) { lastPurge = Date.now(); await store.purge(days).catch(() => {}); }
  return { status: 'ok' };
}
