import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { assertSafeHost } from '../../integrations/net-guard.js';
import { normalizeFingerprint } from '../../connectors/ssh.js';
import { StorageError, toStorageError } from '../errors.js';
import { join } from '../paths.js';

const code = (e) => {
  if (e?.code === 2 || /no such file/i.test(e?.message ?? '')) return new StorageError('NOT_FOUND', { cause: e });
  if (e?.code === 3) return new StorageError('FORBIDDEN', { cause: e });
  return toStorageError(e);
};

/** SFTP : une session par handle ouvert. Écriture dans un fichier temporaire puis renommage (jamais de fichier à moitié écrit sous son nom final). */
export async function create(cfg, deps = {}) {
  await assertSafeHost(String(cfg.host ?? '')).catch((e) => { throw toStorageError(e); });
  const base = path.posix.normalize(cfg.basePath || '/');
  const remote = (p) => (p ? path.posix.join(base, p) : base);
  const pinned = cfg.hostKeySha256 ? normalizeFingerprint(cfg.hostKeySha256) : null;
  const c = deps.factories?.sftp ? await deps.factories.sftp(cfg) : new (await import('ssh2-sftp-client')).default();
  let mismatch = false;
  try {
    await c.connect({
      host: cfg.host, port: Number(cfg.port) || 22, username: cfg.username, readyTimeout: 10_000,
      ...(cfg.privateKey ? { privateKey: cfg.privateKey, ...(cfg.passphrase ? { passphrase: cfg.passphrase } : {}) } : { password: cfg.password }),
      ...(pinned ? { hostHash: 'sha256', hostVerifier: (h) => { const ok = normalizeFingerprint(h) === pinned; mismatch = !ok; return ok; } } : {}),
    });
  } catch (e) {
    await c.end().catch(() => {});
    throw mismatch ? new StorageError('INVALID_TARGET', { cause: e }) : toStorageError(e);
  }
  const wrap = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw code(e); } };
  const typeOf = (st) => (st.isSymbolicLink ? 'link' : st.isDirectory ? 'dir' : st.isFile ? 'file' : 'link');

  return {
    capabilities: { mkdir: 'native', rename: 'native', serverCopy: false, mtime: true },
    list: wrap(async (p) => ({
      cursor: null,
      entries: (await c.list(remote(p))).filter((f) => f.name !== '.' && f.name !== '..').map((f) => {
        const type = f.type === 'd' ? 'dir' : f.type === '-' ? 'file' : 'link';
        return { name: f.name, path: join(p, f.name), type, size: type === 'file' ? f.size : null, modifiedAt: f.modifyTime ? new Date(f.modifyTime) : null };
      }),
    })),
    stat: wrap(async (p) => {
      const st = await c.lstat(remote(p));
      const type = typeOf(st);
      return { name: path.posix.basename(p), path: p, type, size: type === 'file' ? st.size : null, modifiedAt: st.modifyTime ? new Date(st.modifyTime) : null };
    }),
    read: wrap(async (p) => {
      const st = await c.stat(remote(p));
      if (st.isDirectory) throw new StorageError('IS_DIR');
      return { stream: c.createReadStream(remote(p)), size: st.size };
    }),
    write: wrap(async (p, stream, { signal } = {}) => {
      const target = remote(p);
      const tmp = path.posix.join(path.posix.dirname(target), `.ologicos-tmp-${randomBytes(6).toString('hex')}`);
      try {
        await pipeline(stream, c.createWriteStream(tmp), { signal });
        try { await c.posixRename(tmp, target); } catch {
          // Serveur sans l'extension posix-rename : remplacement en deux temps.
          if (await c.exists(target)) await c.delete(target);
          await c.rename(tmp, target);
        }
      } catch (e) { await c.delete(tmp).catch(() => {}); throw e; }
    }),
    mkdir: wrap(async (p) => { await c.mkdir(remote(p)); }),
    rename: wrap(async (from, to) => { await c.rename(remote(from), remote(to)); }),
    remove: wrap(async (p) => {
      const st = await c.lstat(remote(p));
      if (typeOf(st) === 'dir') {
        if ((await c.list(remote(p))).length) throw new StorageError('NOT_EMPTY');
        await c.rmdir(remote(p));
      } else await c.delete(remote(p));
    }),
    close: async () => { await c.end().catch(() => {}); },
  };
}
