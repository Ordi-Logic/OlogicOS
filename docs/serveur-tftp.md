# Serveur TFTP (`tftp-server`)

Module de catégorie **Serveur** : un serveur **TFTP** (UDP) qui expose **une seule source** du gestionnaire de fichiers, conçu pour le **boot réseau (PXE / iPXE)**. **Une instance = un serveur** (un port UDP, une source).

## Prérequis sur la source
- La source (`file-manager`) doit avoir un plafond « Serveurs de fichiers » (`shareAccess`) ≠ `none` et lister `tftp-server` dans « Serveurs autorisés » (`shareModules`).
- **Lecture** des clients : plafond `read` suffit. **Déployer un modèle** ou autoriser les envois (WRQ) : plafond `write`.

## Réglages
| Champ | Rôle |
|---|---|
| `port` / `bindAddress` | Port UDP (défaut **69**) et adresse d'écoute. |
| `source` / `rootPath` | Source exposée et sous-dossier racine facultatif. |
| `readOnly` | **Défaut : lecture seule.** Désactivé, les clients ne peuvent que **créer** de nouveaux fichiers (jamais écraser). |
| `publicHost` | Adresse annoncée au DHCP (sinon l'adresse d'écoute si précise, sinon `OLOGICOS_PUBLIC_HOST`). |
| `httpBaseUrl` | URL HTTP de base utilisée par les menus iPXE/WinPE générés. |
| `ipAllow` / `ipDeny` | CIDR autorisés / refusés. Refus **silencieux** (aucune réponse). **Renseignez `ipAllow`** : TFTP n'a aucune authentification. |
| `maxBlksize`, `maxWindowsize`, `timeoutSec`, `retries` | Négociation (RFC 2348/7440) et retransmission. Défaut : 1468 (tient dans un MTU de 1500), fenêtre 1, 3 s, 5 essais. |
| `maxSessions`, `maxPerIp`, `maxFileMb`, `allowNetascii` | Limites de transferts simultanés, taille reçue, mode netascii. |

## Protocole
RFC 1350 + options RFC 2347 (négociation), 2348 (`blksize`), 2349 (`tsize`), `timeout`, 7440 (`windowsize`, lecture seulement). Chaque transfert répond depuis un **port UDP éphémère** (le TID du serveur) ouvert par le cœur (`openSession`, plafonné). Une requête malformée ne reçoit **aucune réponse**. Les chemins PXE (`\boot\x`, `/boot/x`) sont ramenés à la racine ; `..`, `~`, octet nul et noms > 255 caractères sont refusés. Les erreurs envoyées au client sont génériques (« File not found », « Access violation »).

## Réseau et pare-feu
- Autoriser **UDP 69** vers le serveur **et** les ports UDP éphémères en retour.
- **Docker** : publier `"69:69/udp"` (le `/udp` est obligatoire). Les réponses partent d'un port éphémère : si des clients expirent derrière le NAT de Docker, utilisez le **réseau hôte**.
- Port < 1024 : l'image donne `CAP_NET_BIND_SERVICE` au binaire `node` ; hors Docker, `setcap cap_net_bind_service+ep $(command -v node)` ou un port élevé (alors à indiquer côté DHCP si le client le permet — la plupart des ROM PXE exigent 69).
- Plage de ports autorisée : `OLOGICOS_SERVER_PORT_RANGE` (défaut `1-65535`).
- **Satellite** : le serveur peut tourner sur un satellite (`failover`/`replicated`) ; il ne lit que les sources de **ce** nœud.

## Modèles de boot réseau
Onglet **Modèles** (ou outil `tftp_server_deploy_template`). Les fichiers existants ne sont **pas** remplacés sauf demande explicite.

| Modèle | Contenu | À fournir |
|---|---|---|
| `netbootxyz` | `netboot.xyz.kpxe`, `.efi`, `-arm64.efi` (boot.netboot.xyz) | — (clients avec Internet) |
| `ipxe` | `undionly.kpxe`, `ipxe.efi`, `ipxe-arm64.efi` (boot.ipxe.org) + `autoexec.ipxe` généré | — |
| `pxelinux` | `pxelinux.cfg/default` généré (disque local, Memtest86+, exemple Linux) | `pxelinux.0`, `ldlinux.c32`, `menu.c32`, `libutil.c32`, `libcom32.c32` (paquet syslinux) |
| `grub` | `grub/grub.cfg` généré | `grubnetx64.efi` (signé, Secure Boot) |
| `winpe` | `wimboot` (GitHub ipxe/wimboot) + `winpe.ipxe` généré | modèle `ipxe`, puis `BCD`, `boot.sdi`, `boot.wim` (de préférence en HTTP) |

**Intégrité** : téléchargements en HTTPS uniquement, depuis des hôtes listés par fichier, 3 redirections maximum (chacune revérifiée), 8 Mo maximum. L'empreinte SHA-256 de chaque fichier écrit est retournée ; on peut fournir l'empreinte attendue (`expected`) pour refuser un fichier différent. Aucune empreinte n'est épinglée dans le module : les binaires « latest » des éditeurs changent.

## Configuration du DHCP
Votre serveur **DHCP** doit répondre aux clients PXE avec le serveur TFTP et le bon fichier. L'onglet **DHCP** (ou `tftp_server_get_dhcp_config`) calcule les valeurs et fournit des extraits copiables pour ISC dhcpd, dnsmasq, Windows Server, OPNsense, pfSense et MikroTik.

| Option | Rôle |
|---|---|
| `siaddr` / `next-server` / option **66** | IP (ou nom) du serveur TFTP |
| option **67** / `filename` | Fichier de boot |
| option **93** (client-arch) | Choix du fichier : `0` = BIOS, `7` ou `9` = UEFI x64, `11` = UEFI ARM64 |
| option **77** (user-class « iPXE ») / **175** | Client **déjà en iPXE** : servir le script (`autoexec.ipxe`…), sinon il boucle sur le binaire |

Rappels : mêmes réseau ou relais DHCP transmettant 66/67 ; Secure Boot n'accepte que des binaires signés (iPXE/netboot.xyz imposent de le désactiver) ; ne jamais exposer UDP 69 sur Internet.

## Alertes et outils MCP
Alertes : `server_down`, `bind_failed`, `source_unreachable`, `transfer_errors` (seuil par minute). Outils (lecture seule) : `tftp_server_get_status`, `_get_stats`, `_check_config`, `_get_dhcp_config`, `_list_templates` (transverse), `_tail_log` (IP masquées) ; `_deploy_template` et `_reload_server` (`destructive:false`). Aucun secret n'existe dans ce module.
