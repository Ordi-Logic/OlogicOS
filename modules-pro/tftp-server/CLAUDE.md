# tftp-server (TFTP / boot réseau)

Serveur TFTP (UDP) qui expose **UNE seule** source du gestionnaire de fichiers, pour le boot réseau PXE/iPXE. Même patron que `ftp-server` (runtime par instance, job `sync` 10 s, sources `{ share: true, node }`). Détail : `docs/serveur-tftp.md`.

- **Aucun socket ici** : écoute via `ctx.listeners.bindUdp` (cœur, `listeners/index.js`). Le handler reçoit `(msg, rinfo, udp)` ; `udp.openSession()` fournit un socket éphémère lié au pair (le « TID » RFC 1350) — jamais de `dgram` dans le module.
- **Moteur** (`backend/tftp/`, JS pur) : `protocol.js` (RRQ/WRQ/DATA/ACK/ERROR/OACK, options blksize/timeout/tsize/windowsize, netascii), `vfs.js` (`resolveRequestPath` : `..`, `~`, octet nul, > 255 refusés ; `\` PXE → `/`), `engine.js` (transferts, retransmission, fenêtre, ACK dupliqué ignoré).
- **Sécurité** : lecture seule par défaut ; WRQ = création seulement (jamais d'écrasement), fichier temporaire 0600 borné par `maxFileMb`, **ACK final après écriture** ; `ipAllow`/`ipDeny` = refus **silencieux** ; paquets malformés sans réponse (anti-amplification) ; erreurs TFTP génériques (jamais de chemin/pilote) ; aucune authentification TFTP → toujours recommander `ipAllow`.
- **Modèles** (`backend/templates/index.js`) : téléchargement HTTPS via `ctx.connectors.rest` (hôtes autorisés par fichier, 3 redirections max revérifiées, 8 Mo max) ; empreinte SHA-256 calculée et retournée, `expected` facultatif. Pas d'empreinte épinglée (les binaires « latest » changent). Écriture exige le plafond `shareAccess: write` (indépendant de `readOnly`, qui ne concerne que les clients TFTP).
- **Aide DHCP** : `backend/dhcp.js` (`dhcpHints`, pure) → options 66/67/93, fichiers par architecture, boucle iPXE (script si client iPXE), extraits ISC/dnsmasq/Windows/OPNsense/pfSense/MikroTik.
- **Tests** : `modules-pro/tftp-server/test/tftp-server.test.js` (client TFTP minimal), `listeners/listeners.test.js` (UDP).
