import { isEncrypted } from '../crypto/index.js';
import { PRIVATE_KEY_AAD } from './service.js';

/** Rotation de la clé privée VAPID (même contrat de rapport que les autres rotations). */
export async function rotatePushKey({ repo, crypto, dryRun = false }) {
  const report = { secrets: 0, rotated: 0, upToDate: 0, failed: [] };
  const doc = await repo.getKeys();
  if (!doc?.privateKey) return report;
  report.secrets = 1;
  try {
    if (!isEncrypted(doc.privateKey)) throw new Error('format invalide');
    if (doc.privateKey.v === crypto.currentKeyId) { report.upToDate = 1; return report; }
    const plain = crypto.decrypt(doc.privateKey, PRIVATE_KEY_AAD);
    const next = crypto.encrypt(plain, PRIVATE_KEY_AAD);
    if (crypto.decrypt(next, PRIVATE_KEY_AAD) !== plain) throw new Error('relecture différente');
    if (!dryRun) await repo.replacePrivateKey(next);
    report.rotated = 1;
  } catch (e) { report.failed.push({ id: 'webpush', field: 'privateKey', reason: e.message }); }
  return report;
}
