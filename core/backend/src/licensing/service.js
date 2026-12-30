import { LicenseError } from './errors.js';
import { verifyLicenseKey } from './format.js';
import { COMMUNITY_MAX_INSTANCES, ENTERPRISE_ONLY, FEATURES, GRACE_DAYS } from './editions.js';

const DAY = 86_400_000;

/**
 * Service de licence (singleton) : vérification Ed25519 hors ligne, cache mémoire synchrone, application à chaud.
 *
 * États : `community` (aucune clé) · `active` · `grace_period` (14 j après `expiresAt`, droits inchangés) · `expired`
 * (limites Community pour les NOUVEAUX ajouts ; les instances existantes ne sont jamais désactivées ni supprimées).
 *
 * @param {object} o
 * @param {{get:()=>Promise<object|null>, save:(doc:object)=>Promise<void>, clear:()=>Promise<void>}} o.repo
 * @param {() => Promise<number>} o.countActiveInstances  instances actives comptées dans le quota
 * @param {import('node:crypto').KeyObject|null} o.publicKey
 * @param {() => number} [o.now]  horloge injectable (tests)
 */
export function createLicenseService({ repo, countActiveInstances, publicKey, now = Date.now, log = console }) {
  let payload = null; // payload vérifié de la clé active
  let lastSeenAt = 0; // plus grande date observée (une horloge qui recule ne « ressuscite » pas une licence)
  let count = 0;
  let lastState = 'community';
  const listeners = new Set();

  const clock = () => Math.max(now(), lastSeenAt);

  function stateOf(p, t) {
    if (!p) return { state: 'community', daysRemaining: null, graceDaysRemaining: null, graceEndsAt: null };
    if (!p.expiresAt) return { state: 'active', daysRemaining: null, graceDaysRemaining: null, graceEndsAt: null };
    const exp = Date.parse(p.expiresAt);
    const graceEnd = exp + GRACE_DAYS * DAY;
    if (t < exp) return { state: 'active', daysRemaining: Math.ceil((exp - t) / DAY), graceDaysRemaining: null, graceEndsAt: null };
    if (t < graceEnd) return { state: 'grace_period', daysRemaining: 0, graceDaysRemaining: Math.ceil((graceEnd - t) / DAY), graceEndsAt: new Date(graceEnd).toISOString() };
    return { state: 'expired', daysRemaining: 0, graceDaysRemaining: 0, graceEndsAt: new Date(graceEnd).toISOString() };
  }

  /** Droits effectifs : ceux de la clé tant qu'elle est active ou en grâce, sinon Community. */
  function getStatus() {
    const s = stateOf(payload, clock());
    const entitled = payload && (s.state === 'active' || s.state === 'grace_period');
    const maxInstances = entitled ? payload.maxInstances : COMMUNITY_MAX_INSTANCES;
    return {
      edition: entitled ? payload.tier : 'community',
      licensedTier: payload?.tier ?? null,
      state: s.state,
      licensedTo: payload?.licensedTo ?? null,
      licenseId: payload?.licenseId ?? null,
      issuedAt: payload?.issuedAt ?? null,
      expiresAt: payload?.expiresAt ?? null,
      supportUntil: payload?.supportUntil ?? null,
      daysRemaining: s.daysRemaining,
      graceDaysRemaining: s.graceDaysRemaining,
      graceEndsAt: s.graceEndsAt,
      maxInstances,
      currentInstances: count,
      // Enterprise : les fonctionnalités réservées à cette édition sont incluses d'office (les clés émises avant leur création restent valables) ;
      // dans toute autre édition elles sont ignorées, même si la clé les liste.
      features: entitled
        ? [...new Set([...payload.features.filter((f) => payload.tier === 'enterprise' || !ENTERPRISE_ONLY.includes(f)), ...(payload.tier === 'enterprise' ? ENTERPRISE_ONLY : [])])]
        : [],
      availableFeatures: [...FEATURES],
    };
  }

  const hasFeature = (key) => getStatus().features.includes(key);

  async function refreshCount() { count = await countActiveInstances(); return count; }

  /** Quota d'instances : recompte frais (évite un cache périmé). Ne bloque jamais l'existant. */
  async function canAddInstance() {
    await refreshCount();
    const st = getStatus();
    const ok = st.maxInstances === -1 || count < st.maxInstances;
    return { ok, limit: st.maxInstances, current: count, edition: st.edition, state: st.state };
  }

  function notify() {
    const st = getStatus();
    const prev = lastState;
    lastState = st.state;
    for (const fn of listeners) { try { fn(st, prev); } catch (e) { log.error?.({ err: e.message }, 'Écouteur de licence en erreur'); } }
  }

  function apply(p) { payload = p; notify(); }

  async function load() {
    const doc = await repo.get().catch(() => null);
    lastSeenAt = Number(doc?.lastSeenAt) || 0;
    payload = null;
    if (doc?.key) {
      try { payload = verifyLicenseKey(doc.key, publicKey); } catch { log.warn?.('Licence enregistrée invalide : retour en édition Community'); }
    }
    await refreshCount().catch(() => {});
    lastState = getStatus().state;
    await touch();
    return getStatus();
  }

  /** Mémorise la plus grande date observée (anti-recul d'horloge) ; émet une transition si l'état a changé. */
  async function touch() {
    const t = now();
    if (t > lastSeenAt) {
      lastSeenAt = t;
      const doc = await repo.get().catch(() => null);
      if (doc?.key) await repo.save({ ...doc, lastSeenAt }).catch(() => {});
    }
    if (getStatus().state !== lastState) notify();
  }

  /** Vérifie signature et validité d'une clé ; lève LicenseError. */
  function check(key) {
    const p = verifyLicenseKey(key, publicKey);
    // Une clé déjà expirée au-delà de la grâce n'apporte aucun droit : refusée explicitement.
    if (stateOf(p, clock()).state === 'expired') throw new LicenseError('LICENSE_EXPIRED', 400);
    return p;
  }

  /** Aperçu des droits d'une clé, sans rien enregistrer (assistant de premier démarrage). */
  function inspect(key) {
    const p = check(key);
    return { edition: p.tier, licensedTo: p.licensedTo, expiresAt: p.expiresAt ?? null, maxInstances: p.maxInstances, state: stateOf(p, clock()).state };
  }

  async function activate(key, user) {
    const p = check(key);
    await repo.save({ key: String(key).trim(), activatedAt: new Date(), activatedBy: user ? String(user._id ?? user.id ?? '') : null, lastSeenAt });
    apply(p);
    await refreshCount().catch(() => {});
    return getStatus();
  }

  /**
   * Clé reçue du service de licences : mêmes contrôles qu'une saisie manuelle, et seulement si elle est plus récente
   * que la clé en place. Retourne l'état obtenu, ou `null` si la clé est écartée.
   */
  async function receive(key) {
    let p;
    try { p = check(key); } catch { return null; }
    if (payload && Date.parse(p.issuedAt) <= Date.parse(payload.issuedAt)) return null;
    return activate(key, null);
  }

  async function deactivate() {
    await repo.clear();
    apply(null);
    return getStatus();
  }

  return {
    load, getStatus, hasFeature, canAddInstance, refreshCount, inspect, activate, receive, deactivate, touch,
    /** Abonnement aux transitions d'état : fn(status, previousState). */
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** Façade lecture seule exposée aux modules (permission `license:read`). */
    forModule: () => Object.freeze({ getStatus, hasFeature, canAddInstance: async () => canAddInstance() }),
  };
}
