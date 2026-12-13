// Détection des plugins OPNsense (os-haproxy, os-nginx, os-acme-client) et utilitaires communs.
// Un plugin absent ne doit jamais être interrogé (aucun 404 dans les journaux).
import { OpnError, UUID } from './client.js';

export const PLUGINS = { haproxy: 'os-haproxy', nginx: 'os-nginx', acme: 'os-acme-client' };
export const NO_CAPS = Object.freeze({ haproxy: false, nginx: false, acme: false });
export const CAPS_MS = 10 * 60_000; // redétection périodique
const RETRY_MS = 60_000; // nouvel essai rapide après un échec de détection

export const arr = (v) => (Array.isArray(v) ? v : []);
export const rowsOf = (r) => arr(r?.rows);
export const flag = (v) => !(v === undefined || v === null || v === false || v === '' || String(v) === '0');
export const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
export const search = { current: 1, rowCount: 1000, searchPhrase: '' };

const isInstalled = (e, inPackageList) => (e.installed === undefined ? inPackageList : flag(e.installed));

/** Pure : extrait les drapeaux depuis la réponse de `core/firmware/info` (égalité exacte sur le nom du paquet). */
export function parseCapabilities(info) {
  const caps = { ...NO_CAPS };
  const lists = [[arr(info?.package), true], [arr(info?.plugin), false]];
  for (const [list, isPkg] of lists) {
    for (const e of list) {
      if (!e || typeof e !== 'object') continue;
      for (const [key, name] of Object.entries(PLUGINS)) if (e.name === name && isInstalled(e, isPkg)) caps[key] = true;
    }
  }
  return caps;
}

/** Interroge le pare-feu ; en cas d'échec transitoire, l'appelant conserve les anciens drapeaux. */
export async function detectInstalledPlugins(api) {
  return parseCapabilities(await api.get('core/firmware/info'));
}

/**
 * Met à jour `st.caps` si nécessaire. Un échec de détection conserve les drapeaux précédents
 * (pas de clignotement des onglets) et programme un nouvel essai rapide.
 */
export async function refreshCapabilities(api, st, { now = Date.now(), force = false } = {}) {
  if (!force && st.caps && now - st.caps.at < CAPS_MS) return st.caps;
  try {
    st.caps = { ...(await detectInstalledPlugins(api)), at: now };
  } catch (e) {
    if (e.code === 'AUTH') throw e;
    st.caps = { ...(st.caps ?? NO_CAPS), at: now - CAPS_MS + RETRY_MS };
  }
  return st.caps;
}

export const capsOf = (st) => ({ haproxy: !!st.caps?.haproxy, nginx: !!st.caps?.nginx, acme: !!st.caps?.acme });

/** Refuse (code NOT_INSTALLED) une opération sur un plugin non détecté sur l'instance. */
export function requirePlugin(st, key) {
  if (!st.caps?.[key]) throw new OpnError('NOT_INSTALLED', 404);
}

export const isUuid = (v) => typeof v === 'string' && UUID.test(v);
