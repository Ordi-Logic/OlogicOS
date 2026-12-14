import { IntegrationError } from '../errors.js';
import { logicalPath, folderSegments, toBody, MAX_LIST } from './storage-common.js';

const q = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const FOLDER = 'application/vnd.google-apps.folder';
const ID = /^[A-Za-z0-9_-]{20,100}$/;

/**
 * Google Drive via Compte de Service (aucun jeton OAuth interactif). Le dossier `folderId` doit être partagé avec
 * `client_email`. Scope `drive` (et non `drive.file`) : nécessaire pour écrire dans un dossier existant partagé.
 * Toute opération par identifiant vérifie que le fichier est bien sous `folderId`.
 */
export async function create(cfg, deps) {
  const key = JSON.parse(cfg.serviceAccountJson);
  const api = deps.factories?.drive ? await deps.factories.drive(key) : await (async () => {
    const { drive, auth } = await import('@googleapis/drive');
    const jwt = new auth.JWT({ email: key.client_email, key: key.private_key, scopes: ['https://www.googleapis.com/auth/drive'] });
    return drive({ version: 'v3', auth: jwt, timeout: 30_000 });
  })();
  const root = cfg.folderId;
  const folderIds = new Map([['', root]]);
  const common = { supportsAllDrives: true };

  async function folderFor(segments, create) {
    let parent = root; let acc = '';
    for (const seg of segments) {
      acc = acc ? `${acc}/${seg}` : seg;
      if (folderIds.has(acc)) { parent = folderIds.get(acc); continue; }
      const r = await api.files.list({ ...common, includeItemsFromAllDrives: true, q: `name='${q(seg)}' and '${parent}' in parents and mimeType='${FOLDER}' and trashed=false`, fields: 'files(id)', pageSize: 1 });
      let id = r.data.files?.[0]?.id;
      if (!id) {
        if (!create) return null;
        id = (await api.files.create({ ...common, requestBody: { name: seg, mimeType: FOLDER, parents: [parent] }, fields: 'id' })).data.id;
      }
      folderIds.set(acc, id); parent = id;
    }
    return parent;
  }
  async function assertInside(fileId) {
    let cur = fileId;
    for (let depth = 0; depth < 8; depth++) {
      const f = (await api.files.get({ ...common, fileId: cur, fields: 'id,parents' })).data;
      const p = f.parents?.[0];
      if (!p) break;
      if (p === root) return;
      cur = p;
    }
    throw new IntegrationError('NOT_FOUND');
  }
  async function resolveFile(idOrPath) {
    if (ID.test(idOrPath) && !idOrPath.includes('/')) { await assertInside(idOrPath); return idOrPath; }
    const segs = folderSegments(idOrPath); const name = segs.pop();
    const parent = name && await folderFor(segs, false);
    if (!parent) throw new IntegrationError('NOT_FOUND');
    const r = await api.files.list({ ...common, includeItemsFromAllDrives: true, q: `name='${q(name)}' and '${parent}' in parents and mimeType!='${FOLDER}' and trashed=false`, fields: 'files(id)', orderBy: 'createdTime desc', pageSize: 1 });
    if (!r.data.files?.[0]) throw new IntegrationError('NOT_FOUND');
    return r.data.files[0].id;
  }
  return {
    async upload({ path, filename, body, contentType }) {
      const logical = logicalPath(path, filename);
      const parent = await folderFor(folderSegments(path), true);
      const b = toBody(body);
      const r = await api.files.create({ ...common, requestBody: { name: logical.split('/').pop(), parents: [parent] }, media: { mimeType: contentType ?? 'application/octet-stream', body: b.stream() }, fields: 'id,size' });
      return { id: r.data.id, path: logical, size: r.data.size ? Number(r.data.size) : b.size };
    },
    async download(idOrPath) {
      const id = await resolveFile(idOrPath);
      const meta = (await api.files.get({ ...common, fileId: id, fields: 'name,size,mimeType' })).data;
      const r = await api.files.get({ ...common, fileId: id, alt: 'media' }, { responseType: 'stream' });
      return { stream: r.data, filename: meta.name, size: meta.size ? Number(meta.size) : null, contentType: meta.mimeType ?? null };
    },
    /** `prefix` = dossier (chemin relatif à `folderId`) ; liste non récursive (fichiers uniquement). */
    async list(prefix = '') {
      const parent = await folderFor(folderSegments(prefix), false);
      if (!parent) return [];
      const out = []; let pageToken;
      do {
        const r = await api.files.list({ ...common, includeItemsFromAllDrives: true, q: `'${parent}' in parents and mimeType!='${FOLDER}' and trashed=false`, fields: 'nextPageToken,files(id,name,size,modifiedTime)', pageSize: 200, pageToken, orderBy: 'modifiedTime desc' });
        for (const f of r.data.files ?? []) out.push({ id: f.id, path: [...folderSegments(prefix), f.name].join('/'), name: f.name, size: f.size ? Number(f.size) : null, modifiedAt: f.modifiedTime });
        pageToken = r.data.nextPageToken;
      } while (pageToken && out.length < MAX_LIST);
      return out;
    },
    async delete(idOrPath) { await api.files.delete({ ...common, fileId: await resolveFile(idOrPath) }); return { ok: true }; },
  };
}
