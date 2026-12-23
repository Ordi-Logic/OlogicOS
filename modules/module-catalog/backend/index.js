import { createRoutes } from './routes.js';
import { createMcp } from './mcp.js';

/** Événements du moteur (cœur) réémis au nom du module : alertes par instance, incidents, automatisations. */
const RELAY = { completed: 'batch_completed', failed: 'batch_failed', rolled_back: 'batch_rolled_back', repair_needed: 'repair_needed' };
const SEVERITY = { completed: 'info', failed: 'warning', rolled_back: 'error', repair_needed: 'warning' };

export async function register(ctx) {
  if (!ctx.moduleCatalog) throw new Error('Catalogue de modules indisponible sur cette installation');
  await createRoutes(ctx);
  for (const [k, name] of Object.entries(RELAY)) {
    ctx.events.on(`system.modules.${k}`, async (ev) => {
      ctx.events.emit(`module-catalog.${name}`, { ...ev.payload }, { severity: SEVERITY[k] });
      if (k !== 'completed') return;
      // Premier lot réussi après un échec : ferme l'incident ouvert par `batch_failed`.
      const rows = (await ctx.moduleCatalog.history({ limit: 50 }).catch(() => [])).filter((h) => h.id !== ev.payload?.historyId);
      const lastOk = rows.findIndex((h) => h.status === 'completed');
      if ((lastOk < 0 ? rows : rows.slice(0, lastOk)).some((h) => h.status === 'failed')) ctx.events.emit('module-catalog.batch_recovered', { historyId: ev.payload?.historyId ?? null }, { severity: 'info' });
    });
  }
  return { mcp: createMcp(ctx) };
}
