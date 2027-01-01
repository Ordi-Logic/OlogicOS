import { definitionsOf, definitionFor, effectivePolicy, validateAll, validateOne, intervalSecOf } from './policy.js';

const httpError = (statusCode, message, details) => Object.assign(new Error(message), { statusCode, details });

/**
 * Service des politiques d'alertes par instance. Aucune donnée secrète n'est lue ni exposée.
 * `getJobIntervalMs(instanceId)` (optionnel) fournit l'intervalle du job principal pour le calcul des délais.
 */
export function createAlertPolicies({ instances, registry, getJobIntervalMs = async () => null, onChange = () => {} }) {
  const manifestOf = (moduleId) => registry.get(moduleId)?.manifest ?? null;
  const load = async (id) => {
    const inst = await instances.findById(id).catch(() => null);
    if (!inst) throw httpError(404, 'Instance introuvable');
    return inst;
  };
  const view = async (inst) => {
    const manifest = manifestOf(inst.moduleId);
    const stored = inst.alertPolicies ?? {};
    return {
      instanceId: String(inst._id), moduleId: inst.moduleId,
      intervalSec: intervalSecOf(inst, await getJobIntervalMs(String(inst._id))),
      definitions: definitionsOf(manifest),
      alertPolicies: stored,
      effective: definitionsOf(manifest).map((d) => effectivePolicy(d, stored[d.eventKey])),
    };
  };

  // Écritures d'une même instance l'une après l'autre : chacune réécrit le dictionnaire entier.
  const queues = new Map();
  function serial(id, fn) {
    const key = String(id);
    const run = (queues.get(key) ?? Promise.resolve()).then(fn);
    const tail = run.catch(() => {}).then(() => { if (queues.get(key) === tail) queues.delete(key); });
    queues.set(key, tail);
    return run;
  }

  async function save(inst, alertPolicies) {
    await instances.update(inst._id, { set: { alertPolicies, updatedAt: new Date() }, unset: {} });
    onChange(String(inst._id));
    return view({ ...inst, alertPolicies });
  }

  return {
    async get(id) { return view(await load(id)); },
    /** Remplace tout le dictionnaire (UI : enregistrer / tout activer / tout désactiver / réinitialiser). */
    async replace(id, input) {
      return serial(id, async () => {
        const inst = await load(id);
        const manifest = manifestOf(inst.moduleId);
        if (!definitionsOf(manifest).length) throw httpError(400, 'Ce module ne déclare aucune alerte');
        const { alertPolicies, errors } = validateAll(manifest, input);
        if (errors.length) throw httpError(400, 'Politique invalide', errors);
        return save(inst, alertPolicies);
      });
    },
    /** Fusionne UNE alerte (MCP) ; `moduleId` optionnel impose l'appartenance de l'instance au module. */
    async patchOne(id, eventKey, patch, { moduleId } = {}) {
      return serial(id, async () => {
        const inst = await load(id);
        if (moduleId && inst.moduleId !== moduleId) throw httpError(404, 'Instance introuvable');
        const def = definitionFor(manifestOf(inst.moduleId), eventKey);
        if (!def) throw httpError(404, 'Alerte inconnue pour ce module');
        const { policy, errors } = validateOne(def, patch);
        if (errors.length) throw httpError(400, 'Politique invalide', errors);
        const next = { ...(inst.alertPolicies ?? {}), [eventKey]: { ...(inst.alertPolicies?.[eventKey] ?? {}), ...policy } };
        return save(inst, next);
      });
    },
    /** Politique effective pour incident-center : null si l'alerte n'est pas déclarée (passage direct). */
    async resolve(moduleId, instanceId, eventType) {
      const def = definitionFor(manifestOf(moduleId), eventType);
      if (!def || !instanceId || instanceId === '-') return null;
      const inst = await instances.findById(instanceId).catch(() => null);
      if (!inst || inst.moduleId !== moduleId) return null;
      return { ...effectivePolicy(def, inst.alertPolicies?.[eventType]), intervalSec: intervalSecOf(inst, await getJobIntervalMs(String(inst._id))) };
    },
    /** `thresholdOverride ?? defaultThreshold.value ?? null` — pour les collecteurs. */
    async threshold(moduleId, instanceId, eventKey) {
      const def = definitionFor(manifestOf(moduleId), eventKey);
      if (!def?.defaultThreshold) return null;
      const inst = await instances.findById(instanceId).catch(() => null);
      if (!inst || inst.moduleId !== moduleId) return null;
      return effectivePolicy(def, inst.alertPolicies?.[eventKey]).threshold;
    },
  };
}
