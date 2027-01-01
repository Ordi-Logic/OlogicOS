/**
 * Remplacement d'un fichier quand le serveur refuse de renommer par-dessus : l'original est mis de côté, jamais supprimé avant que le
 * nouveau contenu soit en place. En cas d'échec il reprend son nom ; si même cela échoue, il reste sous le nom de côté.
 */
export async function replaceViaBackup({ rename, remove }, tmp, target) {
  const backup = tmp.replace('.ologicos-tmp-', '.ologicos-old-');
  await rename(target, backup);
  try { await rename(tmp, target); } catch (e) {
    await rename(backup, target).catch(() => {});
    throw e;
  }
  await remove(backup).catch(() => {}); // le nouveau fichier est en place : une copie de côté qui reste n'est pas un échec
}
