/**
 * Réconciliation à la reconnexion d'un satellite : un ordre de libération (déplacement, basculement, désactivation, suppression) émis
 * pendant qu'il était hors ligne est perdu. Le satellite annonce les instances qu'il tient ; celles qu'il ne doit plus exécuter lui
 * sont rendues avec la nature de la libération. Une erreur de lecture remonte : dans le doute, rien n'est libéré.
 */
import { executionSatellites } from '../cluster/placement.js';

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_HELD = 2000;

export function createStaleFilter({ instances }) {
  return async (satelliteId, held) => {
    const gone = [];
    for (const h of Array.isArray(held) ? held.slice(0, MAX_HELD) : []) {
      const { moduleId, instanceId } = h ?? {};
      if (typeof moduleId !== 'string' || typeof instanceId !== 'string' || !ID.test(moduleId) || !ID.test(instanceId)) continue;
      const inst = await instances.findById(instanceId);
      if (!inst || inst.moduleId !== moduleId || !executionSatellites(inst).includes(String(satelliteId))) gone.push({ moduleId, instanceId, kind: 'removed' });
      else if (inst.enabled === false) gone.push({ moduleId, instanceId, kind: 'disabled' });
    }
    return gone;
  };
}
