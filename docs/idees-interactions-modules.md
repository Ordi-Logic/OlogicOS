# Idées d'interactions entre modules (à faire plus tard)

Relevé du 2026-12-23. Aucune n'est programmée. L'interaction « baux DHCP ↔ Scanner réseau » a été retenue à part.

Règle commune : aucun import entre modules (événements, `ctx.exposure` ou `ctx.mcp.callTool` seulement).

## 1. Sauvegardes de bases planifiées et suivies (faite)
- **Fait** : PostgreSQL, MySQL, MongoDB et SQL Server planifient leurs sauvegardes et émettent `<module>.backup-finished` / `backup-failed` ; le moniteur les suit avec sa source « OlogicOS » (`events:subscribe`). Rétention sauf SQL Server.
- **Restauration** : PostgreSQL, MySQL/MariaDB, MongoDB et SQL Server restaurent vers une nouvelle base et testent leurs sauvegardes (1.3.0).
- **Reste** : Oracle, pastille « vérifié » dans le moniteur, lister les bases jamais sauvegardées, purge des `.bak` sur le serveur SQL.

## 2. DNS automatique à l'exposition d'un service
- **Constat** : Traefik publie la route sans créer d'enregistrement DNS (Cloudflare ne sert qu'au certificat).
- **Ajout** : AdGuard (réécriture locale) et Cloudflare (enregistrement public) lisent `ctx.exposure.list` / `onChange` et ne gèrent que les entrées créées par OlogicOS.
- **Gain** : « exposer » suffit à rendre le service joignable.
- **Effort** : faible à moyen.

## 3. Mises à jour encadrées (première version faite)
- **Fait** : module `safe-updates` (homelab) pour les VM et conteneurs Proxmox sous Linux : instantané, fenêtre de maintenance, mise à jour, santé, retour arrière proposé. Il passe par `ctx.mcp.callTool`.
- **Reste** : Proxmox et Windows eux-mêmes, VMware, planification et lots, contrôles applicatifs, détection du lien VM ↔ hôte, et suppression automatique des anciens instantanés.

## 4. Arrêt d'urgence ordonné
- **Constat** : un modèle d'automatisation n'arrête qu'une VM, à configurer à la main.
- **Ajout** : sur surchauffe ou défaut d'alimentation (IPMI), ordre d'arrêt tiré de la topologie (VM, stockage, hôtes), avec simulation et approbation.
- **Gain** : protège le matériel et les données.
- **Effort** : élevé.

## En réserve
Bloquer dans OPNsense les IP en échec d'authentification (FTP, SFTP, Web). Les événements `auth_failures` ne transportent pas l'IP source et OPNsense n'a pas d'alias de blocage géré.
