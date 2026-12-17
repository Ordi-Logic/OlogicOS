# Éditeur de fichiers

Le module `file-editor` édite les fichiers texte des stockages déjà configurés (gestionnaire de fichiers, connecteurs de stockage du système, machines SSH). Il ne demande aucune configuration.

## Utilisation

- **Depuis le gestionnaire de fichiers** : double-cliquez un fichier texte, ou sélectionnez un fichier puis « Ouvrir dans l'éditeur ». Les autres fichiers (images, archives, PDF…) se téléchargent comme avant.
- **Depuis l'éditeur** : « Ouvrir » pour parcourir les stockages, « Nouveau » puis « Enregistrer » pour créer un fichier.
- Chaque fichier s'ouvre dans son onglet. `Ctrl+S` (`Cmd+S`) enregistre, `Ctrl+F` recherche et remplace.

## Formats

- Coloration syntaxique d'après le nom du fichier (JSON, YAML, XML, HTML, CSS, JavaScript, TypeScript, Python, PHP, Java, C/C++/C#, Go, Rust, SQL, Shell, PowerShell, Dockerfile, TOML, Markdown…). Le langage se change dans la barre d'état.
- JSON, YAML et XML : erreurs de syntaxe signalées dans la marge, bouton « Formater ». Un fichier invalide reste enregistrable, avec un avertissement.

## Droits et limites

- Administrateurs et opérateurs. Les droits sont ceux du stockage : un stockage en lecture seule ouvre ses fichiers en lecture seule.
- Si le fichier a changé sur le stockage depuis son ouverture, l'enregistrement s'arrête et propose de recharger ou d'écraser.
- Texte UTF-8, 5 Mo au maximum. BOM et fins de ligne CRLF sont conservés.
- Sur les stockages `local` et `sftp`, un fichier enregistré garde ses permissions Unix, et son propriétaire et son groupe quand le compte utilisé a le droit de les poser. setuid/setgid ne sont jamais conservés ; les ACL et attributs étendus ne sont pas reportés.

## Co-Pilote / MCP

`file_editor_replace_text` (destructif, donc soumis à approbation) remplace un passage exact et unique d'un fichier. Il exige le droit IA **écriture** sur le stockage.

## Pour les développeurs : ouvrir un fichier depuis un module

Un module qui sait ouvrir des fichiers déclare `ui.fileOpener` (`extensions`, `filenames`, `maxBytes`) dans son manifeste et lit `handoff.file` avec `useWorkspaceHandoff`. Un module qui veut faire ouvrir un fichier utilise le SDK, sans connaître l'éditeur :

```ts
const opener = useFileOpener(); // null si aucun module disponible pour cet utilisateur
if (opener?.canOpen(name, size)) opener.open(storageRef, path);
```

`useWorkspaceCloseGuard(moduleId, message | null)` demande confirmation avant de fermer une fenêtre qui contient du travail non enregistré.
