// Mises à jour Home Assistant : entités `update.*` (Core, OS, Supervisor, add-ons, HACS, appareils).
// Aucune requête dédiée : tout vient du cache alimenté par le WebSocket (get_states + state_changed).
const FEATURE_INSTALL = 1;
const FEATURE_BACKUP = 8;
const FEATURE_PROGRESS = 4;
const FEATURE_RELEASE_NOTES = 16;

const str = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);

/** Vue réduite d'une entité `update.*` (jamais d'attribut brut). */
export function updateView(e) {
  const a = e.attributes ?? {};
  const feat = Number(a.supported_features) || 0;
  return {
    entityId: e.entityId,
    title: str(a.title, 120) ?? str(a.friendly_name, 120) ?? e.entityId,
    name: str(a.friendly_name, 120) ?? e.entityId,
    installed: str(a.installed_version, 80),
    latest: str(a.latest_version, 80),
    available: e.state === 'on',
    skipped: str(a.skipped_version, 80),
    releaseUrl: /^https?:\/\//.test(a.release_url ?? '') ? String(a.release_url).slice(0, 500) : null,
    releaseSummary: str(a.release_summary, 500),
    inProgress: a.in_progress === true || (typeof a.in_progress === 'number' && a.in_progress > 0),
    progress: Number.isFinite(Number(a.update_percentage)) && a.update_percentage !== undefined ? Number(a.update_percentage) : null,
    canInstall: (feat & FEATURE_INSTALL) !== 0,
    supportsBackup: (feat & FEATURE_BACKUP) !== 0,
    supportsProgress: (feat & FEATURE_PROGRESS) !== 0,
    hasReleaseNotes: (feat & FEATURE_RELEASE_NOTES) !== 0,
  };
}

/** Mises à jour de l'instance : `onlyAvailable` (défaut) ne garde que celles à l'état `on` ou en cours. */
export function listUpdates(cache, { onlyAvailable = true } = {}) {
  const items = cache.list({ domain: 'update', limit: 200 }).items.map(updateView);
  return onlyAvailable ? items.filter((u) => u.available || u.inProgress) : items;
}

/**
 * Détection one-shot (motif Plex) : une notification par couple (entité, version proposée), réarmée quand l'entité
 * repasse à `off`. Suit aussi la fin d'une installation (`in_progress` → false) : installed ou failed.
 */
export function createUpdateTracker({ emit, instanceId }) {
  const notified = new Map(); // entityId → latest notifié
  const meta = (u) => ({ entity: { type: 'service', name: u.title }, rawOutput: `${u.title}: ${u.installed ?? '?'} → ${u.latest ?? '?'}` });
  const payload = (u) => ({ entityId: u.entityId, title: u.title, installed: u.installed, latest: u.latest, releaseUrl: u.releaseUrl, ...meta(u) });

  function check(e, previous) {
    if (!e) return;
    const u = updateView(e);
    const prev = previous ? updateView(previous) : null;
    if (u.available && u.latest && u.latest !== u.skipped) {
      if (notified.get(u.entityId) !== u.latest) {
        notified.set(u.entityId, u.latest);
        emit('home-assistant.update.available', payload(u), { instanceId, severity: 'info', persist: true });
      }
    } else if (!u.available) notified.delete(u.entityId);
    if (prev?.inProgress && !u.inProgress) {
      const done = prev.installed !== u.installed && u.installed === prev.latest;
      emit(done ? 'home-assistant.update.installed' : 'home-assistant.update.failed', payload(u), { instanceId, severity: done ? 'info' : 'warning', persist: true });
    }
  }

  return {
    /** Après get_states : notifie les mises à jour déjà en attente. */
    scan(cache) { for (const e of cache.list({ domain: 'update', limit: 200 }).items) check(e, null); },
    /** Sur chaque delta (résultat de cache.apply). */
    observe(r) { if (r?.entity?.domain === 'update') check(r.entity, r.previous); else if (r?.removed && r.previous?.domain === 'update') notified.delete(r.previous.entityId); },
  };
}
