// Surveillance des expirations du coffre : une passage au démarrage puis quotidien. L'état notifié est persisté sur l'entrée,
// un redémarrage ne réémet donc rien. Les payloads ne portent que l'id, le libellé et la date.
import { visibilityOf } from '../auth/ownership.js';

const DAY_MS = 86_400_000;
const DEFAULT_WINDOW_DAYS = 14;

export function expiryStateOf(entry, now) {
  if (!entry.expiresAt) return null;
  const left = new Date(entry.expiresAt).getTime() - now;
  if (left <= 0) return 'expired';
  return left <= (entry.rotationReminderDays ?? DEFAULT_WINDOW_DAYS) * DAY_MS ? 'expiring' : null;
}

export function createExpiryWatcher({ repo, bus, log = console, now = () => Date.now(), intervalMs = DAY_MS }) {
  let timer = null;
  let chain = Promise.resolve();
  const serial = (fn) => { const run = chain.then(fn); chain = run.catch(() => {}); return run; };

  // Le nom d'une entrée privée ne part pas dans les événements, que d'autres que son propriétaire lisent.
  const nameOf = (e) => (visibilityOf(e) === 'private' && e.ownerId ? '🔒' : e.label);
  const emit = (state, entry) => bus.emit({
    type: `core.vault.credential_${state}`,
    severity: state === 'restored' ? 'info' : state === 'expired' ? 'critical' : 'warning',
    persist: true,
    payload: { entity: { id: entry.id, name: nameOf(entry) }, label: nameOf(entry), expiresAt: entry.expiresAt ? new Date(entry.expiresAt).toISOString() : null },
  });

  async function checkEntry(entry) {
    const state = expiryStateOf(entry, now());
    const previous = entry.notified ?? null;
    if (state === previous) return;
    await repo.update(entry.id, { notified: state });
    emit(state ?? 'restored', entry);
  }

  return {
    tick: () => serial(async () => { for (const e of await repo.list()) await checkEntry(e); }),
    /** Après création ou modification d'une entrée : réévaluée tout de suite. */
    check: (id) => serial(async () => { const e = await repo.findById(id); if (e) await checkEntry(e); }),
    /** Entrée supprimée : son éventuel incident est refermé. */
    removed: (entry) => serial(async () => { if (entry.notified) emit('restored', entry); }),
    start() {
      const run = () => this.tick().catch((e) => log.error?.({ err: e.message }, 'Coffre : surveillance des expirations en erreur'));
      run();
      timer = setInterval(run, intervalMs);
      timer.unref?.();
    },
    stop() { clearInterval(timer); timer = null; },
  };
}
