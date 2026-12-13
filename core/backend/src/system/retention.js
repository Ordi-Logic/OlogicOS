import { ensureCollectionIndexes } from '../module-loader/indexes.js';

async function setTtl(col, field, name, days) {
  const expireAfterSeconds = days * 86400;
  try {
    await col.createIndex({ [field]: 1 }, { name, expireAfterSeconds });
  } catch (e) {
    if (![85, 86].includes(e.code)) throw e;
    await col.s?.db?.command?.({ collMod: col.collectionName, index: { name, expireAfterSeconds } });
  }
}

/**
 * Applique la rétention (jours) aux index TTL MongoDB sans redémarrage : événements, journal d'audit, métriques des modules
 * (collMod, durée modifiable sans recréer l'index). Un module qui fixe son propre `ttlDays` garde sa valeur.
 */
export async function applyRetention({ db, registry, settings, log = console }) {
  if (!db?.collection) return;
  const { general, security } = settings;
  try {
    await setTtl(db.collection('system_events'), 'ts', 'ts_ttl', general.eventsRetentionDays);
    await setTtl(db.collection('audit_logs'), 'ts', 'audit_ttl', security.auditRetentionDays);
    for (const e of registry.values()) {
      if (e.status === 'loaded') await ensureCollectionIndexes(db, e.manifest, { defaultTtlDays: general.metricsRetentionDays, log });
    }
  } catch (e) {
    log.error?.({ err: e.message }, 'Application de la rétention impossible');
  }
}
