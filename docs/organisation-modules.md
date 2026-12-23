# Organisation des modules par édition

Les modules sont répartis dans des dossiers racine selon leur niveau, en vue d'un futur catalogue de modules.

| Dossier | Contenu |
| :--- | :--- |
| `modules/` | Modules requis par le système, pour tous (+ `_template`) : system-health, file-manager, file-editor, ologicos-copilot, incident-center, docker-manager, linux-host-monitor, module-catalog. |
| `modules-homelab/` | Modules orientés homelab (médias, DNS, domotique, virtualisation, FTP, serveur Web…). |
| `modules-pro/` | Modules professionnels (réseau, bases de données, rapports, automatisation, SFTP/SMB/NFS/TFTP, SSH bastion, IPMI…). |
| `modules-enterprise/` | Modules Enterprise (vide pour l'instant). |

Le dossier ne change rien au contrat d'un module (`module.json`, `ctx`, permissions) ni au quota de licence : ce sont des **dossiers d'organisation**, pas des verrous. Un id de module est unique sur l'ensemble des racines.

## Découverte au démarrage
- Backend : `core/backend/src/config/module-roots.js` (`resolveModuleRoots`) : `MODULES_DIRS` (liste séparée par `:`) > `MODULES_DIR` (une racine, tests/E2E) > les dossiers `modules*` existants du dépôt. Le chargeur (`module-loader`) scanne chaque racine ; un id présent dans deux racines n'est chargé qu'une fois (la première racine gagne, erreur journalisée). `entry.root` indique la racine d'origine.
- Frontend : un alias et un jeu de `import.meta.glob` par racine (`@modules`, `@modules-homelab`, `@modules-pro`, `@modules-enterprise`).
- Docker : le `Dockerfile` copie les quatre dossiers et installe les workspaces `modules*/*`.

## Catalogue
Chaque racine contient `catalog.json` : `{ "edition", "modules": [{ "id", "name": {fr,en}, "description": {fr,en}, "version", "category", "minCoreVersion", "singleton", "interactions", "dependencies" }] }`, trié par id et généré depuis les `module.json` (nom et description résolus depuis `locales/{fr,en}.json`) :

```bash
npm run catalog            # réécrit les catalog.json
npm run catalog -- --check # échoue si un catalogue est désynchronisé (test backend `catalog.test.js`)
```

Ces fichiers, publiés dans les dépôts de modules, alimentent le [catalogue de modules](catalogue-modules.md) d'OlogicOS.

## Créer / déplacer un module
`npm run new-module <id> -- --edition homelab|pro|enterprise` (défaut : `modules/`). Déplacer un module = `git mv` vers une autre racine, `npm install` (lockfile), `npm run catalog`.
