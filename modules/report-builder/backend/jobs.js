import { lastSlot } from './schedule.js';
import { generateReport } from './engine.js';
import * as store from './store.js';

const SYSTEM = { id: 'scheduler', role: 'system', allowedModules: '*' };

/** Toutes les 5 min : génère les rapports dont le créneau est échu et pas encore archivé (idempotent par `slot`). */
export async function tick(instance, ctx) {
  const iid = String(instance.id);
  let generated = 0;
  for (const t of await store.listTemplates(ctx, iid)) {
    const s = lastSlot(t.schedule);
    if (!s) continue;
    const prev = await store.lastScheduled(ctx, iid, t.id);
    if (prev && (prev.slot === s.slot || new Date(prev.generatedAt) >= s.at)) continue;
    try {
      await generateReport(ctx, instance, { templateId: t.id, period: { periodDays: t.schedule.periodDays ?? 7 }, includeAi: t.sections.some((x) => x.type === 'executive-summary' && x.config?.ai), actor: SYSTEM, trigger: 'schedule', slot: s.slot, delivery: t.delivery ?? null });
      generated++;
    } catch (e) {
      ctx.logger.warn({ templateId: t.id, code: e.code ?? 'error' }, 'Génération planifiée échouée');
    }
  }
  return { status: 'ok', generated };
}

/** Rétention : supprime les archives plus anciennes que `retentionDays`. */
export async function prune(instance, ctx) {
  const days = store.settingsOf(instance).retentionDays;
  const n = await store.pruneArchives(ctx, String(instance.id), new Date(Date.now() - days * 86_400_000));
  return { status: 'ok', pruned: n };
}
