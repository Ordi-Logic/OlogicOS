import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { keysFile, writeSecretFile } from '../bootstrap/autoSecrets.js';

// État d'installation persisté dans DATA_DIR : lisible même quand MongoDB est injoignable.
const completedFile = (dir) => path.join(dir, 'config', 'setup-completed');
const pendingFile = (dir) => path.join(dir, 'config', 'setup-pending');

/** Appelé quand une clé maître vient d'être générée : c'est un premier démarrage, l'assistant doit rester utilisable. */
export function markSetupPending(dataDir) {
  writeSecretFile(pendingFile(dataDir), `${new Date().toISOString()}\n`);
}

/** Fin d'installation (ou installation existante détectée) : verrou définitif, jeton d'installation détruit. Idempotent. */
export function markSetupCompleted(dataDir) {
  if (!existsSync(completedFile(dataDir))) writeSecretFile(completedFile(dataDir), `${new Date().toISOString()}\n`);
  rmSync(pendingFile(dataDir), { force: true });
  rmSync(path.join(dataDir, 'secrets', 'setup-token'), { force: true });
}

export const isSetupCompleted = (dataDir) => existsSync(completedFile(dataDir));

/**
 * Verrou lisible sans base : installation terminée, ou installation antérieure aux marqueurs
 * (une clé maître est déjà persistée alors qu'aucun premier démarrage n'est en cours).
 */
export function isSetupLockedOnDisk(dataDir) {
  if (isSetupCompleted(dataDir)) return true;
  if (existsSync(pendingFile(dataDir))) return false;
  try { return Boolean(JSON.parse(readFileSync(keysFile(dataDir), 'utf8')).masterKey); } catch { return false; }
}
