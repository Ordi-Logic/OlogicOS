import { isEncrypted } from '../crypto/index.js';

/** Rotation des secrets TOTP (`users.twoFactor.secretEncrypted` / `pendingSecretEncrypted`, AAD `user:<id>:totp`). Idempotent, relecture avant écriture. */
export async function rotateTwoFactorSecrets({ users, crypto, dryRun = false }) {
  const report = { users: 0, secrets: 0, rotated: 0, upToDate: 0, conflicts: 0, failed: [] };
  for (const u of await users.list()) {
    const id = String(u._id);
    if (u.ntHash) { // hash NT du partage SMB (`users:credential`), AAD `user:<id>:smb`
      report.secrets++;
      if (!isEncrypted(u.ntHash)) report.failed.push({ id, field: 'ntHash', reason: 'format invalide' });
      else if (u.ntHash.v === crypto.currentKeyId) report.upToDate++;
      else {
        try {
          const aadS = `user:${id}:smb`; const plain = crypto.decrypt(u.ntHash, aadS); const fresh = crypto.encrypt(plain, aadS);
          if (crypto.decrypt(fresh, aadS) !== plain) throw new Error('relecture différente');
          report.rotated++; report.users++;
          if (!dryRun) await users.update(u._id, { ntHash: fresh });
        } catch (e) { report.failed.push({ id, field: 'ntHash', reason: e.message }); }
      }
    }
    const tf = u.twoFactor;
    if (!tf) continue;
    const aad = `user:${id}:totp`;
    const next = { ...tf }; let dirty = false;
    for (const field of ['secretEncrypted', 'pendingSecretEncrypted', 'duoActivationEncrypted']) {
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
