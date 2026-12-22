import { cleanRel } from '../config.js';

/**
 * Chemin d'une requête TFTP → chemin relatif DANS la source (racine facultative appliquée) ; `null` si refusé.
 * Les clients PXE envoient `\boot\x`, `/boot/x` ou `boot/x` : tous sont ramenés à la racine du serveur.
 * Aucune sortie possible de la racine : `..`, octet nul et caractères de contrôle sont refusés (pas « neutralisés »).
 */
export function resolveRequestPath(name, rootPath = '') {
  if (typeof name !== 'string' || !name || name.length > 255) return null;
  const rel = cleanRel(name);
  if (rel === null || rel === '') return null;
  // `cleanRel` filtre déjà `..` et les caractères de contrôle ; on refuse aussi un segment commençant par `~` (alias de répertoire personnel).
  if (rel.split('/').some((s) => s.startsWith('~'))) return null;
  return rootPath ? `${rootPath}/${rel}` : rel;
}
