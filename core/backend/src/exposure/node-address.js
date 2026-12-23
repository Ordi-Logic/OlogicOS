// Adresse à laquelle un AUTRE équipement (reverse proxy) joint ce nœud OlogicOS (maître ou satellite).
import { existsSync } from 'node:fs';
import { listInterfaces } from '../setup/discovery.js';

/**
 * `advertise` (`OLOGICOS_ADVERTISE_HOST`) prime ; sinon première IPv4 privée de la machine.
 * En conteneur, l'IP visible est interne au conteneur : on ne devine rien (`null`).
 */
export function detectNodeAddress({ advertise = '', interfaces, inContainer = existsSync('/.dockerenv') || existsSync('/run/.containerenv') } = {}) {
  const manual = String(advertise ?? '').trim().toLowerCase();
  if (manual) return manual;
  return inContainer ? null : listInterfaces(interfaces)[0]?.address ?? null;
}
