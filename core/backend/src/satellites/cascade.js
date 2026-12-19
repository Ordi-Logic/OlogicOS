import { classify, inWindow, clean } from '../updater/semver.js';

const TICK_MS = 2 * 60_000;
const STALE_RUNNING_MS = 15 * 60_000; // une mise à jour « running » plus ancienne est considérée perdue
const MAX_PARALLEL = 2; // satellites en cours de mise à jour simultanément (étalement du risque)

/**
 * Mise à jour en cascade : une fois le maître à jour, ses satellites EN LIGNE et en retard sont mis à niveau automatiquement,
 * vers la version du maître uniquement (jamais un autre tag), avec le même pipeline que le bouton « Mettre à jour »
 * (`hub.selfUpdate` : release officielle du dépôt du satellite, SHA-256, chien de garde, retour arrière).
 * Opt-in (`updater.cascadeSatellites`), mêmes garde-fous que l'auto-update du maître (licence `auto-updater`, fenêtre de maintenance).
 * Un échec n'est jamais retenté pour la même version cible : la console l'affiche, l'admin décide.
 */
export function createSatelliteCascade({ service, hub, masterUpdate = null, settings, license, updater = null, bus, log = console, version, autoAllowed = () => true, clock = () => Date.now(), timers = true }) {
  let timer = null;
  let ticking = false;
  const refused = new Map(); // satelliteId -> version cible refusée par le satellite (MANUAL_REQUIRED, DISABLED…)
  const target = clean(version);

  const eligible = (s) => {
    if (!s || s.status === 'revoked' || !hub.isOnline(s._id)) return false;
    if (!classify(clean(s.version), target)) return false; // inconnue, à jour, ou plus récente que le maître : jamais de rétrogradation
    if (refused.get(String(s._id)) === target) return false;
    const u = s.lastUpdate;
    if (u?.to && clean(u.to) === target && (u.status === 'failed' || u.status === 'rolled_back')) return false; // échec déjà constaté : pas de boucle
    return true;
  };
  const inFlight = (s) => {
    const u = s.lastUpdate;
    return u?.status === 'running' && (clock() - new Date(u.at ?? 0).getTime()) < STALE_RUNNING_MS;
  };

  /** Un passage : lance au plus `MAX_PARALLEL − en cours` mises à jour. Retourne les satellites sollicités. */
  async function tick() {
    if (ticking || !target) return [];
    const c = settings.get().updater ?? {};
    if (!c.enabled || !c.cascadeSatellites) return [];
    if (!license.hasFeature('satellites') || !autoAllowed()) return [];
    if (updater?.isBusy?.()) return []; // le maître lui-même est en cours de mise à jour
    if (!inWindow(c.maintenanceWindow, new Date(clock()), settings.get().general?.timezone || 'UTC')) return [];
    ticking = true;
    const started = [];
    try {
      const all = await service.list();
      let slots = MAX_PARALLEL - all.filter((s) => s.status !== 'revoked' && inFlight(s)).length;
      for (const s of all.filter((x) => eligible(x) && !inFlight(x))) {
        if (slots <= 0) break;
        const id = String(s._id);
        try {
          try { await hub.selfUpdate(id, `v${target}`); }
          catch (e) {
            // Satellite Docker sans webhook : le maître remplace lui-même le conteneur via l'hôte Docker déclaré (si lié).
            if (e?.code !== 'MANUAL_REQUIRED' || !masterUpdate) throw e;
            await masterUpdate.start(id, `v${target}`);
          }
          slots--;
          started.push(id);
          bus?.emit({ type: 'core.satellite.update_requested', severity: 'info', payload: { satelliteId: id, name: s.name, from: s.version ?? null, to: target, mode: 'auto' } });
        } catch (e) {
          const code = String(e.code ?? 'UPDATE_FAILED').slice(0, 40);
          if (code !== 'SATELLITE_OFFLINE' && code !== 'SATELLITE_TIMEOUT' && code !== 'UPDATE_IN_PROGRESS') {
            refused.set(id, target); // refus durable : on ne spamme pas, l'admin voit le code dans la console
            bus?.emit({ type: 'core.satellite.update_failed', severity: 'warning', payload: { satelliteId: id, name: s.name, to: target, status: 'failed', code, mode: 'auto' } });
          }
          log.warn?.({ satelliteId: id, code }, 'Mise à jour en cascade du satellite non lancée');
        }
      }
    } finally { ticking = false; }
    return started;
  }

  function start() {
    if (!timers || timer) return;
    timer = setInterval(() => { void tick().catch(() => {}); }, TICK_MS);
    timer.unref?.();
  }
  const stop = () => { clearInterval(timer); timer = null; };
  return { tick, start, stop };
}
