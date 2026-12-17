import { pipeline } from 'node:stream/promises';
import { StorageError, toStorageError } from '../errors.js';
import { join, basename } from '../paths.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MARKER = '.ologicos-dir';

/**
 * GridFS : les noms de fichiers portent le chemin, les dossiers sont virtuels (marqueur caché pour un dossier vide).
 * `deps.scopeInstanceId` : connecteur système, seuls ses fichiers (`metadata.instanceId`) sont visibles.
 * Sans `mongoUri`, seule une source système peut utiliser la base d'OlogicOS.
 */
export async function create(cfg, deps = {}) {
  const { GridFSBucket, MongoClient } = deps.mongodb ?? (await import('mongodb'));
  let client = null; let db;
  if (cfg.mongoUri) {
    if (!/^mongodb(\+srv)?:\/\//.test(cfg.mongoUri)) throw new StorageError('INVALID_TARGET');
    try {
      client = new MongoClient(cfg.mongoUri, { maxPoolSize: 3, serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000 });
      await client.connect();
      db = client.db(cfg.dbName || undefined);
    } catch (e) { await client?.close().catch(() => {}); throw toStorageError(e); }
  } else {
    if (!deps.db || !deps.scopeInstanceId) throw new StorageError('NOT_CONFIGURED');
    db = deps.db;
  }
  const bucketName = cfg.bucketName || 'fs';
  if (!/^[A-Za-z][A-Za-z0-9_]{0,59}$/.test(bucketName)) throw new StorageError('INVALID_INPUT');
  const bucket = new GridFSBucket(db, { bucketName });
  const files = db.collection(`${bucketName}.files`);
  const scope = deps.scopeInstanceId ? { 'metadata.instanceId': deps.scopeInstanceId } : {};
  const under = (p) => (p ? { filename: { $regex: `^${esc(p)}/` } } : {});
  const latest = (p) => files.find({ ...scope, filename: p }).sort({ uploadDate: -1 }).limit(1).next();
  const wrap = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw toStorageError(e); } };
  const deleteWhere = async (q) => { for (const f of await files.find({ ...scope, ...q }, { projection: { _id: 1 } }).toArray()) await bucket.delete(f._id); };
  const stat = async (p) => {
    if (!p) return { name: '', path: '', type: 'dir', size: null, modifiedAt: null };
    const f = await latest(p);
    if (f) return { name: basename(p), path: p, type: 'file', size: f.length, modifiedAt: f.uploadDate };
    if (await files.findOne({ ...scope, ...under(p) }, { projection: { _id: 1 } })) return { name: basename(p), path: p, type: 'dir', size: null, modifiedAt: null };
    throw new StorageError('NOT_FOUND');
  };

  return {
    capabilities: { mkdir: 'virtual', rename: 'native', serverCopy: false, mtime: true },
    list: wrap(async (p) => {
      const skip = p ? p.length + 1 : 0;
      const seen = new Map();
      const cursor = files.find({ ...scope, ...under(p) }, { projection: { filename: 1, length: 1, uploadDate: 1 } }).sort({ uploadDate: 1 });
      for await (const f of cursor) {
        const rest = String(f.filename).slice(skip);
        const i = rest.indexOf('/');
        const name = i < 0 ? rest : rest.slice(0, i);
        if (!name || name === MARKER) continue;
        seen.set(name, i < 0
          ? { name, path: join(p, name), type: 'file', size: f.length, modifiedAt: f.uploadDate }
          : { name, path: join(p, name), type: 'dir', size: null, modifiedAt: null });
      }
      if (p && !seen.size) await stat(p);
      return { entries: [...seen.values()], cursor: null };
    }),
    stat: wrap(stat),
    read: wrap(async (p) => {
      const f = await latest(p);
      if (!f) throw new StorageError('NOT_FOUND');
      return { stream: bucket.openDownloadStream(f._id), size: f.length };
    }),
    write: wrap(async (p, stream, { signal } = {}) => {
      const up = bucket.openUploadStream(p, { metadata: deps.scopeInstanceId ? { instanceId: deps.scopeInstanceId } : {} });
      try { await pipeline(stream, up, { signal }); } catch (e) { await up.abort().catch(() => {}); throw e; }
      // Les versions antérieures du même nom ne partent qu'une fois la nouvelle complète.
      await deleteWhere({ filename: p, _id: { $ne: up.id } });
    }),
    mkdir: wrap(async (p) => {
      const up = bucket.openUploadStream(join(p, MARKER), { metadata: deps.scopeInstanceId ? { instanceId: deps.scopeInstanceId } : {} });
      await new Promise((res, rej) => { up.once('finish', res); up.once('error', rej); up.end(); });
    }),
    rename: wrap(async (from, to) => {
      const st = await stat(from);
      if (st.type === 'file') return void await files.updateMany({ ...scope, filename: from }, { $set: { filename: to } });
      for (const f of await files.find({ ...scope, ...under(from) }, { projection: { filename: 1 } }).toArray()) {
        await files.updateOne({ _id: f._id }, { $set: { filename: to + f.filename.slice(from.length) } });
      }
    }),
    remove: wrap(async (p) => {
      const st = await stat(p);
      if (st.type === 'file') return deleteWhere({ filename: p });
      const marker = join(p, MARKER);
      if (await files.findOne({ ...scope, $and: [under(p), { filename: { $ne: marker } }] }, { projection: { _id: 1 } })) throw new StorageError('NOT_EMPTY');
      await deleteWhere({ filename: marker });
    }),
    close: async () => { await client?.close(); },
  };
}
