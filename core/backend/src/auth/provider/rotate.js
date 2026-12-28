import { isEncrypted } from '../../crypto/index.js';
import { keyAad } from './keys.js';

/** Rotation de la clé maître : rechiffre la clé privée de signature SSO. Idempotent, relecture, compare-and-set. */
export async function rotateIdpKey({ repo, crypto, dryRun = false }) {
  const report = { secrets: 0, rotated: 0, upToDate: 0, conflicts: 0, failed: [] };
  const doc = await repo.keys.active();
  if (!doc) return report;
  report.secrets = 1;
  try {
    if (!isEncrypted(doc.privateKey)) throw new Error('format invalide');
    if (doc.privateKey.v === crypto.currentKeyId) { report.upToDate = 1; return report; }
    const plain = crypto.decrypt(doc.privateKey, keyAad(doc.kid));
    const next = crypto.encrypt(plain, keyAad(doc.kid));
    if (crypto.decrypt(next, keyAad(doc.kid)) !== plain) throw new Error('relecture différente');
    if (dryRun || await repo.keys.replacePrivateKey(doc.kid, doc.privateKey, next)) report.rotated = 1; else report.conflicts = 1;
  } catch (e) { report.failed.push({ id: doc.kid, reason: e.message }); }
  return report;
}
