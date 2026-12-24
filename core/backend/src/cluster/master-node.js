/**
 * Rôle d'un nœud maître (principal ou secondaire) : `active` ou `standby`, d'après le bail partagé (master-lease.js).
 *  - actif : renouvelle le bail ; s'il ne peut plus le faire pendant `fenceMs` (< durée du bail), il se retire AVANT qu'un autre puisse le prendre ;
 *  - veille : surveille le bail ; à son expiration, le premier nœud prêt (ordre de priorité) l'acquiert.
 * Sans maître secondaire désigné (`enforced` = faux), le bail est tenu à jour mais ne retire jamais le rôle : un maître seul se comporte comme avant.
 * Ce module ne démarre ni n'arrête aucun serveur : il annonce les changements (`onChange`), le lanceur (bootstrap/launcher.js) agit.
 */
import { createHmac, randomUUID } from 'node:crypto';
import semver from 'semver';
import { LEASE_TTL_MS } from './master-lease.js';

export const TIMINGS = Object.freeze({ ttlMs: LEASE_TTL_MS, renewMs: 5000, fenceMs: 25_000, pollMs: 2000, rankDelayMs: 8000, presenceMs: 10_000, nodeStaleMs: 45_000 });

/** Empreinte des secrets partagés : deux nœuds la comparent sans jamais échanger les secrets par la base. */
export const secretsCheck = ({ masterKey, jwtSecret }) => createHmac('sha256', Buffer.from(masterKey, 'hex')).update(`ologicos-node-check:${jwtSecret}`).digest('hex').slice(0, 32);

/** Une version plus ancienne ne reprend pas une base déjà utilisée par une plus récente ; l'inverse est permis (mise à jour en cours). */
const older = (mine, theirs) => (semver.valid(mine) && semver.valid(theirs) ? semver.lt(mine, theirs) : mine !== theirs);

export function createMasterNode({ store, id, kind = 'primary', name = null, version = null, check = null, describe = async () => ({}), homeTarget = null, log = console, timings = {}, mono = () => performance.now() }) {
  const T = { ...TIMINGS, ...timings };
  const bootId = randomUUID();
  let state = 'standby'; let enforced = kind === 'secondary'; let started = false; let stopped = false;
  let allowSelf = true; // seulement au premier démarrage : un nœud supplanté par un autre processus de même identité ne lui reprend pas le bail
  let lastOk = 0; let expiredSince = null; let stableSince = null; let lastPresence = -Infinity; let readiness = { ready: true, reasons: [], warnings: [] };
  let lease = null; let nodes = []; let lastChange = null; let timer = null; let ticking = null; let losing = null; let blockedLogged = false;
  let suspendedUntil = -Infinity; let boots = [];
  let onChange = () => {};
  const me = { holder: id, bootId };

  const become = (next, reason, extra = {}) => {
    if (state === next) return;
    state = next; expiredSince = null; stableSince = null; losing = null; lastPresence = -Infinity;
    log.info?.(`${next === 'active' ? 'Ce nœud devient le maître actif' : 'Ce nœud passe en veille'} (${reason}).`);
    lastChange = { reason, previous: lease?.previous ?? null, term: lease?.term ?? null };
    onChange(next, { ...lastChange, ...extra });
  };
  const refreshEnforced = async () => { const list = await store.secondaries(); enforced = kind === 'secondary' || list.length > 0; return list; };

  /** Ce nœud peut-il prendre le relais ? Bloquants : version plus ancienne ou clés différentes. Le reste (module absent…) est un avertissement : un maître réduit vaut mieux qu'aucun. */
  function evaluate(info) {
    const reasons = []; const warnings = [...(info.warnings ?? [])];
    const ref = nodes.find((n) => n.nodeId === lease?.holder && n.nodeId !== id);
    if (lease?.version && version && lease.holder !== id && older(version, lease.version)) reasons.push('VERSION_MISMATCH');
    if (ref?.check && check && ref.check !== check) reasons.push('KEY_MISMATCH');
    const missing = (ref?.modules ?? []).filter((m) => !(info.modules ?? []).includes(m));
    if (missing.length) warnings.push('MODULES_MISSING');
    return { ready: reasons.length === 0, reasons, warnings: [...new Set(warnings)], missing };
  }
  async function presence(force = false) {
    if (!force && mono() - lastPresence < T.presenceMs) return;
    nodes = await store.listNodes();
    const info = await describe();
    readiness = state === 'active' ? { ready: true, reasons: [], warnings: [] } : evaluate(info);
    await store.saveNode(id, { kind, name, version, check, state, ready: readiness.ready, reasons: readiness.reasons, warnings: readiness.warnings, missing: readiness.missing ?? [], boots, modules: info.modules ?? [], channelUrl: info.channelUrl ?? null, fingerprint: info.fingerprint ?? null });
    lastPresence = mono();
  }

  async function tickActive() {
    const at = mono(); // instant AVANT la demande : le bail court au plus tard à partir de là
    const l = await store.renew({ ...me, ttlMs: T.ttlMs });
    if (state !== 'active') return;
    if (!l) {
      await refreshEnforced();
      if (!enforced) { lastOk = mono(); if (!blockedLogged) { blockedLogged = true; log.warn?.('Un autre maître utilise cette base (aucun maître secondaire désigné : ce nœud continue)'); } return; }
      allowSelf = false; lease = await store.read(); become('standby', 'TAKEN'); return;
    }
    lease = l; lastOk = at;
    await refreshEnforced();
    if (l.requestedTo && l.requestedTo !== id) {
      // Bascule volontaire : le lanceur ferme le serveur (le bail reste tenu), puis appelle `release`.
      if (!losing) { losing = l.requestedTo; onChange('leaving', { reason: 'TRANSFER', to: losing }); }
      return;
    }
    await presence();
  }

  async function tryTake(reason, opts = {}) {
    if (mono() < suspendedUntil && !opts.force) return false;
    const l = await store.acquire({ ...me, version, ttlMs: T.ttlMs, ...opts });
    if (!l) return false;
    allowSelf = false; lastOk = mono(); lease = l; blockedLogged = false;
    become('active', reason);
    return true;
  }

  async function tickStandby() {
    lease = await store.read();
    if (!lease) await store.ensure(); // collection vidée : recréée
    const ranked = await refreshEnforced();
    await presence();
    if (state !== 'standby' || !lease) return;
    const rank = kind === 'primary' ? 0 : ranked.findIndex((s) => s.id === id);
    if (rank < 0) return; // secondaire plus désigné : ne prend jamais le relais
    const reservedForOther = lease.transferTo && lease.transferTo !== id && lease.transferMs > 0;
    if (lease.remainingMs > 0 || reservedForOther) {
      expiredSince = null; blockedLogged = false;
      // Retour automatique : le principal, stable depuis le délai choisi, redemande la main (jamais deux demandes de suite).
      if (kind === 'primary' && lease.holder !== id && readiness.ready && !lease.requestedTo) {
        stableSince ??= mono();
        const c = await store.getConfig();
        if (c.failback && mono() - stableSince >= c.failbackDelaySeconds * 1000) { stableSince = null; await store.requestTransfer(id); }
      } else stableSince = null;
      return;
    }
    if (!readiness.ready) { if (!blockedLogged) { blockedLogged = true; log.error?.({ node: id, reasons: readiness.reasons }, 'Aucun maître actif, mais ce nœud n\'est pas prêt à prendre le relais'); } return; }
    if (mono() < suspendedUntil) return;
    expiredSince ??= mono();
    const wait = lease.transferTo === id ? 0 : rank * T.rankDelayMs;
    if (mono() - expiredSince >= wait) await tryTake(lease.transferTo === id ? 'TRANSFER' : 'LEASE_EXPIRED');
  }

  function checkFence() {
    if (state === 'active' && enforced && mono() - lastOk >= T.fenceMs) { allowSelf = false; become('standby', 'FENCED'); }
  }
  const tick = () => {
    checkFence();
    ticking ??= (async () => {
      try { await (state === 'active' ? tickActive() : tickStandby()); } catch (e) { if (state === 'standby') { expiredSince = null; stableSince = null; } log.debug?.({ err: e?.message }, 'Bail du maître : base injoignable'); }
    })().finally(() => { ticking = null; checkFence(); });
    return ticking;
  };
  function loop() {
    if (stopped) return;
    // La clôture (`checkFence`) est évaluée chaque seconde, même si une requête à la base reste bloquée.
    let next = mono();
    timer = setInterval(() => { checkFence(); if (mono() >= next) { next = mono() + (state === 'active' ? T.renewMs : T.pollMs); void tick(); } }, Math.min(1000, T.renewMs, T.pollMs));
    timer.unref?.();
  }

  let activations = 0; // chaque activation d'un serveur dans ce processus reçoit son propre exemplaire des modules (module-loader/scope.js)
  return {
    get moduleScope() { return kind === 'secondary' || activations > 0 ? `master${activations}` : null; },
    serverClosed() { activations++; },
    id, kind, name, bootId, store, tick,
    get state() { return state; }, get enforced() { return enforced; }, get lease() { return lease; }, get lastChange() { return lastChange; }, get readiness() { return readiness; },
    /** Décide du rôle au démarrage, puis surveille le bail. Lève si la base est injoignable. */
    async start() {
      if (started) return state;
      await store.ensure();
      await refreshEnforced();
      lease = await store.read(); nodes = await store.listNodes();
      readiness = evaluate(await describe());
      const own = lease.holder === id;
      // Redémarrages en boucle : ce nœud reprendrait son bail à chaque fois et bloquerait tout relais. Il s'efface 2 min.
      const now = Date.now(); boots = [...(nodes.find((n) => n.nodeId === id)?.boots ?? []).filter((t) => now - t < 10 * 60_000), now].slice(-10);
      if (enforced && boots.length >= 5) { suspendedUntil = mono() + 120_000; log.error?.({ node: id, boots: boots.length }, 'Redémarrages répétés : ce nœud laisse le rôle de maître à un autre'); }
      if (kind === 'primary') await tryTake('BOOT', { allowSelf, force: !enforced });
      else if (own && readiness.ready) await tryTake('BOOT', { allowSelf });
      started = true;
      await presence(true).catch(() => {});
      loop();
      return state;
    },
    set onChange(fn) { onChange = fn; },
    /** Après l'arrêt du serveur lors d'une bascule volontaire : libère le bail au profit de `to`. */
    async release(to) {
      try { await store.release({ ...me, to }); } catch (e) { log.warn?.(`Bail non libéré, il expirera seul (${e?.message})`); }
      allowSelf = false; become('standby', 'TRANSFER', { to });
    },
    /** Ce nœud ne prend plus le rôle pendant `ms` (activation ratée) : un autre maître a sa chance. */
    suspend(ms) { suspendedUntil = mono() + ms; },
    hold: (ms = 180_000) => (enforced && state === 'active' ? store.hold({ ...me, ms }).catch(() => {}) : undefined),
    /** Adresse du canal du maître actif (relais) : `{ url, fingerprint, kind }` ou null pendant une bascule. */
    target() {
      if (state === 'active' || !lease?.holder || lease.holder === id) return null;
      const n = nodes.find((x) => x.nodeId === lease.holder);
      if (n?.channelUrl) return { url: n.channelUrl, fingerprint: n.fingerprint, kind: n.kind };
      return n?.kind === 'primary' && homeTarget ? { ...homeTarget, kind: 'primary' } : null; // principal sans adresse publique déclarée : celle de l'enrôlement
    },
    /** Maîtres joignables par les satellites, dans l'ordre de priorité. */
    async masters() {
      const [all, sec] = await Promise.all([store.listNodes(), store.secondaries()]);
      const pick = (n) => (n?.channelUrl ? [{ url: n.channelUrl, fingerprint: n.fingerprint ?? null }] : []);
      return [...all.filter((n) => n.kind === 'primary').sort((a, b) => a.ageMs - b.ageMs).slice(0, 1).flatMap(pick), ...sec.flatMap((s) => pick(all.find((n) => n.nodeId === s.id)))];
    },
    /** Nœuds autorisés à relayer des requêtes d'utilisateurs vers ce maître. */
    async mayRelay(nodeId) {
      if ((await store.secondaries()).some((s) => s.id === nodeId)) return true;
      return (await store.listNodes()).some((n) => n.nodeId === nodeId && n.kind === 'primary');
    },
    async stop() { stopped = true; clearInterval(timer); await ticking; },
  };
}
