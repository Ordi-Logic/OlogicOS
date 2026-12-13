import { startScan } from './scanner.js';
import * as S from './state.js';

// Tick fixe (5 s) ; l'espacement réel suit pollingIntervalSec. Le scan s'exécute en arrière-plan
// (il dépasse JOB_TIMEOUT_MS pour une plage) : le job ne fait que le déclencher quand il est dû.
export async function scan(instance, ctx) {
  const every = Math.min(Math.max(Number(instance.config?.pollingIntervalSec) || 900, 60), 86_400) * 1000;
  if (S.getRunning(instance.id) || Date.now() - S.getLastRun(instance.id) < every) return undefined;
  S.setLastRun(instance.id, Date.now()); // même en cas d'échec de démarrage : pas de boucle serrée
  const r = await startScan(instance, ctx, { trigger: 'schedule' });
  if (!r.ok && r.error === 'invalid_config') return { status: 'degraded' };
  return undefined;
}
