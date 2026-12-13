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
`network_scanner_list_hosts`, `network_scanner_get_host_details`, `network_scanner_find_service` (lecture seule), `network_scanner_trigger_scan` (audité ; `targetIp` limité aux plages de l'instance).

## Droits & réseau
* Les scans sont émis par la machine/conteneur du backend. **L'adresse MAC n'est connue que sur le même segment L2** : en Docker, utilisez `network_mode: host` (ou accepte `macAddress: null`).
* `ping` (busybox sur l'image Alpine) est utilisé pour la découverte ; sans lui, seule la détection TCP fonctionne.
* Installer `nmap` n'est nécessaire que pour le moteur `nmap-cli` (`apk add nmap`).

## Limites connues
Pas de scan UDP, mDNS ni NetBIOS. Les empreintes d'applications (`backend/signatures.js` → `APP_RULES`) et la table OUI (`backend/oui.js`) sont volontairement courtes et à enrichir. Parseur nmap, ARP en conteneur et scan d'une /16 complète non validés sur un vrai réseau.
