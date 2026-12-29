// Identité de l'instance : document `_id: 'instance'` de `system_settings` ({ instanceId, createdAt, lastCheckinAt, lastResult }).
// Suit la base (sauvegarde, restauration, bascule vers un maître secondaire), jamais la machine.
import { randomUUID } from 'node:crypto';

export function createInstanceIdentityRepo(db) {
  const col = db.collection('system_settings');
  return {
    /** Retourne le document d'identité, créé au premier appel (atomique : un seul identifiant par base). */
    async ensure() {
      const found = await col.findOne({ _id: 'instance' });
      if (found) return found;
      try {
        // `rev` est exigé par le validateur de `system_settings` (config/db-init.js).
        await col.updateOne({ _id: 'instance' }, { $setOnInsert: { instanceId: randomUUID(), createdAt: new Date(), rev: 1 } }, { upsert: true });
      } catch (e) { if (e.code !== 11000) throw e; }
      return col.findOne({ _id: 'instance' });
    },
    saveResult: async ({ lastCheckinAt, lastResult }) => { await col.updateOne({ _id: 'instance' }, { $set: { lastCheckinAt, lastResult } }); },
  };
}

export function createMemoryInstanceIdentityRepo() {
  let doc = null;
  return {
    async ensure() {
      doc ??= { _id: 'instance', instanceId: randomUUID(), createdAt: new Date(), rev: 1 };
      return { ...doc };
    },
    saveResult: async (result) => { if (doc) Object.assign(doc, result); },
  };
}
