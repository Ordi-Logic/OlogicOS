# network-scanner — Découverte réseau & scanner de ports

Une instance = un **segment** à surveiller (ex. `VLAN-10-Serveurs`, `10.0.10.0/24`). Fréquence, ports et politique d'alerte sont propres à chaque segment.

## Configuration d'instance
| Champ | Rôle |
|---|---|
| `ipRanges` | CIDR (`192.168.1.0/24`), plage (`10.0.0.10-10.0.0.50`, `10.0.0.10-50`) ou IP, séparés par des virgules. **Max /16 / 65 536 adresses**, réseaux privés uniquement (`ALLOW_PUBLIC_SCAN=true` pour lever). |
| `excludedIps` | mêmes formats, retirés des cibles |
| `scanEngine` | `native-tcp` (défaut, sans dépendance) ou `nmap-cli` (nmap requis sur la machine du backend ; `NMAP_BIN` surchargeable) |
| `portProfile` / `customPorts` | `quick-homelab` (~50 ports), `top-100`, `full-1-1024`, `custom` (`22,80,8000-8100`, 2 000 max) |
| `concurrency` (5–250), `timeoutMs` (100–5000) | débit de sondage ; plafond global de 250 sockets pour tout le cœur |
| `alertOnNewHost`, `alertOnNewPort`, `alertOnRiskyPort` | alertes de dérive (`warning`, persistées) |
| `offlineAfterMisses` | scans manqués avant « hors ligne » (anti-flapping) |
| `pollingIntervalSec` (60–86 400) | espacement des scans planifiés |

Le **premier scan** d'une instance est la *baseline* : les hôtes et ports déjà présents ne génèrent aucune alerte.

## Outils MCP
`network_scanner_list_hosts`, `network_scanner_get_host_details`, `network_scanner_find_service` (lecture seule), `network_scanner_trigger_scan` (`readOnly`, sans approbation ; `targetIp` limité aux plages de l'instance).

## Droits & réseau
* Les scans sont émis par la machine/conteneur du backend. **L'adresse MAC n'est connue que sur le même segment L2** : en Docker, utilisez `network_mode: host` (ou accepte `macAddress: null`).
* MAC : lecture de la table de voisinage du noyau (`/proc/net/arp`, `ip neigh`, avec relecture), puis repli `nmap -sn -PR` si nmap est installé (CAP_NET_RAW requis). L'UI indique la raison d'une MAC absente : « Hors segment local » ou « Non résolue ». Voir `docs/satellites.md` pour les satellites Docker.
* `ping` (busybox sur l'image Alpine) est utilisé pour la découverte ; sans lui, seule la détection TCP fonctionne.
* Installer `nmap` n'est nécessaire que pour le moteur `nmap-cli` (`apk add nmap`).

## Limites connues
Pas de scan UDP, mDNS ni NetBIOS. Les empreintes d'applications (`backend/signatures.js` → `APP_RULES`) et la table OUI (`backend/oui.js`) sont volontairement courtes et à enrichir. Parseur nmap, ARP en conteneur et scan d'une /16 complète non validés sur un vrai réseau.

## Détection de services OlogicOS
Chaque scan identifie, par sondes légères (HTTP/TLS, bannières, handshakes PostgreSQL/MySQL/TDS/MongoDB — 25 sondes simultanées, 1,5 s chacune), les services qui correspondent à un **module installé** (`backend/serviceFingerprinter.js` → `SERVICE_SIGNATURES`, extensible : ajouter une entrée suffit). Chaque service est croisé avec les instances existantes (`ctx.instancesIndex`, permission `instances:read`) : `unmanaged` (nouveau), `managed` (déjà supervisé) ou `ignored` (masqué, collection `ignored_services`).
* UI : onglet « Par services détectés » ; **+ Configurer l'instance** ouvre la modale du module cible pré-remplie (hôte, port, URL, nom suggéré ; secrets saisis par l'admin). Profil de scan : *Rapide* (ports OlogicOS uniquement) ou *Complet*.
* API : `GET /instances/:id/services`, `POST|DELETE /instances/:id/services/ignore`, `POST /instances/:id/scan` `{ profile }`.
* MCP : `network_scanner_discover_services` (scan + résultats, `cidr` inclus dans les plages de l'instance), `network_scanner_list_services` (lecture seule).
* Limites : pas de SNMP/UDP ; SQL Server et SSH réseau en confiance « faible » ; pas de signature Immich/pfSense (aucun module).
