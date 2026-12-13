import { isEncrypted } from './index.js';

/**
 * Rechiffre tous les secrets d'instances avec la clé courante.
 * - Idempotent : un secret déjà à jour est ignoré.
 * - Sûr : chaque nouveau chiffré est relu et comparé avant écriture ; l'écriture est un compare-and-set
 *   (si le secret a changé entre-temps, il est laissé tel quel et signalé « conflit »).
 * - Tolérant : un secret illisible (clé inconnue, altéré) est signalé sans interrompre les autres.
 * Ne retourne et ne journalise jamais de valeur de secret.
 */
const aad = (moduleId, instanceId, field) => `${moduleId}:${instanceId}:${field}`;

export async function rotateSecrets({ instances, crypto, dryRun = false }) {
  const report = { instances: 0, secrets: 0, rotated: 0, upToDate: 0, conflicts: 0, failed: [] };
  for (const inst of await instances.list()) {
    report.instances++;
    const id = String(inst._id);
    for (const [field, payload] of Object.entries(inst.secrets ?? {})) {
      report.secrets++;
      if (!isEncrypted(payload)) { report.failed.push({ instanceId: id, field, reason: 'format invalide' }); continue; }
      if (payload.v === crypto.currentKeyId) { report.upToDate++; continue; }
      try {
        const a = aad(inst.moduleId, id, field);
        const plain = crypto.decrypt(payload, a);
        const next = crypto.encrypt(plain, a);
        if (crypto.decrypt(next, a) !== plain) throw new Error('relecture différente');
        if (dryRun) { report.rotated++; continue; }
        if (await instances.replaceSecret(id, field, payload, next)) report.rotated++;
        else report.conflicts++;
      } catch (e) {
        report.failed.push({ instanceId: id, field, reason: e.message });
      }
    }
  }
  return report;
}
