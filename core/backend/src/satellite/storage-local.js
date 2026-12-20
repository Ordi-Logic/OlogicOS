import { makeHandle } from '../storage/service.js';
import { StorageError, toStorageError } from '../storage/errors.js';
import { DRIVER_LOADERS } from '../storage/drivers/index.js';

const LOCAL_TYPES = ['local', 'sftp', 'ftp', 'smb', 'nfs', 'webdav', 's3', 'gridfs']; // `google-drive` dépend du maître ; `gridfs` seulement avec un `mongoUri` externe (cf. open)

/**
 * Sources de fichiers PUBLIABLES lues localement par le satellite (module « serveur » hébergé sur le site). Règle « même nœud » :
 * seules les instances assignées à CE satellite sont visibles, résolues par le canal `svc` du maître (qui contrôle propriété,
 * permission du module et droit `serve`). Lecture seule, appelant `{ serve: true }` uniquement : tout autre appelant n'a rien.
 */
export function createLocalServeStorage({ svc, base, dataDir = null, loaders = DRIVER_LOADERS }) {
  const asNotFound = (e) => (['NOT_FOUND', 'FORBIDDEN', 'BAD_REQUEST'].includes(e?.code) ? new StorageError('NOT_FOUND') : toStorageError(e));
  return (moduleId) => ({
    ...base,
    async list(caller) {
      if (caller?.serve !== true && caller?.share !== true) return [];
      try { return (await svc('storage', caller.share === true ? 'listShare' : 'list', moduleId)).map((s) => ({ ...s, kind: 'module', access: caller.share === true ? s.access : 'read' })); } catch { return []; }
    },
    async open(caller, ref, opts = {}) {
      const share = caller?.share === true;
      if (!share && (caller?.serve !== true || opts.write)) throw new StorageError('NOT_FOUND');
      let r;
      try { r = await svc('storage', share ? 'resolveShare' : 'resolve', moduleId, { ref: String(ref) }); } catch (e) { throw asNotFound(e); }
      // Partage : le plafond vient du maître (`shareAccess`) ; l'écriture exige `write`. Publication web : toujours lecture seule.
      const access = share && r.access === 'write' ? 'write' : 'read';
      if (opts.write && access !== 'write') throw new StorageError('READ_ONLY');
      if (!LOCAL_TYPES.includes(r.type) || !Object.hasOwn(loaders, r.type)) throw new StorageError('UNSUPPORTED');
      // GridFS : le satellite n'a pas la base d'OlogicOS ; seule une MongoDB externe (mongoUri) est joignable directement.
      if (r.type === 'gridfs' && !r.config?.mongoUri) throw new StorageError('UNSUPPORTED');
      try {
        const driver = await (await loaders[r.type]()).create(r.config, { dataDir, scopeInstanceId: null });
        return makeHandle({ ref, name: r.name, kind: 'module', type: r.type, access }, driver);
      } catch (e) { throw toStorageError(e); }
    },
  });
}
