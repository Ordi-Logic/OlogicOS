import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { resolveUnder, validateAbsolutePath } from '../../integrations/net-guard.js';
import { StorageError, toStorageError } from '../errors.js';
import { join } from '../paths.js';
import { keptMode } from './keep-mode.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const inside = (parent, child) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
const overlaps = (a, b) => inside(a, b) || inside(b, a);
const real = (p) => fs.realpath(p).catch(() => path.resolve(p));

/**
 * Racines interdites : clés de chiffrement et config du DATA_DIR, code de l'application (.env, exécution de code en écriture),
 * pseudo-systèmes de fichiers (/proc expose l'environnement du processus). Un sous-dossier ordinaire du DATA_DIR reste permis.
 */
export async function assertAllowedRoot(root, { dataDir, appRoot = APP_ROOT }) {
  if (validateAbsolutePath(root)) throw new StorageError('INVALID_INPUT');
  const r = await fs.realpath(root).catch(() => { throw new StorageError('NOT_CONFIGURED'); });
  const data = dataDir ? await real(dataDir) : null;
  const denied = ['/proc', '/sys', '/dev'];
  if (data) denied.push(path.join(data, 'secrets'), path.join(data, 'config'));
  if (denied.some((d) => overlaps(r, d))) throw new StorageError('FORBIDDEN');
  const app = await real(appRoot);
  if (overlaps(r, app) && !(data && inside(data, r))) throw new StorageError('FORBIDDEN');
  return r;
}

export async function create(cfg, deps = {}) {
  const root = await assertAllowedRoot(cfg.basePath, deps);
  const abs = (p, opts) => resolveUnder(root, p, opts).catch((e) => { throw toStorageError(e); });
  /** Le dernier segment n'est jamais suivi s'il s'agit d'un lien : on agit sur le lien lui-même ou on refuse. */
  const lstat = async (p) => {
    const parent = await abs(p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '', { allowMissingLeaf: false });
    const target = p ? path.join(await fs.realpath(parent), path.basename(p)) : root;
    return { target, st: await fs.lstat(target) };
  };
  const entry = (p, st) => ({
    name: path.posix.basename(p), path: p,
    type: st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'link',
    size: st.isFile() ? st.size : null, modifiedAt: st.mtime,
  });
  /** Propriétaire, groupe et droits du fichier remplacé, posés sur le descripteur (jamais par chemin : pas de lien glissé entre-temps). */
  const inherit = async (fh, prev) => {
    const cur = await fh.stat();
    let groupKept = cur.gid === prev.gid;
    if (cur.uid !== prev.uid || !groupKept) {
      // Sans privilège, changer de propriétaire est refusé ; le groupe seul peut encore passer.
      groupKept = await fh.chown(prev.uid, prev.gid).then(() => true, () => fh.chown(-1, prev.gid).then(() => true, () => groupKept));
    }
    await fh.chmod(keptMode(prev.mode, groupKept)).catch(() => {}); // FAT, certains montages : pas de droits Unix
  };
  const wrap = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw toStorageError(e); } };

  return {
    capabilities: { mkdir: 'native', rename: 'native', serverCopy: false, mtime: true, range: true },
    list: wrap(async (p) => {
      const dir = await abs(p, { allowMissingLeaf: false });
      const names = await fs.readdir(dir);
      const entries = [];
      for (const n of names) {
        const st = await fs.lstat(path.join(dir, n)).catch(() => null);
        if (st) entries.push(entry(join(p, n), st));
      }
      return { entries, cursor: null };
    }),
    stat: wrap(async (p) => entry(p, (await lstat(p)).st)),
    read: wrap(async (p, { range } = {}) => {
      const { target, st } = await lstat(p);
      if (st.isDirectory()) throw new StorageError('IS_DIR');
      if (!st.isFile()) throw new StorageError('UNSUPPORTED');
      return { stream: createReadStream(target, range ? { start: range.start, end: range.end } : undefined), size: st.size };
    }),
    write: wrap(async (p, stream, { signal } = {}) => {
      const target = await abs(p);
      const tmp = path.join(path.dirname(target), `.ologicos-tmp-${randomBytes(6).toString('hex')}`);
      let fh = null;
      try {
        const prev = await fs.lstat(target).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
        const keep = prev?.isFile() ? prev : null;
        // En remplacement, le temporaire naît privé : un fichier 0600 ne doit pas être lisible pendant sa réécriture.
        fh = await fs.open(tmp, 'wx', keep ? 0o600 : 0o640);
        if (keep) await inherit(fh, keep);
        await pipeline(stream, fh.createWriteStream(), { signal }); // le flux ferme le descripteur, succès comme échec
        fh = null;
        await fs.rename(tmp, target);
      } catch (e) {
        await fh?.close().catch(() => {});
        await fs.rm(tmp, { force: true });
        throw e;
      }
    }),
    mkdir: wrap(async (p) => { await fs.mkdir(await abs(p)); }),
    rename: wrap(async (from, to) => { const { target } = await lstat(from); await fs.rename(target, await abs(to)); }),
    remove: wrap(async (p) => {
      const { target, st } = await lstat(p);
      if (st.isDirectory()) await fs.rmdir(target); else await fs.unlink(target);
    }),
    close: async () => {},
  };
}
