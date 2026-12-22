import { normalizeConfig, ROUTER_KEYS } from './validate.js';
import { getRouterSettings } from './store.js';

/**
 * Configuration normalisée d'une instance + réglages GLOBAUX du routeur (onglet « Routeur »). Sans réglage global enregistré,
 * les anciens champs `intent*` de l'instance restent utilisés (rétro-compatibilité). Ne lève jamais pour une lecture de réglages en échec.
 */
export async function loadConfig(ctx, instanceConfig) {
  let router = null;
  try { router = await getRouterSettings(ctx); } catch { /* réglages illisibles : repli sur l'instance */ }
  if (!router) return normalizeConfig(instanceConfig);
  const base = { ...(instanceConfig ?? {}) };
  for (const k of ROUTER_KEYS) delete base[k];
  return normalizeConfig({ ...base, ...router });
}
