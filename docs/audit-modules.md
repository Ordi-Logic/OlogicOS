# Audit des modules (janvier 2027)

Quatre axes : fiabilité, performance, outils MCP, convivialité. Portée : les 64 modules (hors `_template`).

## Méthode et limites
- Tests, lint, `check-rules`, build, tests de bout en bout.
- Lecture des handlers MCP de tous les modules ; mesure de `tools/list` sur le serveur de test.
- Fiabilité et performance du backend : lecture **partielle** (cœur, connecteurs, une douzaine de modules). Les boucles, requêtes sans limite et gros fichiers des autres modules restent à lire.
- Captures : 63 fenêtres sur 64, **uniquement avec un équipement injoignable, en bureau et thème sombre**. Mobile, thème clair, onglets secondaires et états remplis de données : non vus.
- Aucun essai sur un équipement réel.

## Corrigé
| Gravité | Problème | Correctif |
| --- | --- | --- |
| Élevée | 10 modules : la fenêtre entière plantait si l'équipement était injoignable (Cisco, Immich, Jellyfin, Linux, MySQL, Équipements réseau, Plex, PostgreSQL, VoIP.ms, WordPress), widgets compris | Gardes sur les mesures absentes, un test `ui/down.test.tsx` par module |
| Élevée | Outils MCP agrégés (scanner réseau, équipements réseau, imprimantes, graphiques) : un utilisateur non admin lisait les données d'instances privées d'autrui | Le cœur transmet `principal.visibleInstanceIds` ; les handlers filtrent |
| Moyenne | Archives de rapports listées par MCP sans la règle de l'interface | Filtre sur `modulesUsed` |
| Moyenne | `instanceId` inventés par l'IA : l'erreur ne proposait rien | L'erreur liste les instances utilisables (visibles seulement) |
| Moyenne | Job expiré : une seconde exécution pouvait démarrer à côté de la première | Attente de la fin réelle, plafonnée à 5 fois le délai |
| Moyenne | `ctx.connectors.rest.request` ignorait `signal` | Signal combiné au délai |
| Confort | `window.confirm` / `window.prompt` natifs | `useConfirm()` partagé dans le SDK |
| Confort | Erreur technique brute à l'écran quand une vue plante | Message traduit, détail replié |

## À décider
1. **Volume des outils MCP** : 565 outils, environ 590 000 caractères de schémas envoyés à tout client `/mcp` (le Co-Pilote, lui, n'en charge qu'une partie). Piste : masquer les outils des modules sans instance, ou des clés limitées à quelques modules. C'est le principal gain restant pour un agent externe.
2. **`backup_monitor_list_recent_failures`** renvoie le texte d'erreur brut du job. Le `CLAUDE.md` du module dit « codes seulement », mais un test exige ce texte : laquelle des deux règles garder ?
3. **Cartographie réseau** : le graphe est global, dans l'interface comme par MCP, sans tenir compte des instances privées.
4. **`linux_host_monitor_check_available_updates`** est déclaré `readOnly` mais, avec `fresh`, peut rafraîchir les dépôts de l'hôte.

## Reste à faire
- Listes MCP sans borne : cloudflare, netbird, opnsense, immich, grafana, proxmox (mises à jour), seaweedfs, gestionnaires SQL (blocages), et `limit` sans maximum (domain-dns, cloudflare, gitea, github).
- Erreurs brutes possibles vers l'IA : automation-engine, incident-center, file-editor, résultats de jobs des gestionnaires de bases. Sortie de `ssh_bastion_exec_command` non marquée `untrusted`.
- SeaweedFS : vérifier les appels faits avec un utilisateur `null` (installation, source de fichiers).
- `signal` non transmis par de nombreux `jobs.js` (impact limité aux délais des connecteurs).
- Fenêtres qui restent sur « Chargement… » quand l'équipement est injoignable : Ceph, Docker.
- Composants dupliqués à mutualiser : `ConfirmDialog` locaux, tables de gitea, github et grafana.
- Descriptions MCP longues (880 caractères au plus) : gain négligeable face au point 1, laissées telles quelles.
- `report-builder` : aucun changement, le délai d'outil du cœur borne déjà les appels.

## Par module
Outils = nombre déclaré dans `module.json`. « Fenêtre » = rendu avec équipement injoignable.

| Module | Édition | Outils MCP (dont destructifs) | Fenêtre |
| --- | --- | --- | --- |
| app-catalog | système | 5 (1) | correcte |
| docker-manager | système | 30 (18) | « Chargement… » persistant |
| file-editor | système | 1 (1) | correcte |
| file-manager | système | 12 (6) | correcte |
| incident-center | système | 6 (1) | correcte |
| linux-host-monitor | système | 12 (6) | plantait, corrigée |
| module-catalog | système | 2 (1) | correcte |
| ologicos-copilot | système | 1 (0) | correcte |
| system-health | système | 1 (0) | correcte |
| adguard-home | homelab | 6 (3) | correcte |
| certificates | homelab | 5 (1) | correcte |
| cloudflare | homelab | 18 (6) | correcte |
| domain-dns | homelab | 8 (3) | correcte |
| ftp-server | homelab | 5 (0) | correcte |
| home-assistant | homelab | 13 (4) | correcte |
| immich | homelab | 20 (6) | plantait, corrigée |
| it-tools | homelab | 1 (0) | correcte |
| jellyfin | homelab | 5 (1) | plantait, corrigée |
| mobile-devices | homelab | 4 (0) | correcte |
| netbird | homelab | 12 (7) | correcte |
| network-scanner | homelab | 9 (0) | correcte |
| opnsense | homelab | 18 (9) | correcte |
| ping-monitor | homelab | 4 (0) | correcte |
| plex | homelab | 5 (1) | plantait, corrigée |
| printers | homelab | 4 (2) | correcte |
| proxmox-ve | homelab | 25 (12) | correcte |
| qbittorrent | homelab | 5 (2) | correcte |
| safe-updates | homelab | 3 (1) | non vue (la fausse base du serveur de test ne suffit pas) |
| seaweedfs | homelab | 14 (4) | correcte |
| syslog-server | homelab | 3 (0) | correcte |
| truenas | homelab | 8 (3) | correcte |
| voip-ms | homelab | 4 (1) | plantait, corrigée |
| web-server | homelab | 12 (3) | correcte |
| wordpress | homelab | 5 (0) | plantait, corrigée |
| automation-engine | pro | 9 (4) | correcte |
| backup-monitor | pro | 4 (1) | correcte |
| cisco-mobility-express | pro | 6 (2) | plantait, corrigée |
| custom-charts | pro | 6 (2) | correcte |
| gitea | pro | 24 (13) | correcte |
| github | pro | 25 (13) | correcte |
| grafana | pro | 36 (18) | correcte |
| mongodb-manager | pro | 12 (3) | correcte |
| mysql-manager | pro | 12 (3) | plantait, corrigée |
| network-devices | pro | 11 (3) | plantait, corrigée |
| network-topology | pro | 4 (0) | correcte |
| nfs-server | pro | 7 (0) | correcte |
| nodejs-pm2 | pro | 16 (7) | vue sans instance |
| postgres-manager | pro | 12 (3) | plantait, corrigée |
| report-builder | pro | 7 (2) | correcte |
| security-shield | pro | 4 (1) | correcte |
| server-oob | pro | 5 (2) | correcte |
| sftp-server | pro | 5 (0) | correcte |
| smb-server | pro | 5 (0) | correcte |
| sqlserver-manager | pro | 13 (3) | correcte |
| ssh-bastion | pro | 5 (2) | correcte |
| tftp-server | pro | 8 (0) | correcte |
| traefik | pro | 10 (3) | correcte |
| ups | pro | 3 (1) | correcte |
| vmware-esxi | pro | 24 (12) | correcte |
| windows | pro | 19 (8) | correcte |
| ceph | enterprise | 32 (15) | « Chargement… » persistant |
| kubernetes | enterprise | 23 (10) | correcte |
| ldap-server | enterprise | 5 (0) | correcte |
| oracle-manager | enterprise | 10 (2) | correcte |
