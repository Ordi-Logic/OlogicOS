# Organisation des modules par édition

Les modules sont répartis dans des dossiers racine selon leur niveau. Depuis la 0.23, seul `modules/` fait partie du dépôt d'OlogicOS : les trois éditions optionnelles sont des **sous-modules git**, installées par le [catalogue de modules](catalogue-modules.md).

| Dossier | Contenu |
| :--- | :--- |
| `modules/` | Modules requis par le système, pour tous (+ `_template`) : system-health, file-manager, file-editor, ologicos-copilot, incident-center, docker-manager, linux-host-monitor, module-catalog, app-catalog. |
| `modules-homelab/` | Modules orientés homelab (médias, DNS, domotique, virtualisation, FTP, serveur Web…). |
| `modules-pro/` | Modules professionnels (réseau, bases de données, rapports, automatisation, SFTP/SMB/NFS/TFTP, SSH bastion, IPMI…). |
| `modules-enterprise/` | Modules Enterprise (vide pour l'instant). |

Le dossier ne change rien au contrat d'un module (`module.json`, `ctx`, permissions) ni au quota de licence : ce sont des **dossiers d'organisation**, pas des verrous. Un id de module est unique sur l'ensemble des racines.

## Découverte au démarrage
- Backend : `core/backend/src/config/module-roots.js` (`resolveModuleRoots`) : `MODULES_DIRS` (liste séparée par `:`) > `MODULES_DIR` (une racine, tests/E2E) > les dossiers `modules*` existants du dépôt. Le chargeur (`module-loader`) scanne chaque racine ; un id présent dans deux racines n'est chargé qu'une fois (la première racine gagne, erreur journalisée). `entry.root` indique la racine d'origine.
- Frontend : un alias et un jeu de `import.meta.glob` par racine (`@modules`, `@modules-homelab`, `@modules-pro`, `@modules-enterprise`).
- Docker : le `Dockerfile` copie les quatre dossiers (les éditions optionnelles sont vides dans une release) et installe les workspaces `modules*/*`.

## Développer sur les modules optionnels
| Dossier | Dépôt |
|---|---|
| `modules-homelab/` | `Ordi-Logic/OlogicOS-modules-homelab` |
| `modules-pro/` | `Ordi-Logic/OlogicOS-modules-pro` |
| `modules-enterprise/` | `Ordi-Logic/OlogicOS-modules-enterprise` |

```bash
git submodule update --init modules-homelab modules-pro modules-enterprise   # pas --recursive (scripts-private est privé)
npm install --no-save                                                        # le lockfile du dépôt ne couvre que le cœur et modules/
```

- **Après un changement** : committer et pousser dans le sous-module, puis committer le nouveau pointeur dans OlogicOS. Le catalogue lit la branche `main` des dépôts, pas le pointeur : ce qui y est poussé est immédiatement proposé aux installations.
- **Lockfile** : ne jamais committer un `package-lock.json` généré avec les sous-modules (`lockfile.test.js` le refuse) ; `npm install --no-save` ne le modifie pas.
- **Sous-modules initialisés** : le catalogue et la mise à jour intégrée refusent d'écrire dans ce poste (`DEV_SUBMODULES`).
- **Venant d'une 0.22 par `git pull`** : les anciens dossiers gardent des restes (`node_modules`) ; supprimer `modules-homelab`, `modules-pro` et `modules-enterprise` avant `git submodule update --init`.
- Les tests des modules importent le cœur : ils ne tournent que dans un checkout d'OlogicOS.

## Catalogue
Chaque racine contient `catalog.json` : `{ "edition", "modules": [{ "id", "name": {fr,en}, "description": {fr,en}, "version", "category", "minCoreVersion", "singleton", "interactions", "dependencies" }] }`, trié par id et généré depuis les `module.json` (nom et description résolus depuis `locales/{fr,en}.json`) :

```bash
npm run catalog            # réécrit les catalog.json
npm run catalog -- --check # échoue si un catalogue est désynchronisé (test backend `catalog.test.js`)
```

Ces fichiers, publiés dans les dépôts de modules, alimentent le [catalogue de modules](catalogue-modules.md) d'OlogicOS.

## Créer / déplacer un module
`npm run new-module <id> -- --edition homelab|pro|enterprise` (défaut : `modules/` ; une édition optionnelle doit être initialisée). Déplacer un module d'une racine à l'autre = le copier dans le dépôt de destination, le retirer de l'origine, `npm run catalog`, puis committer des deux côtés.
