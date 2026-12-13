/**
 * Index des collections de métriques déclarées dans `module.json` (`collections`) :
 * - composé { instanceId: 1, <timeField>: -1 } (requêtes « derniers échantillons d'une instance ») ;
 * - TTL sur <timeField> (purge automatique), durée modifiable sans recréer l'index (collMod).
 * Idempotent. Une erreur est journalisée, jamais fatale pour le module ni le cœur.
 */
export async function ensureCollectionIndexes(db, manifest, { defaultTtlDays = 7, log = console } = {}) {
  if (!db?.collection) return;
  const prefix = `mod_${manifest.id.replaceAll('-', '_')}_`;
  for (const c of manifest.collections ?? []) {
    const timeField = c.timeField ?? 'ts';
    const ttlDays = c.ttlDays ?? defaultTtlDays;
    const col = db.collection(prefix + c.name);
    try {
      await col.createIndex({ instanceId: 1, [timeField]: -1 }, { name: `instanceId_1_${timeField}_-1` });
      if (ttlDays > 0) {
        const name = `${timeField}_ttl`;
        const expireAfterSeconds = ttlDays * 86400;
        try {
          await col.createIndex({ [timeField]: 1 }, { name, expireAfterSeconds });
        } catch (e) {
          if (![85, 86].includes(e.code)) throw e; // index existant avec une autre durée
          await db.command({ collMod: prefix + c.name, index: { name, expireAfterSeconds } });
        }
      }
    } catch (e) {
      log.warn?.({ module: manifest.id, collection: c.name, err: e.code ?? e.message }, 'Index de métriques non créés');
    }
  }
}
