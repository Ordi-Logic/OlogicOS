import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../bootstrap/paths.js';

/** Version du produit (package.json racine) ; `null` si illisible. Identique côté maître et satellite. */
export function readProductVersion(rootDir = ROOT_DIR) {
  try { return JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version ?? null; } catch { return null; }
}
