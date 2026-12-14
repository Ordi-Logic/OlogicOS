import { IntegrationError } from '../errors.js';
import { logicalPath, folderSegments, toBody, MAX_LIST } from './storage-common.js';

/** S3 / MinIO / R2 / B2 : `basePrefix` confine l'instance ; toute clé est reconstruite côté serveur (jamais de `..`). */
export async function create(cfg, deps) {
  const sdk = deps.s3sdk ?? (await import('@aws-sdk/client-s3'));
  const client = deps.factories?.s3 ? await deps.factories.s3(cfg) : new sdk.S3Client({
    region: cfg.region || 'us-east-1', ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}), forcePathStyle: cfg.forcePathStyle !== false,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey }, maxAttempts: 2,
    requestHandler: { requestTimeout: 30_000, connectionTimeout: 10_000 },
  });
  const base = folderSegments(cfg.basePrefix ?? '').join('/');
  const keyOf = (logical) => (base ? `${base}/${logical}` : logical);
  const logicalOf = (key) => (base && key.startsWith(`${base}/`) ? key.slice(base.length + 1) : key);
  const inScope = (logical) => { if (logical.split('/').includes('..')) throw new IntegrationError('INVALID_INPUT'); return String(logical).replace(/^\/+/, ''); };
  const bucket = cfg.bucket;
  return {
    async upload({ path, filename, body, contentType, metadata }) {
      const logical = logicalPath(path, filename);
      const b = toBody(body);
      const meta = Object.fromEntries(Object.entries(metadata ?? {}).filter(([k, v]) => /^[A-Za-z0-9-]{1,40}$/.test(k) && typeof v !== 'object').map(([k, v]) => [k, String(v).replace(/[^\x20-\x7E]/g, '?').slice(0, 200)]));
      const params = { Bucket: bucket, Key: keyOf(logical), ContentType: contentType ?? 'application/octet-stream', Metadata: meta };
      if (b.buffer) await client.send(new sdk.PutObjectCommand({ ...params, Body: b.buffer }));
      else {
        const { Upload } = deps.s3upload ?? (await import('@aws-sdk/lib-storage'));
        await new Upload({ client, params: { ...params, Body: b.stream() }, queueSize: 2, partSize: 8 * 1024 * 1024 }).done();
      }
      return { id: logical, path: logical, size: b.size };
    },
    async download(idOrPath) {
      const logical = inScope(idOrPath);
      const r = await client.send(new sdk.GetObjectCommand({ Bucket: bucket, Key: keyOf(logical) }));
      return { stream: r.Body, filename: logical.split('/').pop(), size: r.ContentLength ?? null, contentType: r.ContentType ?? null };
    },
    async list(prefix = '') {
      const p = String(prefix).replace(/^\/+/, ''); inScope(p);
      const out = []; let token;
      do {
        const r = await client.send(new sdk.ListObjectsV2Command({ Bucket: bucket, Prefix: keyOf(p), ContinuationToken: token, MaxKeys: Math.min(1000, MAX_LIST - out.length) }));
        for (const o of r.Contents ?? []) if (!o.Key.endsWith('/')) out.push({ id: logicalOf(o.Key), path: logicalOf(o.Key), name: o.Key.split('/').pop(), size: o.Size, modifiedAt: o.LastModified });
        token = r.IsTruncated ? r.NextContinuationToken : undefined;
      } while (token && out.length < MAX_LIST);
      return out;
    },
    async delete(idOrPath) {
      const key = keyOf(inScope(idOrPath));
      await client.send(new sdk.HeadObjectCommand({ Bucket: bucket, Key: key })); // 404 explicite (DeleteObject est idempotent)
      await client.send(new sdk.DeleteObjectCommand({ Bucket: bucket, Key: key }));
      return { ok: true };
    },
    close: () => client.destroy?.(),
  };
}
