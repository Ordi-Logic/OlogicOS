// Rotation de la clé maître pour le coffre : seules les DEK sont ré-enveloppées, les payloads ne bougent pas.
import { isEncrypted } from '../crypto/index.js';
import { dekAad, open } from './envelope.js';

export async function rotateVaultKeys({ repo, crypto, dryRun = false }) {
  const report = { credentials: 0, rotated: 0, upToDate: 0, conflicts: 0, failed: [] };
  for (const e of await repo.list()) {
    report.credentials++;
    const dek = e.encryptedPayload?.dek;
    if (!isEncrypted(dek)) { report.failed.push({ id: e.id, reason: 'format invalide' }); continue; }
    if (dek.v === crypto.currentKeyId) { report.upToDate++; continue; }
    try {
      const next = crypto.reencrypt(dek, dekAad(e.id, e.type));
      open(crypto, e.id, e.type, { ...e.encryptedPayload, dek: next }); // relecture complète avant écriture
      if (dryRun) { report.rotated++; continue; }
      if (await repo.replaceDek(e.id, dek, next)) report.rotated++;
      else report.conflicts++;
    } catch (err) {
      report.failed.push({ id: e.id, reason: err.message });
    }
  }
  return report;
}
