import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { PassThrough, pipeline as pipe } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assertSafeHost } from '../../integrations/net-guard.js';
import { normalizeFingerprint } from '../../connectors/ssh.js';
import { StorageError, toStorageError } from '../errors.js';
import { join } from '../paths.js';
import { keptMode } from './keep-mode.js';
import { replaceViaBackup } from './replace.js';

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
  // Un serveur qui se tait après la poignée de main ne doit pas bloquer une opération indéfiniment. Les transferts de contenu
  // (flux de lecture et d'écriture) ne sont pas bornés : leur durée dépend de la taille du fichier.
  const opTimeoutMs = deps.sftpTimeoutMs ?? 60_000;
  const timed = (promise) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new StorageError('TIMEOUT'));
      Promise.resolve(c.end()).catch(() => {});
      c.client?.destroy?.(); // la session est inutilisable : `end` seul attendrait le serveur muet
    }, opTimeoutMs);
    Promise.resolve(promise).then(resolve, reject).finally(() => clearTimeout(timer));
  });
  const wrap = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw code(e); } };
  // API bas niveau de ssh2 : droits et propriétaire se posent sur le handle ouvert, jamais par chemin.
  const call = (method, ...args) => timed(new Promise((resolve, reject) => c.sftp[method](...args, (err, v) => (err ? reject(err) : resolve(v)))));
  const ok = (p) => p.then(() => true, () => false);
  const inherit = async (handle, prev) => {
    const cur = await call('fstat', handle);
    let groupKept = cur.gid === prev.gid;
    if (cur.uid !== prev.uid || !groupKept) {
      groupKept = (await ok(call('fchown', handle, prev.uid, prev.gid))) || (!groupKept && (await ok(call('fchown', handle, cur.uid, prev.gid)))) || groupKept;
    }
    await ok(call('fchmod', handle, keptMode(prev.mode, groupKept))); // serveur sans droits Unix : on garde ceux du temporaire
  };
  /**
   * Un flux ssh2 peut émettre une erreur après la fin de la lecture (fermeture du fichier distant encore en vol quand la session
   * se ferme), à un moment où l'appelant n'écoute plus : sans auditeur, Node arrête le serveur. L'appelant reçoit donc un flux à nous,
   * qui relaie les erreurs de lecture, et les deux flux gardent un auditeur permanent.
   */
  const guarded = (raw) => {
    const out = new PassThrough();
    raw.on('error', () => {});
    out.on('error', () => {});
    pipe(raw, out, () => {});
    return out;
  };
  const typeOf = (st) => (st.isSymbolicLink ? 'link' : st.isDirectory ? 'dir' : st.isFile ? 'file' : 'link');

  return {
    capabilities: { mkdir: 'native', rename: 'native', serverCopy: false, mtime: true },
    list: wrap(async (p) => ({
      cursor: null,
      entries: (await timed(c.list(remote(p)))).filter((f) => f.name !== '.' && f.name !== '..').map((f) => {
        const type = f.type === 'd' ? 'dir' : f.type === '-' ? 'file' : 'link';
        return { name: f.name, path: join(p, f.name), type, size: type === 'file' ? f.size : null, modifiedAt: f.modifyTime ? new Date(f.modifyTime) : null };
      }),
    })),
    stat: wrap(async (p) => {
      const st = await timed(c.lstat(remote(p)));
      const type = typeOf(st);
      return { name: path.posix.basename(p), path: p, type, size: type === 'file' ? st.size : null, modifiedAt: st.modifyTime ? new Date(st.modifyTime) : null };
    }),
    read: wrap(async (p) => {
      const st = await timed(c.stat(remote(p)));
      if (st.isDirectory) throw new StorageError('IS_DIR');
      return { stream: guarded(c.createReadStream(remote(p))), size: st.size };
    }),
    write: wrap(async (p, stream, { signal } = {}) => {
      const target = remote(p);
      const tmp = path.posix.join(path.posix.dirname(target), `.ologicos-tmp-${randomBytes(6).toString('hex')}`);
      let handle = null;
      try {
        const prev = await call('lstat', target).catch((e) => { if (e?.code === 2) return null; throw e; });
        const keep = prev?.isFile() ? prev : null;
        // En remplacement, le temporaire naît privé : un fichier 0600 ne doit pas être lisible pendant sa réécriture.
        handle = await call('open', tmp, 'wx', { mode: keep ? 0o600 : 0o666 });
        if (keep) await inherit(handle, keep);
        await pipeline(stream, c.sftp.createWriteStream(tmp, { handle, autoClose: false }), { signal });
        const written = handle;
        handle = null;
        await call('close', written);
        try { await timed(c.posixRename(tmp, target)); } catch {
          // Serveur sans l'extension posix-rename : remplacement en deux temps.
          if (await timed(c.exists(target))) await replaceViaBackup({ rename: (a, b) => timed(c.rename(a, b)), remove: (x) => timed(c.delete(x)) }, tmp, target);
          else await timed(c.rename(tmp, target));
        }
      } catch (e) {
        if (handle) await ok(call('close', handle));
        await timed(c.delete(tmp)).catch(() => {});
        throw e;
      }
    }),
    mkdir: wrap(async (p) => { await timed(c.mkdir(remote(p))); }),
    rename: wrap(async (from, to) => { await timed(c.rename(remote(from), remote(to))); }),
    remove: wrap(async (p) => {
      const st = await timed(c.lstat(remote(p)));
      if (typeOf(st) === 'dir') {
        if ((await timed(c.list(remote(p)))).length) throw new StorageError('NOT_EMPTY');
        await timed(c.rmdir(remote(p)));
      } else await timed(c.delete(remote(p)));
    }),
    close: async () => { await c.end().catch(() => {}); },
  };
}
