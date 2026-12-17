import { StorageError, toStorageError } from '../errors.js';
import { join, basename, dirname } from '../paths.js';

const q = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const FOLDER = 'application/vnd.google-apps.folder';

/** Google Drive (compte de service), confiné à `folderId` : tout chemin est résolu segment par segment depuis ce dossier. */
export async function create(cfg, deps = {}) {
  let key;
  try { key = JSON.parse(cfg.serviceAccountJson); } catch { throw new StorageError('NOT_CONFIGURED'); }
  const api = deps.factories?.drive ? await deps.factories.drive(key) : await (async () => {
    const { drive, auth } = await import('@googleapis/drive');
    return drive({ version: 'v3', auth: new auth.JWT({ email: key.client_email, key: key.private_key, scopes: ['https://www.googleapis.com/auth/drive'] }), timeout: 30_000 });
  })();
  const common = { supportsAllDrives: true };
  const FIELDS = 'id,name,mimeType,size,modifiedTime';
  const wrap = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw toStorageError(e); } };
  async function child(parent, name) {
    const r = await api.files.list({ ...common, includeItemsFromAllDrives: true, q: `name='${q(name)}' and '${q(parent)}' in parents and trashed=false`, fields: `files(${FIELDS})`, orderBy: 'createdTime desc', pageSize: 1 });
    return r.data.files?.[0] ?? null;
  }
  async function resolve(p) {
    let cur = { id: cfg.folderId, mimeType: FOLDER };
    for (const seg of p ? p.split('/') : []) {
      if (cur.mimeType !== FOLDER) throw new StorageError('NOT_DIR');
      cur = await child(cur.id, seg);
      if (!cur) throw new StorageError('NOT_FOUND');
    }
    return cur;
  }
  const entry = (p, f) => ({
    name: basename(p), path: p, type: f.mimeType === FOLDER ? 'dir' : 'file',
    size: f.size !== undefined && f.size !== null ? Number(f.size) : null, modifiedAt: f.modifiedTime ? new Date(f.modifiedTime) : null,
  });
  const children = async (id, pageToken, pageSize = 500) => (await api.files.list({ ...common, includeItemsFromAllDrives: true, q: `'${q(id)}' in parents and trashed=false`, fields: `nextPageToken,files(${FIELDS})`, pageSize, pageToken: pageToken || undefined })).data;

  return {
    capabilities: { mkdir: 'native', rename: 'native', serverCopy: false, mtime: true },
    list: wrap(async (p, { cursor } = {}) => {
      const dir = await resolve(p);
      if (dir.mimeType !== FOLDER) throw new StorageError('NOT_DIR');
      const d = await children(dir.id, cursor);
      // Un nom contenant `/` est légal dans Drive mais inadressable par chemin : il n'est pas listé.
      return { entries: (d.files ?? []).filter((f) => !/[/\\]/.test(f.name)).map((f) => entry(join(p, f.name), f)), cursor: d.nextPageToken ?? null };
    }),
    stat: wrap(async (p) => entry(p, await resolve(p))),
    read: wrap(async (p) => {
      const f = await resolve(p);
      if (f.mimeType === FOLDER) throw new StorageError('IS_DIR');
      if (f.mimeType?.startsWith('application/vnd.google-apps.')) throw new StorageError('UNSUPPORTED');
      const r = await api.files.get({ ...common, fileId: f.id, alt: 'media' }, { responseType: 'stream' });
      return { stream: r.data, size: f.size !== undefined ? Number(f.size) : null };
    }),
    write: wrap(async (p, stream, { signal } = {}) => {
      const parent = await resolve(dirname(p));
      const existing = await child(parent.id, basename(p));
      const media = { body: stream };
      if (existing) await api.files.update({ ...common, fileId: existing.id, media }, { signal });
      else await api.files.create({ ...common, requestBody: { name: basename(p), parents: [parent.id] }, media, fields: 'id' }, { signal });
    }),
    mkdir: wrap(async (p) => {
      const parent = await resolve(dirname(p));
      await api.files.create({ ...common, requestBody: { name: basename(p), mimeType: FOLDER, parents: [parent.id] }, fields: 'id' });
    }),
    rename: wrap(async (from, to) => {
      const f = await resolve(from);
      const [a, b] = [await resolve(dirname(from)), await resolve(dirname(to))];
      await api.files.update({ ...common, fileId: f.id, requestBody: { name: basename(to) }, ...(a.id !== b.id ? { addParents: b.id, removeParents: a.id } : {}) });
    }),
    remove: wrap(async (p) => {
      const f = await resolve(p);
      if (f.mimeType === FOLDER && (await children(f.id, null, 1)).files?.length) throw new StorageError('NOT_EMPTY');
      await api.files.update({ ...common, fileId: f.id, requestBody: { trashed: true } });
    }),
    close: async () => {},
  };
}
