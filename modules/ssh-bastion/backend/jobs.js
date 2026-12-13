import { getManager } from './sessionManager.js';
import { purge as purgeAudit } from './store.js';

/** Purge horaire de l'audit expiré + balayage des sessions inactives (en plus du minuteur interne). */
export async function purge(_instance, ctx) {
  await purgeAudit(ctx);
  getManager()?.sweepIdle();
  return undefined;
}
