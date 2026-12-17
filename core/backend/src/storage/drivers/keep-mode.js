/**
 * Droits à donner au fichier qui en remplace un autre (écriture par temporaire + renommage).
 * setuid, setgid et sticky ne sont jamais reportés sur un contenu nouveau. Si le groupe d'origine n'a pas pu
 * être conservé, le nouveau groupe ne reçoit pas plus que « les autres ».
 */
export function keptMode(mode, groupKept) {
  const perms = mode & 0o777;
  return groupKept ? perms : perms & (0o707 | ((perms & 0o007) << 3));
}
