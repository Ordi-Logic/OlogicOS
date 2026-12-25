import { ObjectId } from 'mongodb';

const toId = (id) => (id instanceof ObjectId ? id : ObjectId.createFromHexString(String(id)));

export function createUsersRepo(db) {
  const col = db.collection('users');
  return {
    count: () => col.countDocuments(),
    findByEmail: (email) => col.findOne({ email: String(email).trim().toLowerCase() }),
    findById: async (id) => {
      try {
        return await col.findOne({ _id: toId(id) });
      } catch {
        return null;
      }
    },
    async create({ email, passwordHash, role = 'viewer', locale = 'fr', theme = 'ologicos-dark', displayName, username, allowedModules = '*', isActive = true, groupIds = [], serviceOnly = false, authSource = 'local', externalId }) {
      const doc = {
        email: String(email).trim().toLowerCase(),
        passwordHash,
        role,
        locale,
        theme,
        displayName: displayName ?? String(email).split('@')[0],
        allowedModules,
        isActive,
        groupIds,
        serviceOnly,
        authSource,
        desktopLayout: [],
        twoFactor: { enabled: false, secretEncrypted: null, enabledAt: null, backupCodes: [], lastStep: -1 },
        tokenVersion: 0,
        createdAt: new Date(),
        lastLoginAt: null,
      };
      if (externalId) doc.externalId = String(externalId);
      if (username) doc.username = String(username).trim().toLowerCase();
      const { insertedId } = await col.insertOne(doc);
      return { ...doc, _id: insertedId };
    },
    list: () => col.find({}).sort({ createdAt: 1 }).toArray(),
    /** Compte issu d'un fournisseur d'identité externe (identité = `authSource` + `externalId`). */
    findByExternal: (authSource, externalId) => col.findOne({ authSource: String(authSource), externalId: String(externalId) }),
    listBySource: (authSource) => col.find({ authSource: String(authSource) }).toArray(),
    async countActiveAdmins() {
      return col.countDocuments({ role: 'admin', isActive: { $ne: false } });
    },
    async update(id, set) {
      return col.findOneAndUpdate({ _id: toId(id) }, { $set: set }, { returnDocument: 'after' });
    },
    /** Retire des champs de la fiche. */
    async unset(id, fields) {
      return col.updateOne({ _id: toId(id) }, { $unset: Object.fromEntries(fields.map((f) => [f, ''])) });
    },
    /** Ajout atomique, refusé (false) au-delà de `max` entrées. */
    async addAppPassword(id, entry, max) {
      const r = await col.updateOne({ _id: toId(id), [`appPasswords.${max - 1}`]: { $exists: false } }, { $push: { appPasswords: entry } });
      return r.modifiedCount === 1;
    },
    async removeAppPassword(id, pwId) {
      const r = await col.updateOne({ _id: toId(id) }, { $pull: { appPasswords: { id: String(pwId) } } });
      return r.modifiedCount === 1;
    },
    /** Date de dernière utilisation : mise à jour ciblée, ne peut pas rétablir une entrée révoquée entre-temps. */
    touchAppPassword: (id, pwId) => col.updateOne({ _id: toId(id), 'appPasswords.id': String(pwId) }, { $set: { 'appPasswords.$.lastUsedAt': new Date() } }),
    async remove(id) {
      const r = await col.deleteOne({ _id: toId(id) });
      return r.deletedCount > 0;
    },
    async updatePreferences(id, set) {
      return col.findOneAndUpdate({ _id: toId(id) }, { $set: set }, { returnDocument: 'after' });
    },
    /** Consomme atomiquement un code de secours non utilisé (true si consommé). */
    async consumeBackupCode(id, codeHash) {
      const r = await col.updateOne(
        { _id: toId(id), 'twoFactor.backupCodes': { $elemMatch: { codeHash, used: false } } },
        { $set: { 'twoFactor.backupCodes.$.used': true, 'twoFactor.backupCodes.$.usedAt': new Date() } },
      );
      return r.modifiedCount === 1;
    },
    /** Avance le dernier pas TOTP accepté seulement s'il est strictement supérieur (anti-rejeu atomique). */
    async advanceTotpStep(id, step) {
      const r = await col.updateOne({ _id: toId(id), 'twoFactor.enabled': true, 'twoFactor.lastStep': { $lt: step } }, { $set: { 'twoFactor.lastStep': step } });
      return r.modifiedCount === 1;
    },
    /** Retire un groupe de toutes les fiches. */
    removeGroup: (groupId) => col.updateMany({ groupIds: String(groupId) }, { $pull: { groupIds: String(groupId) } }),
    touchLogin: (id) => col.updateOne({ _id: toId(id) }, { $set: { lastLoginAt: new Date() } }),
    bumpTokenVersion: (id) => col.updateOne({ _id: toId(id) }, { $inc: { tokenVersion: 1 } }),
    /** Migration idempotente : champs ajoutés par la gestion des utilisateurs. */
    async backfill() {
      await col.updateMany({ isActive: { $exists: false } }, { $set: { isActive: true } });
      await col.updateMany({ allowedModules: { $exists: false } }, { $set: { allowedModules: '*' } });
      await col.updateMany({ groupIds: { $exists: false } }, { $set: { groupIds: [] } });
      await col.updateMany({ authSource: { $exists: false } }, { $set: { authSource: 'local' } });
      await col.updateMany({ serviceOnly: { $exists: false } }, { $set: { serviceOnly: false } });
      await col.updateMany({ twoFactor: { $exists: false } }, { $set: { twoFactor: { enabled: false, secretEncrypted: null, enabledAt: null, backupCodes: [], lastStep: -1 } } });
      const missing = await col.find({ displayName: { $exists: false } }).project({ email: 1 }).toArray();
      for (const u of missing) await col.updateOne({ _id: u._id }, { $set: { displayName: String(u.email).split('@')[0] } });
    },
  };
}
