# printers (imprimantes réseau)

Supervision (SNMP Printer-MIB, repli IPP/IPPS) + impression PDF, 1 instance = 1 imprimante, sans pilote ni dépendance.

- **Connecteurs** : SNMP `ctx.connectors.snmp`, IPP `ctx.connectors.rest` (codec maison `backend/ipp/codec.js`, décodeur borné), JetDirect `ctx.connectors.net.tcpSend`. URL IPP reconstruite **uniquement** depuis `host`/`ippPort`/`ippPath` validés (`common.js#normalizeConfig`), jamais d'URL libre.
- **Collecte** (`collect.js`) : single-flight par instance, `pollingIntervalSec` ≥ 30 s ; en `auto` le protocole qui répond est mémorisé.
- **Parsing RFC 3805** (testé, `modules-homelab/printers/test/printers.test.js`) : niveaux `-1/-2` inconnu, `-3` « il en reste », classe `receptacle` = niveau de **plein**. À valider sur matériel réel.
- **Alertes** : transitions seulement, noms classables par `incident-center/classify.js` avec événement de rétablissement ; seuil toner via `ctx.getInstanceAlertThreshold` ; contrat vérifié par `alerts/manifests.test.js`.
- **Impression** (`printService.js`) : contrôle préalable (hors ligne/bourrage/sans papier ⇒ pas d'envoi, `{ ok:false, code, warning }`, HTTP 409) ; Print-Job IPP avec second essai minimal ; repli RAW 9100 **uniquement si `rawPdf: true`** (sinon texte brut imprimé) ; PDF ≤ 8 Mio, signature `%PDF-`, copies 1–10 ; journal `jobs` 90 j.
- **Inter-modules** : `report-builder` appelle l'outil interne `printers_submit_document` (pas depuis le Co-Pilote) ; `printers_print_report` (destructive) délègue le rendu à `report_builder_print_archive`. Outils « toutes les imprimantes » exigent un `instanceId` du module.
- **IPPS** : `ignoreSslErrors` à `true` par défaut (certificats auto-signés, aucun identifiant échangé).
- **UI** : encres = tokens `hud-ink-*` (`themes.css`), jamais d'hex.
- **Détection** : `network-scanner` (`printer-ipp` 631 lecture seule, `printer-jetdirect` 9100 sans donnée envoyée).
