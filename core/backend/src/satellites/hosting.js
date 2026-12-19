import { executionSatellites } from '../cluster/placement.js';

/**
 * Un satellite « héberge » un module quand il porte une de ses instances. Un module qui sert les cibles d'AUTRES modules
 * (ex. `ssh-bastion` : terminal sur une machine d'un site) déclare `satellite.followsTargets: "<clé de federation>"` : il est alors aussi
 * hébergé par tout satellite qui porte une instance d'un module exposant `federation.<clé>` (ses cibles). Les bornes restent celles des
 * ponts (fédération limitée aux instances du satellite, audit en écriture seule, utilisateurs servis).
 */
export function withFollowers(registry, moduleIds) {
  const out = new Set(moduleIds);
  for (const [id, e] of registry) {
    const key = e.manifest?.satellite?.followsTargets;
    if (key && [...moduleIds].some((m) => registry.get(m)?.manifest?.federation?.[key])) out.add(id);
  }
  return out;
}

/** Modules hébergés par `satelliteId` d'après une liste d'instances (publiques) — instances désactivées ignorées. */
export const hostedBy = (registry, instances, satelliteId) =>
  withFollowers(registry, new Set(instances.filter((i) => i.enabled !== false && executionSatellites(i).includes(String(satelliteId))).map((i) => i.moduleId)));
