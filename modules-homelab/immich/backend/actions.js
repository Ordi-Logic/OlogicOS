import * as V from './validate.js';
import * as P from './parse.js';

const id = (v) => encodeURIComponent(V.uuid(v));

export const status = async (api) => {
  const [about, storage, stats] = await Promise.all([api.json('api/server/about'), api.json('api/server/storage'), api.json('api/server/statistics').catch(() => null)]);
  return { server: P.serverOf(about), storage: P.storageOf(storage), stats: stats ? P.statisticsOf(stats) : null };
};
export const statistics = async (api) => P.statisticsOf(await api.json('api/server/statistics'));

// ── Jobs ────────────────────────────────────────────────────────────────────────────────────
export const jobs = async (api) => P.jobsOf(await api.json('api/jobs'));
export const runJob = (api, name, command, allowed) => api.act('PUT', `api/jobs/${V.jobName(name)}`, { json: { command: V.jobCommand(command, allowed), force: false } });

// ── Albums ──────────────────────────────────────────────────────────────────────────────────
export const albums = async (api) => P.albumsOf(await api.json('api/albums'));
export async function album(api, albumId) {
  const a = await api.json(`api/albums/${id(albumId)}`);
  return { ...P.albumsOf([a])[0], description: typeof a.description === 'string' ? a.description.slice(0, 500) : '', assets: P.assetsOf({ assets: { items: a.assets } }, 100) };
}
export const createAlbum = async (api, { name, description, assetIds }) => {
  const body = { albumName: V.required(name, 200), description: V.text(description, 500) };
  if (assetIds?.length) body.assetIds = V.uuids(assetIds, 500);
  return P.albumsOf([await api.send('POST', 'api/albums', { json: body })])[0];
};
export const addAssets = (api, albumId, assetIds) => api.send('PUT', `api/albums/${id(albumId)}/assets`, { json: { ids: V.uuids(assetIds, 500) } }).then(() => ({ ok: true }));
export const shareAlbum = (api, albumId, userIds, role = 'viewer') => {
  const r = V.role(role);
  return api.send('PUT', `api/albums/${id(albumId)}/users`, { json: { albumUsers: V.uuids(userIds, 50).map((userId) => ({ userId, role: r })) } }).then(() => ({ ok: true }));
};
export const deleteAlbum = (api, albumId) => api.act('DELETE', `api/albums/${id(albumId)}`);

// ── Recherche & assets ──────────────────────────────────────────────────────────────────────
export async function search(api, { fileName, type, limit }) {
  const body = { size: V.int(limit, 10, 1, 25), page: 1 };
  const f = V.text(fileName, 200);
  if (f) body.originalFileName = f;
  if (type) { if (!['IMAGE', 'VIDEO'].includes(type)) V.invalid(); body.type = type; }
  return P.assetsOf(await api.send('POST', 'api/search/metadata', { json: body }), 25);
}
/** Suppression : `force` (définitive) n'est jamais déduite, elle doit être explicitement demandée. */
export const deleteAssets = (api, assetIds, force) => api.act('DELETE', 'api/assets', { json: { ids: V.uuids(assetIds, 500), force: V.bool(force) } });

// ── Utilisateurs ────────────────────────────────────────────────────────────────────────────
export const users = async (api) => P.usersOf(await api.json('api/admin/users'));
export const createUser = async (api, { email, name, password }) =>
  P.usersOf([await api.send('POST', 'api/admin/users', { json: { email: V.email(email), name: V.required(name, 100), password: V.password(password) } })])[0];
export const updateUser = async (api, userId, { name, quotaGb }) => {
  const body = {};
  if (name !== undefined) body.name = V.required(name, 100);
  if (quotaGb !== undefined) body.quotaSizeInBytes = quotaGb === null ? null : V.int(quotaGb, 0, 0, 1_000_000) * 1024 ** 3;
  if (!Object.keys(body).length) V.invalid();
  return P.usersOf([await api.send('PUT', `api/admin/users/${id(userId)}`, { json: body })])[0];
};
export const deleteUser = (api, userId, force) => api.act('DELETE', `api/admin/users/${id(userId)}`, { json: { force: V.bool(force) } });

// ── Bibliothèques externes ──────────────────────────────────────────────────────────────────
export const libraries = async (api) => P.librariesOf(await api.json('api/libraries'));
export const scanLibrary = (api, libraryId) => api.act('POST', `api/libraries/${id(libraryId)}/scan`);
export const deleteLibrary = (api, libraryId) => api.act('DELETE', `api/libraries/${id(libraryId)}`);
