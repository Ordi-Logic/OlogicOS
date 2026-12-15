import { isEncrypted } from '../crypto/index.js';

/** Rotation des secrets TOTP (`users.twoFactor.secretEncrypted` / `pendingSecretEncrypted`, AAD `user:<id>:totp`). Idempotent, relecture avant écriture. */
export async function rotateTwoFactorSecrets({ users, crypto, dryRun = false }) {
  const report = { users: 0, secrets: 0, rotated: 0, upToDate: 0, conflicts: 0, failed: [] };
  for (const u of await users.list()) {
    const tf = u.twoFactor;
    if (!tf) continue;
    const id = String(u._id); const aad = `user:${id}:totp`;
    const next = { ...tf }; let dirty = false;
    for (const field of ['secretEncrypted', 'pendingSecretEncrypted']) {
      const payload = tf[field];
      if (!payload) continue;
      report.secrets++;
      if (!isEncrypted(payload)) { report.failed.push({ id, field, reason: 'format invalide' }); continue; }
      if (payload.v === crypto.currentKeyId) { report.upToDate++; continue; }
      try {
        const plain = crypto.decrypt(payload, aad);
        const fresh = crypto.encrypt(plain, aad);
        if (crypto.decrypt(fresh, aad) !== plain) throw new Error('relecture différente');
        next[field] = fresh; dirty = true; report.rotated++;
      } catch (e) { report.failed.push({ id, field, reason: e.message }); }
    }
    if (dirty) {
      report.users++;
      if (!dryRun) await users.update(u._id, { twoFactor: next });
    }
  }
  return report;
}
