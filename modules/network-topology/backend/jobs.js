let lastPurge = 0;
export async function rebuild(instance, ctx, { signal } = {}) {
  const { engine, store } = ctx;
  const c = instance.config ?? {};
  engine.setConfig({ autoRebuildSec: Number.isFinite(c.autoRebuildSec) ? c.autoRebuildSec : 60 });
  if (engine.due()) await engine.build({ signal });
  if (Date.now() - lastPurge > 3_600_000) { lastPurge = Date.now(); await store.purge().catch(() => {}); }
  return { status: 'ok' };
}
