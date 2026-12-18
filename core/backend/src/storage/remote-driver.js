import { StorageError } from './errors.js';

/**
 * Pilote de fichiers « distant » : même interface que les pilotes de `drivers/`, mais chaque opération s'exécute sur le satellite qui
 * porte l'instance (`satellites/storage-link.js`). Droits, chemins, récursivité et transferts restent ceux du cœur (`makeHandle`).
 * Satellite hors ligne : `CONNECT`, jamais de repli sur le maître (la cible du site n'y est pas joignable).
 */
export async function createRemoteDriver({ link, satelliteId, instanceId, type, config }) {
  if (!link) throw new StorageError('NOT_CONFIGURED');
  const capabilities = await link.open(satelliteId, { instanceId, type, config });
  const op = (name) => (...args) => link.call(satelliteId, instanceId, name, args);
  return {
    capabilities,
    list: op('list'), stat: op('stat'), mkdir: op('mkdir'), rename: op('rename'), remove: op('remove'),
    read: (path, opts = {}) => link.read(satelliteId, instanceId, path, opts),
    async write(path, stream, { size = null, signal } = {}) {
      const out = await link.write(satelliteId, instanceId, path, { size });
      const { pipeline } = await import('node:stream/promises');
      await pipeline(stream, out, { signal });
    },
    close: async () => {}, // le satellite garde sa connexion au pilote quelques secondes (réutilisée par l'opération suivante)
  };
}
