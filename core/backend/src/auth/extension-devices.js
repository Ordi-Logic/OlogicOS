// Appareils de l'extension navigateur : code d'appairage à usage unique puis jeton long, dont seule l'empreinte est gardée.
// Le jeton ne vaut que sur /api/extension/v1/* et tombe avec `tokenVersion` (mot de passe changé, déconnexion globale, suspension).
import { createHash, randomBytes, randomUUID } from 'node:crypto';

export const PAIRING_TTL_MS = 5 * 60_000;
export const DEVICE_IDLE_MS = 30 * 86_400_000;
export const UNLOCK_MS = 15 * 60_000;
export const MAX_DEVICES = 10;
const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // 32 signes, sans caractères ambigus

const digest = (s) => createHash('sha256').update(String(s)).digest('hex');
/** Saisie tolérante : casse, espaces et tirets ignorés. */
const normalizeCode = (code) => String(code).toLowerCase().replace(/[^a-z0-9]/g, '');

export async function issuePairingCode(repo, user, now = Date.now()) {
  const chars = [...randomBytes(12)].map((b) => ALPHABET[b & 31]).join('');
  const expiresAt = new Date(now + PAIRING_TTL_MS);
  await repo.putPairing({ codeHash: digest(chars), userId: String(user._id), tokenVersion: user.tokenVersion, expiresAt });
  return { code: chars.match(/.{4}/g).join('-'), expiresAt };
}

/** Consomme le code (une seule fois) ; null s'il est inconnu ou expiré. */
export async function consumePairingCode(repo, code, now = Date.now()) {
  const row = await repo.takePairing(digest(normalizeCode(code)));
  return row && new Date(row.expiresAt).getTime() > now ? row : null;
}

/** @returns {{ device, token }} — `token` n'est rendu qu'ici. */
export async function createDevice(repo, user, label, now = Date.now()) {
  const token = `olx_${randomBytes(32).toString('base64url')}`;
  const device = {
    id: randomUUID(), userId: String(user._id), tokenHash: digest(token), tokenVersion: user.tokenVersion, label,
    createdAt: new Date(now), lastUsedAt: new Date(now), expiresAt: new Date(now + DEVICE_IDLE_MS), unlockedUntil: null,
  };
  await repo.insert(device);
  return { device, token };
}

export async function findDevice(repo, token, now = Date.now()) {
  const device = await repo.findByHash(digest(token));
  return device && new Date(device.expiresAt).getTime() > now ? device : null;
}

export const publicDevice = (d) => ({ id: d.id, label: d.label, createdAt: d.createdAt, lastUsedAt: d.lastUsedAt, expiresAt: d.expiresAt });

export function createExtensionDevicesRepo(db) {
  const devices = db.collection('system_extension_devices');
  const pairings = db.collection('system_extension_pairings');
  const noId = { projection: { _id: 0 } };
  return {
    putPairing: async (row) => { await pairings.deleteMany({ userId: row.userId }); await pairings.insertOne({ ...row }); },
    takePairing: (codeHash) => pairings.findOneAndDelete({ codeHash }, noId),
    insert: async (d) => { await devices.insertOne({ ...d }); },
    findByHash: (tokenHash) => devices.findOne({ tokenHash }, noId),
    listForUser: (userId) => devices.find({ userId: String(userId) }, noId).sort({ createdAt: -1 }).toArray(),
    update: async (id, set) => { await devices.updateOne({ id }, { $set: set }); },
    delete: async (id, userId) => (await devices.deleteOne({ id: String(id), userId: String(userId) })).deletedCount > 0,
    deleteAllForUser: async (userId) => { await devices.deleteMany({ userId: String(userId) }); await pairings.deleteMany({ userId: String(userId) }); },
  };
}

export function createMemoryExtensionDevicesRepo() {
  const devices = new Map(); const pairings = new Map();
  const drop = (map, userId) => { for (const [k, v] of map) if (v.userId === String(userId)) map.delete(k); };
  return {
    putPairing: async (row) => { drop(pairings, row.userId); pairings.set(row.codeHash, { ...row }); },
    takePairing: async (codeHash) => { const row = pairings.get(codeHash) ?? null; pairings.delete(codeHash); return row; },
    insert: async (d) => { devices.set(d.id, { ...d }); },
    findByHash: async (tokenHash) => { const d = [...devices.values()].find((x) => x.tokenHash === tokenHash); return d ? { ...d } : null; },
    listForUser: async (userId) => [...devices.values()].filter((d) => d.userId === String(userId)).reverse().map((d) => ({ ...d })),
    update: async (id, set) => { const d = devices.get(id); if (d) Object.assign(d, set); },
    delete: async (id, userId) => (devices.get(String(id))?.userId === String(userId) ? devices.delete(String(id)) : false),
    deleteAllForUser: async (userId) => { drop(devices, userId); drop(pairings, userId); },
    _devices: devices,
    _pairings: pairings,
  };
}
