import os from 'node:os';
import { readProductVersion } from '../satellite/version.js';

/** Hôte fixe : la clé de licence n'est envoyée nulle part ailleurs (ni variable d'environnement, ni réglage). */
export const CHECKIN_URL = 'https://licensing.ordilogic.ca/api/v1/instances/checkin';
/** Identifiant stable du produit : le service de licences en sert plusieurs. */
export const PRODUCT = 'ologicos';
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000];
const EVERY_MS = 24 * 3_600_000;
const TIMEOUT_MS = 10_000;

function hardwareInfo() {
  const cpus = os.cpus();
  return { cpuModel: cpus[0]?.model?.trim() ?? null, cpuCount: cpus.length, memoryBytes: os.totalmem(), platform: os.platform(), arch: os.arch() };
}

/**
 * Annonce de l'instance au service de licences, au démarrage puis chaque jour (docs/licences.md). La réponse peut
 * porter une clé de licence, vérifiée comme une saisie manuelle : les droits ne dépendent que de la clé signée.
 * Un échec n'a aucun effet sur le serveur et rien n'est écrit dans le journal (seul le dernier résultat est
 * conservé, pour l'interface).
 *
 * @param {object} o
 * @param {{ensure:()=>Promise<object>, saveResult:(r:object)=>Promise<void>}} o.repo  identité de l'instance
 * @param {{get:()=>Promise<object|null>}} o.licenseRepo
 * @param {{getStatus:()=>object, receive:(key:string)=>Promise<object|null>}} o.license
 * @param {(req:null, action:string, extra:object)=>void} [o.audit]  journal d'audit
 * @param {{licensingEnabled:boolean, deploymentMode:string}} o.config
 * @param {string} [o.url] @param {typeof fetch} [o.fetchImpl] @param {number[]} [o.retryDelaysMs] @param {number} [o.everyMs]  injectables (tests)
 */
export function createCheckinService({ repo, licenseRepo, license, config, url = CHECKIN_URL, fetchImpl = fetch, retryDelaysMs = RETRY_DELAYS_MS, everyMs = EVERY_MS, audit, version = readProductVersion() }) {
  const enabled = config.licensingEnabled !== false;
  let timer = null;
  let daily = null;
  let stopped = false;
  const abort = new AbortController();

  async function payload() {
    const { instanceId } = await repo.ensure();
    const doc = await licenseRepo.get();
    const st = license.getStatus();
    return {
      schema: 1,
      product: PRODUCT,
      instanceId,
      version,
      installType: config.deploymentMode,
      hardware: hardwareInfo(),
      license: doc?.key ? { key: doc.key, licenseId: st.licenseId, tier: st.licensedTier, state: st.state, expiresAt: st.expiresAt } : null,
    };
  }

  /** Applique la clé éventuellement jointe à la réponse ; un refus laisse la clé en place. */
  async function receive(res) {
    const key = (await res.json().catch(() => null))?.license;
    if (typeof key !== 'string') return;
    const st = await license.receive(key).catch(() => null);
    if (st) audit?.(null, 'license.activate', { target: { type: 'license', id: st.licenseId }, meta: { tier: st.licensedTier, state: st.state } });
  }

  /** Une tentative ; retourne `OK` ou un code générique (jamais le message d'erreur, qui pourrait citer le corps). */
  async function send() {
    try {
      const body = JSON.stringify(await payload());
      const res = await fetchImpl(url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body,
        redirect: 'error', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      if (res.status === 200) await receive(res);
      else await res.body?.cancel().catch(() => {});
      return res.ok ? 'OK' : `HTTP_${res.status}`;
    } catch (e) {
      return e?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK';
    }
  }

  async function attempt(n) {
    clearTimeout(timer);
    const result = await send();
    if (stopped) return;
    await repo.saveResult({ lastCheckinAt: new Date(), lastResult: result }).catch(() => {});
    if (result === 'OK') return;
    if (n >= retryDelaysMs.length || stopped) return;
    timer = setTimeout(() => { attempt(n + 1).catch(() => {}); }, retryDelaysMs[n]);
    timer.unref?.();
  }

  return {
    /** Non bloquant pour l'appelant : la promesse (première tentative) n'a pas à être attendue. */
    async start() {
      await repo.ensure().catch(() => {});
      if (!enabled || stopped) return;
      clearInterval(daily);
      daily = setInterval(() => { attempt(0).catch(() => {}); }, everyMs);
      daily.unref?.();
      await attempt(0);
    },
    stop() { stopped = true; clearTimeout(timer); clearInterval(daily); abort.abort(); },
    /** Vue pour l'interface : identifiant et dernier envoi. */
    async info() {
      const doc = await repo.ensure();
      return { instanceId: doc.instanceId, checkin: { enabled, lastCheckinAt: doc.lastCheckinAt ?? null, lastResult: doc.lastResult ?? null } };
    },
  };
}
