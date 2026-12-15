import { randomUUID } from 'node:crypto';

// Postes de confiance (cookie `ologicos_trusted_device`) : seul le SHA-256 du jeton est stocké.
const strip = ({ _id, tokenHash, ...rest }) => rest;
const keepHash = ({ _id, ...rest }) => rest;

export function createTrustedDevicesRepo(db) {
  const col = db.collection('user_trusted_devices');
  return {
    async create({ userId, tokenHash, deviceLabel, ipAddress, expiresAt }) {
      const now = new Date();
      const doc = { id: randomUUID(), userId: String(userId), tokenHash, deviceLabel, ipAddress, createdAt: now, lastUsedAt: now, expiresAt };
      await col.insertOne(doc);
      return strip(doc);
    },
    findValid: (userId, tokenHash) => col.findOne({ userId: String(userId), tokenHash, expiresAt: { $gt: new Date() } }),
    touch: (id, ipAddress) => col.updateOne({ id }, { $set: { lastUsedAt: new Date(), ipAddress } }),
    async list(userId) { return (await col.find({ userId: String(userId), expiresAt: { $gt: new Date() } }).sort({ lastUsedAt: -1 }).toArray()).map(keepHash); },
    async delete(userId, id) { return (await col.deleteOne({ userId: String(userId), id })).deletedCount > 0; },
    deleteAllForUser: (userId) => col.deleteMany({ userId: String(userId) }),
  };
}

export function createMemoryTrustedDevicesRepo() {
  const rows = [];
  return {
    async create({ userId, tokenHash, deviceLabel, ipAddress, expiresAt }) {
      const now = new Date();
      const doc = { id: randomUUID(), userId: String(userId), tokenHash, deviceLabel, ipAddress, createdAt: now, lastUsedAt: now, expiresAt };
      rows.push(doc); return strip(doc);
    },
    findValid: async (userId, tokenHash) => rows.find((r) => r.userId === String(userId) && r.tokenHash === tokenHash && r.expiresAt > new Date()) ?? null,
    touch: async (id, ipAddress) => { const r = rows.find((x) => x.id === id); if (r) Object.assign(r, { lastUsedAt: new Date(), ipAddress }); },
    list: async (userId) => rows.filter((r) => r.userId === String(userId) && r.expiresAt > new Date()).map(keepHash),
    delete: async (userId, id) => { const i = rows.findIndex((r) => r.userId === String(userId) && r.id === id); if (i < 0) return false; rows.splice(i, 1); return true; },
    deleteAllForUser: async (userId) => { for (let i = rows.length - 1; i >= 0; i--) if (rows[i].userId === String(userId)) rows.splice(i, 1); },
  };
}

/** Défis 2FA (étape 2 du login) : compteur de tentatives par `jti`, usage unique, purge TTL. */
export function createTwoFactorChallengesRepo(db) {
  const col = db.collection('auth_2fa_challenges');
  return {
    create: ({ jti, userId, expiresAt }) => col.insertOne({ jti, userId: String(userId), attempts: 0, expiresAt }),
    /** Incrémente atomiquement et retourne le nombre de tentatives (null si défi inconnu/consommé). */
    async attempt(jti) {
      const r = await col.findOneAndUpdate({ jti, expiresAt: { $gt: new Date() } }, { $inc: { attempts: 1 } }, { returnDocument: 'after' });
      return (r?.value ?? r)?.attempts ?? null;
    },
    delete: (jti) => col.deleteOne({ jti }),
    deleteAllForUser: (userId) => col.deleteMany({ userId: String(userId) }),
  };
}

export function createMemoryTwoFactorChallengesRepo() {
  const rows = new Map();
  return {
    create: async ({ jti, userId, expiresAt }) => { rows.set(jti, { jti, userId: String(userId), attempts: 0, expiresAt }); },
    attempt: async (jti) => { const r = rows.get(jti); if (!r || r.expiresAt <= new Date()) return null; return ++r.attempts; },
    delete: async (jti) => { rows.delete(jti); },
    deleteAllForUser: async (userId) => { for (const [k, r] of rows) if (r.userId === String(userId)) rows.delete(k); },
  };
}
