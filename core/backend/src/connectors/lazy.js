import { createRequire } from 'node:module';
import { ConnectorError } from './errors.js';

/**
 * Chargeur paresseux et mémoïsé d'un driver npm lourd (ssh2, net-snmp, mssql, pg…).
 * Le paquet n'est évalué qu'au premier appel (donc seulement si une instance active l'utilise) ;
 * un échec d'import est mémorisé en erreur générique (aucun chemin ni détail : zéro fuite).
 * Usage : `const ssh2 = lazyDriver('ssh2', () => import('ssh2'));` puis `const { Client } = await ssh2();`.
 */
export function lazyDriver(name, loader) {
  let promise = null;
  const load = () => {
    promise ??= Promise.resolve()
      .then(loader)
      .then((m) => m?.default ?? m)
      .catch((cause) => { throw new ConnectorError('DRIVER', `pilote « ${name} » indisponible`, { cause }); });
    return promise;
  };
  return load;
}

/**
 * Variante SYNCHRONE pour les paquets CommonJS dont l'API publique est appelée en synchrone (ex. `client()` du connecteur Docker).
 * Le paquet est chargé au premier appel ; même erreur générique que `lazyDriver`.
 */
export function lazyRequire(name) {
  const req = createRequire(import.meta.url);
  let mod;
  return () => {
    if (mod === undefined) {
      try { mod = req(name); } catch (cause) { throw new ConnectorError('DRIVER', `pilote « ${name} » indisponible`, { cause }); }
    }
    return mod;
  };
}
