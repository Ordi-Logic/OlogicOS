/** Clés VAPID (document `_id: 'webpush'` de `system_settings`) et abonnements push des appareils. */
export function createPushRepo(db) {
  const keys = db.collection('system_settings');
  const subs = db.collection('push_subscriptions');
  return {
    getKeys: () => keys.findOne({ _id: 'webpush' }),
    /** Première écriture gagnante : deux démarrages simultanés (cluster) gardent la même paire. */
    async insertKeys(doc) {
      try { await keys.insertOne({ _id: 'webpush', rev: 1, ...doc }); } catch (e) { if (e.code !== 11000) throw e; }
    },
    replacePrivateKey: (privateKey) => keys.updateOne({ _id: 'webpush' }, { $set: { privateKey } }),
    list: () => subs.find({}).toArray(),
    listByUser: (userId) => subs.find({ userId: String(userId) }).sort({ createdAt: 1 }).toArray(),
    findByEndpoint: (endpoint) => subs.findOne({ endpoint }),
    /** Un appareil = un abonnement : il passe au dernier utilisateur qui l'a activé. */
    upsert: ({ endpoint, ...rest }) => subs.updateOne({ endpoint }, { $set: rest, $setOnInsert: { createdAt: new Date() } }, { upsert: true }),
    remove: (endpoint) => subs.deleteOne({ endpoint }),
  };
}
