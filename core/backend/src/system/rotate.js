import { isEncrypted } from '../crypto/index.js';

/** AAD par secret de `system_settings` (doit rester identique à system/settings.js). */
const AADS = { notificationUrl: 'system:notifications:url', githubToken: 'system:updater:githubToken', duoSkey: 'system:duo:skey' };

/** Rotation des secrets de `system_settings` (idempotent, relecture, écriture optimiste sur `rev`). */
export async function rotateSettingsSecrets({ repo, crypto, dryRun = false }) {
  const report = { secrets: 0, rotated: 0, upToDate: 0, conflicts: 0, failed: [] };
  const doc = await repo.get();
  if (!doc?.secrets) return report;
  const secrets = { ...doc.secrets };
  let dirty = false;
  for (const [field, payload] of Object.entries(secrets)) {
    report.secrets++;
    const aad = AADS[field];
    if (!aad || !isEncrypted(payload)) { report.failed.push({ id: 'settings', field, reason: 'format invalide' }); continue; }
    if (payload.v === crypto.currentKeyId) { report.upToDate++; continue; }
    try {
      const plain = crypto.decrypt(payload, aad);
      const next = crypto.encrypt(plain, aad);
      if (crypto.decrypt(next, aad) !== plain) throw new Error('relecture différente');
      secrets[field] = next; dirty = true; report.rotated++;
    } catch (e) { report.failed.push({ id: 'settings', field, reason: e.message }); }
  }
  if (dirty && !dryRun) {
    const { _id, rev, updatedAt, ...rest } = doc;
    if (!(await repo.save({ ...rest, secrets }, rev))) { report.conflicts += report.rotated; report.rotated = 0; }
  }
  return report;
}
