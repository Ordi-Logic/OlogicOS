// Opérations de configuration : identités S3, buckets, réplication (weed shell) ; croissance/vacuum (HTTP maître).
import { randomBytes } from 'node:crypto';
import { SwError, BUCKET_RE, IDENT_RE, REPL_RE, ACTIONS } from './config.js';
import { weedShell, assertShellOk } from './shell.js';
import { extractJson, publicIdentities } from './parse.js';

const genKey = () => ({ accessKey: randomBytes(10).toString('hex').toUpperCase(), secretKey: randomBytes(24).toString('base64url') });

export function makeOps(ctx, client) {
  const run = async (cfg, lines, opts) => assertShellOk(await weedShell(ctx, cfg, lines, opts));

  const readIdentities = async (cfg) => {
    const j = extractJson(await weedShell(ctx, cfg, ['s3.configure']));
    return j ?? { identities: [] };
  };

  return {
    async listIdentities(cfg) { return publicIdentities(await readIdentities(cfg)); },

    /** Retourne { name, accessKey, secretKey } : l'appelant décide de l'usage (jamais journalisé ici). */
    async createIdentity(cfg, { name, actions = ['Read', 'List'], bucket }) {
      if (!IDENT_RE.test(name ?? '') || !Array.isArray(actions) || !actions.length || actions.some((a) => !ACTIONS.includes(a)) || (bucket && !BUCKET_RE.test(bucket))) throw new SwError('INVALID_INPUT', 400);
      if ((await this.listIdentities(cfg)).some((i) => i.name === name)) throw new SwError('IDENTITY_EXISTS', 409);
      const k = genKey();
      const acts = [...new Set(actions)].map((a) => (bucket && a !== 'Admin' ? `${a}:${bucket}` : a)).join(',');
      await run(cfg, [`s3.configure -user=${name} -access_key=${k.accessKey} -secret_key=${k.secretKey} -actions=${acts} -apply`], { secrets: [k.secretKey] });
      return { name, ...k };
    },

    async deleteIdentity(cfg, name) {
      if (!IDENT_RE.test(name ?? '')) throw new SwError('INVALID_INPUT', 400);
      if (!(await this.listIdentities(cfg)).some((i) => i.name === name)) throw new SwError('NOT_FOUND', 404);
      await run(cfg, [`s3.configure -user=${name} -delete -apply`]);
      return { ok: true };
    },

    async createBucket(cfg, name) {
      if (!BUCKET_RE.test(name ?? '')) throw new SwError('INVALID_INPUT', 400);
      if ((await client.buckets(cfg).catch(() => [])).includes(name)) throw new SwError('BUCKET_EXISTS', 409);
      await run(cfg, [`s3.bucket.create -name=${name}`]);
      return { ok: true };
    },

    async deleteBucket(cfg, name) {
      if (!BUCKET_RE.test(name ?? '')) throw new SwError('INVALID_INPUT', 400);
      if (!(await client.buckets(cfg)).includes(name)) throw new SwError('NOT_FOUND', 404);
      await run(cfg, [`s3.bucket.delete -name=${name}`]);
      return { ok: true };
    },

    async setReplication(cfg, { volumeId, replication }) {
      if (!Number.isInteger(volumeId) || volumeId < 1 || !REPL_RE.test(replication ?? '')) throw new SwError('INVALID_INPUT', 400);
      await run(cfg, ['lock', `volume.configure.replication -volumeId=${volumeId} -replication=${replication}`, 'unlock']);
      return { ok: true };
    },

    async grow(cfg, { count = 1, collection = '', replication }) {
      if (!Number.isInteger(count) || count < 1 || count > 20 || !/^[A-Za-z0-9._-]{0,63}$/.test(collection) || (replication && !REPL_RE.test(replication))) throw new SwError('INVALID_INPUT', 400);
      await client.grow(cfg, { count, collection, replication });
      return { ok: true, count };
    },

    async vacuum(cfg, threshold = 0.3) {
      const t = Number(threshold);
      if (!(t >= 0.05 && t <= 0.9)) throw new SwError('INVALID_INPUT', 400);
      await client.vacuum(cfg, t);
      return { ok: true };
    },

    /** Source « gestionnaire de fichiers » : bucket (créé au besoin) + identité dédiée + instance file-manager. */
    async provisionFileManager(cfg, { bucket, sourceName, writable = false }, user = null) {
      if (!ctx.storageProvision) throw new SwError('UNSUPPORTED', 501);
      if (!BUCKET_RE.test(bucket ?? '') || !cfg.s3Endpoint) throw new SwError(cfg.s3Endpoint ? 'INVALID_INPUT' : 'NO_S3', 409);
      if (!(await client.buckets(cfg).catch(() => [])).includes(bucket)) await this.createBucket(cfg, bucket);
      let n = 0; let id;
      const existing = new Set((await this.listIdentities(cfg)).map((i) => i.name));
      do { id = `olo-${bucket.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 24)}${n ? `-${n}` : ''}`; n += 1; } while (existing.has(id) && n < 50);
      const k = await this.createIdentity(cfg, { name: id, actions: writable ? ['Read', 'Write', 'List'] : ['Read', 'List'], bucket });
      try {
        const inst = await ctx.storageProvision.createS3Source({ name: sourceName?.trim() || `SeaweedFS ${bucket}`, endpoint: cfg.s3Endpoint, region: cfg.s3Region, bucket, accessKeyId: k.accessKey, secretAccessKey: k.secretKey, forcePathStyle: true }, { user });
        return { instanceId: String(inst.id ?? inst._id), identity: id, bucket };
      } catch (e) {
        await this.deleteIdentity(cfg, id).catch(() => {});
        throw new SwError(e?.statusCode === 402 ? 'LICENSE_LIMIT' : 'PROVISION_FAILED', e?.statusCode === 402 ? 402 : 502);
      }
    },
  };
}
