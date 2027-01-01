import { randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { assertSafeHost } from '../../integrations/net-guard.js';
import { StorageError, toStorageError } from '../errors.js';
import { replaceViaBackup } from './replace.js';
import { join, basename, dirname } from '../paths.js';

const code = (e) => {
  if (e?.code === 530) return new StorageError('AUTH', { cause: e });
  if (e?.code === 550) return new StorageError('NOT_FOUND', { cause: e });
  if (e?.code === 552 || e?.code === 452) return new StorageError('QUOTA', { cause: e });
  return toStorageError(e);
};

/**
 * FTP / FTPS (`tlsMode` : none | explicit | implicit). Une connexion de contrôle ne porte qu'une commande à la fois :
 * les opérations du handle sont sérialisées, et une lecture garde la connexion jusqu'à la fin de son flux.
 */
export async function create(cfg, deps = {}) {
  await assertSafeHost(String(cfg.host ?? '')).catch((e) => { throw toStorageError(e); });
  const { Client } = await import('basic-ftp');
  const tls = cfg.tlsMode && cfg.tlsMode !== 'none';
  const options = {
    host: cfg.host, port: Number(cfg.port) || (cfg.tlsMode === 'implicit' ? 990 : 21),
    user: cfg.username || 'anonymous', password: cfg.password || 'anonymous@',
    secure: !tls ? false : cfg.tlsMode === 'implicit' ? 'implicit' : true,
    ...(tls ? { secureOptions: { rejectUnauthorized: cfg.allowSelfSigned !== true } } : {}),
  };
  const client = new Client(deps.timeoutMs ?? 15_000);
  let base;
  const connect = async () => {
    await client.access(options);
    base ??= cfg.basePath || (await client.pwd());
  };
  try { await connect(); } catch (e) { client.close(); throw code(e); }

  const remote = (p) => (p ? `${base.replace(/\/+$/, '')}/${p}` : base);
  let tail = Promise.resolve();
  let closed = false;
  /** Exécute `fn` seul sur la connexion (rouverte si une annulation ou une coupure l'a fermée). */
  const exclusive = (fn) => {
    const run = tail.then(async () => {
      if (closed) throw new StorageError('ABORTED');
      if (client.closed) await connect();
      return fn();
    }).catch((e) => { throw code(e); });
    tail = run.catch(() => {});
    return run;
  };
  const list = async (p) => {
    const items = await client.list(remote(p));
    return items.filter((f) => f.name !== '.' && f.name !== '..').map((f) => {
      const type = f.isSymbolicLink ? 'link' : f.isDirectory ? 'dir' : 'file';
      return { name: f.name, path: join(p, f.name), type, size: type === 'file' ? f.size : null, modifiedAt: f.modifiedAt ?? null };
    });
  };
  // FTP n'a pas de stat portable : on lit l'entrée dans le listage du dossier parent.
  const stat = async (p) => {
    const e = (await list(dirname(p))).find((x) => x.name === basename(p));
    if (!e) throw new StorageError('NOT_FOUND');
    return e;
  };

  return {
    capabilities: { mkdir: 'native', rename: 'native', serverCopy: false, mtime: true },
    list: (p) => exclusive(async () => {
      // Beaucoup de serveurs répondent « liste vide » pour un dossier absent : on vérifie.
      if (p && (await stat(p)).type !== 'dir') throw new StorageError('NOT_DIR');
      return { entries: await list(p), cursor: null };
    }),
    stat: (p) => exclusive(() => stat(p)),
    read: (p, { signal } = {}) => new Promise((resolve, reject) => {
      exclusive(async () => {
        const st = await stat(p);
        if (st.type === 'dir') throw new StorageError('IS_DIR');
        const out = new PassThrough();
        let finished = false;
        const stop = () => { if (!finished) client.close(); };
        out.once('close', stop);
        signal?.addEventListener('abort', stop, { once: true });
        resolve({ stream: out, size: st.size });
        try {
          const done = client.downloadTo(out, remote(p));
          await done;
          finished = true;
        } catch (e) {
          client.close();
          out.destroy(code(e));
        } finally { signal?.removeEventListener('abort', stop); }
      }).catch(reject);
    }),
    write: (p, stream, { signal } = {}) => exclusive(async () => {
      const tmp = remote(join(dirname(p), `.ologicos-tmp-${randomBytes(6).toString('hex')}`));
      const stop = () => { client.close(); stream.destroy(); };
      if (signal?.aborted) throw new StorageError('ABORTED');
      signal?.addEventListener('abort', stop, { once: true });
      const failed = new Promise((_, rej) => { stream.once('error', (e) => { client.close(); rej(e); }); });
      try {
        await Promise.race([client.uploadFrom(stream, tmp), failed]);
        if (signal?.aborted) throw new StorageError('ABORTED');
        try { await client.rename(tmp, remote(p)); } catch {
          // Serveur qui refuse de renommer sur un fichier existant.
          const rename = async (a, b) => { if (client.closed) await connect(); await client.rename(a, b); };
          await replaceViaBackup({ rename, remove: (x) => client.remove(x) }, tmp, remote(p));
        }
      } catch (e) {
        if (client.closed) await connect().catch(() => {});
        await client.remove(tmp, true).catch(() => {});
        throw signal?.aborted ? new StorageError('ABORTED') : e;
      } finally { signal?.removeEventListener('abort', stop); }
    }),
    mkdir: (p) => exclusive(async () => { await client.send(`MKD ${remote(p)}`); }),
    rename: (from, to) => exclusive(async () => { await client.rename(remote(from), remote(to)); }),
    remove: (p) => exclusive(async () => {
      if ((await stat(p)).type !== 'dir') return void await client.remove(remote(p));
      if ((await list(p)).length) throw new StorageError('NOT_EMPTY');
      await client.removeEmptyDir(remote(p));
    }),
    close: async () => { closed = true; client.close(); },
  };
}
