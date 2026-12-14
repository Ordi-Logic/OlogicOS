import { IntegrationError } from '../errors.js';
import { logicalPath, toBody, pipeline, cleanMetadata, MAX_LIST } from './storage-common.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HEX24 = /^[0-9a-f]{24}$/i;

/**
 * GridFS : bucket distinct par instance. `mongoUri` vide = base principale d'OlogicOS ; sinon un MongoClient dédié
 * (un flux GridFS survit à l'appel, donc pas de connecteur à callback). Isolation : metadata.instanceId filtré partout.
 */
export async function create(cfg, deps) {
  const { GridFSBucket, ObjectId, MongoClient } = deps.mongodb ?? (await import('mongodb'));
  let client = null; let db;
  if (cfg.mongoUri) {
    client = deps.factories?.mongoClient ? await deps.factories.mongoClient(cfg.mongoUri) : new MongoClient(cfg.mongoUri, { maxPoolSize: 3, serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000 });
    await client.connect();
    db = client.db(cfg.dbName || undefined);
  } else {
    if (!deps.db) throw new IntegrationError('NOT_CONFIGURED');
    db = deps.db;
  }
  const bucket = new GridFSBucket(db, { bucketName: cfg.bucketName || 'fs' });
  const files = db.collection(`${cfg.bucketName || 'fs'}.files`);
  const mine = { 'metadata.instanceId': deps.instanceId };
  const toEntry = (f) => ({ id: String(f._id), path: f.filename, name: f.filename.split('/').pop(), size: f.length, modifiedAt: f.uploadDate, contentType: f.metadata?.contentType ?? null });
  const find = async (idOrPath) => {
    const q = HEX24.test(idOrPath) ? { _id: new ObjectId(idOrPath), ...mine } : { filename: String(idOrPath), ...mine };
    return files.find(q).sort({ uploadDate: -1 }).limit(1).next();
  };
  return {
    async upload({ path, filename, body, contentType, metadata }) {
      const name = logicalPath(path, filename);
      const b = toBody(body);
      const up = bucket.openUploadStream(name, { metadata: { ...cleanMetadata(metadata), instanceId: deps.instanceId, contentType: contentType ?? 'application/octet-stream', path: name, module: deps.module ?? null } });
      await pipeline(b.stream(), up);
      return { id: String(up.id), path: name, size: up.length ?? b.size };
    },
    async download(idOrPath) {
      const f = await find(idOrPath);
      if (!f) throw new IntegrationError('NOT_FOUND');
      return { stream: bucket.openDownloadStream(f._id), filename: f.filename.split('/').pop(), size: f.length, contentType: f.metadata?.contentType ?? null };
    },
    async list(prefix = '') {
      const p = String(prefix).replaceAll('\\', '/').replace(/^\/+/, '');
      if (p.split('/').includes('..')) throw new IntegrationError('INVALID_INPUT');
      return (await files.find({ ...mine, ...(p ? { filename: { $regex: `^${esc(p)}` } } : {}) }).sort({ uploadDate: -1 }).limit(MAX_LIST).toArray()).map(toEntry);
    },
    async delete(idOrPath) {
      if (HEX24.test(idOrPath)) {
        const f = await find(idOrPath);
        if (!f) throw new IntegrationError('NOT_FOUND');
        await bucket.delete(f._id);
        return { ok: true };
      }
      const all = await files.find({ filename: String(idOrPath), ...mine }).toArray();
      if (!all.length) throw new IntegrationError('NOT_FOUND');
      for (const f of all) await bucket.delete(f._id);
      return { ok: true };
    },
    close: () => client?.close(),
  };
}
