import { validateHttpUrl } from '../../integrations/net-guard.js';
import { StorageError, toStorageError } from '../errors.js';
import { join, basename } from '../paths.js';

/** S3 / MinIO / R2 / B2. Les dossiers sont virtuels : préfixes de clés, matérialisés par un objet vide `dossier/` quand on les crée. */
export async function create(cfg, deps = {}) {
  if (cfg.endpoint && validateHttpUrl(cfg.endpoint)) throw new StorageError('INVALID_TARGET');
  if (!cfg.bucket) throw new StorageError('NOT_CONFIGURED');
  const sdk = deps.s3sdk ?? (await import('@aws-sdk/client-s3'));
  const client = deps.factories?.s3 ? await deps.factories.s3(cfg) : new sdk.S3Client({
    region: cfg.region || 'us-east-1', ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}), forcePathStyle: cfg.forcePathStyle !== false,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey }, maxAttempts: 2,
    requestHandler: { connectionTimeout: 10_000 },
  });
  const Bucket = cfg.bucket;
  const base = String(cfg.basePrefix ?? '').replaceAll('\\', '/').split('/').filter((s) => s && s !== '.');
  if (base.includes('..')) throw new StorageError('INVALID_INPUT');
  const root = base.length ? `${base.join('/')}/` : '';
  const key = (p) => root + p;
  const send = (Cmd, params, opts) => client.send(new sdk[Cmd]({ Bucket, ...params }), opts);
  const wrap = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw toStorageError(e); } };
  const head = async (k) => send('HeadObjectCommand', { Key: k }).catch((e) => { if (toStorageError(e).code === 'NOT_FOUND') return null; throw e; });
  async function keysUnder(prefix) {
    const out = []; let token;
    do {
      const r = await send('ListObjectsV2Command', { Prefix: prefix, ContinuationToken: token });
      out.push(...(r.Contents ?? []).map((o) => o.Key));
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
    return out;
  }
  const copyKey = (from, to) => send('CopyObjectCommand', { Key: to, CopySource: `${Bucket}/${from.split('/').map(encodeURIComponent).join('/')}` });
  const stat = async (p) => {
    if (!p) return { name: '', path: '', type: 'dir', size: null, modifiedAt: null };
    const h = await head(key(p));
    if (h) return { name: basename(p), path: p, type: 'file', size: h.ContentLength ?? null, modifiedAt: h.LastModified ?? null };
    const r = await send('ListObjectsV2Command', { Prefix: `${key(p)}/`, MaxKeys: 1 });
    if (r.Contents?.length) return { name: basename(p), path: p, type: 'dir', size: null, modifiedAt: null };
    throw new StorageError('NOT_FOUND');
  };

  return {
    capabilities: { mkdir: 'virtual', rename: 'copy', serverCopy: true, mtime: true },
    list: wrap(async (p, { cursor } = {}) => {
      const Prefix = p ? `${key(p)}/` : root;
      const r = await send('ListObjectsV2Command', { Prefix, Delimiter: '/', MaxKeys: 1000, ContinuationToken: cursor || undefined });
      const entries = [];
      for (const d of r.CommonPrefixes ?? []) { const name = d.Prefix.slice(Prefix.length, -1); if (name) entries.push({ name, path: join(p, name), type: 'dir', size: null, modifiedAt: null }); }
      for (const o of r.Contents ?? []) { const name = o.Key.slice(Prefix.length); if (name && !name.endsWith('/')) entries.push({ name, path: join(p, name), type: 'file', size: o.Size ?? null, modifiedAt: o.LastModified ?? null }); }
      return { entries, cursor: r.IsTruncated ? r.NextContinuationToken : null };
    }),
    stat: wrap(stat),
    read: wrap(async (p, { signal } = {}) => {
      const r = await send('GetObjectCommand', { Key: key(p) }, { abortSignal: signal });
      return { stream: r.Body, size: r.ContentLength ?? null };
    }),
    write: wrap(async (p, stream, { signal } = {}) => {
      const { Upload } = deps.s3upload ?? (await import('@aws-sdk/lib-storage'));
      const up = new Upload({ client, params: { Bucket, Key: key(p), Body: stream }, queueSize: 2, partSize: 8 * 1024 * 1024 });
      const abort = () => { up.abort(); stream.destroy?.(); };
      signal?.addEventListener('abort', abort, { once: true });
      const failed = new Promise((_, rej) => { stream.once?.('error', (e) => { up.abort(); rej(e); }); });
      try { if (signal?.aborted) throw new StorageError('ABORTED'); await Promise.race([up.done(), failed]); }
      catch (e) { throw signal?.aborted ? new StorageError('ABORTED') : e; }
      finally { signal?.removeEventListener('abort', abort); }
    }),
    mkdir: wrap(async (p) => { await send('PutObjectCommand', { Key: `${key(p)}/`, Body: '' }); }),
    copy: wrap(async (from, to) => { await copyKey(key(from), key(to)); }),
    rename: wrap(async (from, to) => {
      const st = await stat(from);
      const keys = st.type === 'file' ? [key(from)] : await keysUnder(`${key(from)}/`);
      // Tout est copié avant la première suppression : un échec en cours de route laisse la source intacte.
      for (const k of keys) await copyKey(k, key(to) + k.slice(key(from).length));
      for (const k of keys) await send('DeleteObjectCommand', { Key: k });
    }),
    remove: wrap(async (p) => {
      const st = await stat(p);
      if (st.type === 'file') return void await send('DeleteObjectCommand', { Key: key(p) });
      const marker = `${key(p)}/`;
      if ((await keysUnder(marker)).some((k) => k !== marker)) throw new StorageError('NOT_EMPTY');
      await send('DeleteObjectCommand', { Key: marker });
    }),
    close: async () => { client.destroy?.(); },
  };
}
