import { isEncrypted } from '../crypto/index.js';

/** Rotation des secrets de `system_integrations` (même sémantique que crypto/rotate.js : idempotent, relecture, compare-and-set). */
export async function rotateIntegrationSecrets({ repo, crypto, dryRun = false }) {
  const report = { integrations: 0, secrets: 0, rotated: 0, upToDate: 0, conflicts: 0, failed: [] };
  for (const doc of await repo.list()) {
    report.integrations++;
    for (const [field, payload] of Object.entries(doc.secrets ?? {})) {
      report.secrets++;
      if (!isEncrypted(payload)) { report.failed.push({ id: doc._id, field, reason: 'format invalide' }); continue; }
      if (payload.v === crypto.currentKeyId) { report.upToDate++; continue; }
      try {
        const a = `integration:${doc._id}:${field}`;
        const plain = crypto.decrypt(payload, a);
        const next = crypto.encrypt(plain, a);
        if (crypto.decrypt(next, a) !== plain) throw new Error('relecture différente');
        if (dryRun) { report.rotated++; continue; }
        if (await repo.replaceSecret(doc._id, field, payload, next)) report.rotated++; else report.conflicts++;
      } catch (e) { report.failed.push({ id: doc._id, field, reason: e.message }); }
    }
  }
  return report;
}
