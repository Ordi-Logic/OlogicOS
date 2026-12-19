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
      if (caller?.serve !== true) return [];
      try { return (await svc('storage', 'list', moduleId)).map((s) => ({ ...s, kind: 'module', access: 'read' })); } catch { return []; }
    },
    async open(caller, ref, opts = {}) {
      if (caller?.serve !== true || opts.write) throw new StorageError('NOT_FOUND');
      let r;
      try { r = await svc('storage', 'resolve', moduleId, { ref: String(ref) }); } catch (e) { throw asNotFound(e); }
      if (!LOCAL_TYPES.includes(r.type) || !Object.hasOwn(loaders, r.type)) throw new StorageError('UNSUPPORTED');
      // GridFS : le satellite n'a pas la base d'OlogicOS ; seule une MongoDB externe (mongoUri) est joignable directement.
      if (r.type === 'gridfs' && !r.config?.mongoUri) throw new StorageError('UNSUPPORTED');
      try {
        const driver = await (await loaders[r.type]()).create(r.config, { dataDir, scopeInstanceId: null });
        return makeHandle({ ref, name: r.name, kind: 'module', type: r.type, access: 'read' }, driver);
      } catch (e) { throw toStorageError(e); }
    },
  });
}
