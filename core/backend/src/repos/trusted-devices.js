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

const FAILURE_TTL_MS = 24 * 3600_000;
const FAILURE_PREFIX = 'failure:';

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
    /** Mémorise le `txid` du push Duo en cours (jamais renvoyé au client). */
    setTxid: (jti, txid) => col.updateOne({ jti }, { $set: { txid } }),
    async getTxid(jti) { return (await col.findOne({ jti, expiresAt: { $gt: new Date() } }))?.txid ?? null; },
    /** Consomme le défi (usage unique atomique) : true si cet appel l'a supprimé. */
    claim: async (jti) => (await col.deleteOne({ jti, expiresAt: { $gt: new Date() } })).deletedCount === 1,
    deleteAllForUser: (userId) => col.deleteMany({ userId: String(userId) }),
    /**
     * Réserve une tentative AVANT vérification du code (les essais parallèles sont donc comptés) si le compte est
     * sous chaque plafond `{ max, windowMs }`. Retourne false sans rien conserver si un plafond est atteint.
     */
    async reserveFailure(userId, limits) {
      const id = String(userId); const now = Date.now(); const jti = FAILURE_PREFIX + randomUUID();
      await col.insertOne({ jti, userId: id, at: new Date(now), expiresAt: new Date(now + FAILURE_TTL_MS) });
      for (const { max, windowMs } of limits) {
        if ((await col.countDocuments({ userId: id, at: { $gt: new Date(now - windowMs) } })) > max) {
          await col.deleteOne({ jti });
          return false;
        }
      }
      return true;
    },
    clearFailures: (userId) => col.deleteMany({ userId: String(userId), at: { $exists: true } }),
  };
}

export function createMemoryTwoFactorChallengesRepo() {
  const rows = new Map();
  const failures = new Map(); // userId → horodatages
  return {
    async reserveFailure(userId, limits) {
      const id = String(userId); const now = Date.now();
      const list = (failures.get(id) ?? []).filter((t) => t > now - FAILURE_TTL_MS);
      const ok = limits.every(({ max, windowMs }) => list.filter((t) => t > now - windowMs).length < max);
      if (ok) list.push(now);
      failures.set(id, list);
      return ok;
    },
    clearFailures: async (userId) => { failures.delete(String(userId)); },
    create: async ({ jti, userId, expiresAt }) => { rows.set(jti, { jti, userId: String(userId), attempts: 0, expiresAt }); },
    attempt: async (jti) => { const r = rows.get(jti); if (!r || r.expiresAt <= new Date()) return null; return ++r.attempts; },
    delete: async (jti) => { rows.delete(jti); },
    setTxid: async (jti, txid) => { const r = rows.get(jti); if (r) r.txid = txid; },
    getTxid: async (jti) => { const r = rows.get(jti); return r && r.expiresAt > new Date() ? (r.txid ?? null) : null; },
    claim: async (jti) => { const r = rows.get(jti); if (!r || r.expiresAt <= new Date()) return false; rows.delete(jti); return true; },
    deleteAllForUser: async (userId) => { failures.delete(String(userId)); for (const [k, r] of rows) if (r.userId === String(userId)) rows.delete(k); },
  };
}
