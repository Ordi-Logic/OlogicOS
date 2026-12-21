import { isEncrypted } from '../../crypto/index.js';

/** Rotation des secrets des fournisseurs d'identité (`identity_providers.secrets.*`, AAD `idp:<id>:<champ>`). Idempotent, relecture, compare-and-set. */
export async function rotateIdentitySecrets({ repo, crypto, dryRun = false }) {
  const report = { providers: 0, secrets: 0, rotated: 0, upToDate: 0, conflicts: 0, failed: [] };
  for (const doc of await repo.list()) {
    report.providers++;
    for (const [field, payload] of Object.entries(doc.secrets ?? {})) {
      report.secrets++;
      if (!isEncrypted(payload)) { report.failed.push({ id: doc.id, field, reason: 'format invalide' }); continue; }
      if (payload.v === crypto.currentKeyId) { report.upToDate++; continue; }
      try {
        const a = `idp:${doc.id}:${field}`;
        const plain = crypto.decrypt(payload, a);
        const next = crypto.encrypt(plain, a);
        if (crypto.decrypt(next, a) !== plain) throw new Error('relecture différente');
        if (dryRun) { report.rotated++; continue; }
        if (await repo.replaceSecret(doc.id, field, payload, next)) report.rotated++; else report.conflicts++;
      } catch (e) { report.failed.push({ id: doc.id, field, reason: e.message }); }
    }
  }
  return report;
}
