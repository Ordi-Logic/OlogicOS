# Module VMware ESXi (`modules-pro/vmware-esxi`)

## Protocole
SOAP vim25 sur `https://hôte:443/sdk`, identique pour ESXi et vCenter (`about.apiType`). Client HTTP du cœur (`ctx.connectors.rest`), XML par `fast-xml-parser`. Inventaire par `PropertyCollector` paginé ; les modifications rendent une tâche vSphere suivie par `GET /instances/:id/tasks/:task`. Envoi d'ISO : `PUT /folder/iso/<nom>` en flux.

## Licence ESXi gratuite
L'API refuse les écritures (`RestrictedVersion`). Sur un ESXi autonome avec SSH configuré, l'opération est rejouée avec `vim-cmd`, `esxcli` et `vmkfstools` (résultat marqué `via: "ssh"`). La clé d'hôte est épinglée au premier usage. La VM est identifiée par le `vmid` (égal à l'identifiant d'API sur ESXi seul).

Limites : modification d'une VM éteinte uniquement (`.vmx` réécrit puis `vmsvc/reload`) ; services limités à SSH, ESXi Shell et NTP ; envoi d'ISO tenté par HTTPS.

## Sécurité
Routes de modification : `admin`/`operator` ; réseau, services, NTP, alimentation d'hôte et suppression de VM : `admin` (outils MCP correspondants `adminOnly`). Suppression et alimentation d'hôte exigent le nom exact ; l'hôte doit être en maintenance. Secrets chiffrés, jamais renvoyés ; erreurs réduites à des codes.

## Vérification
`node --test test/vmware-esxi.test.js` : faux serveur SOAP. **Non vérifié sur un ESXi ou un vCenter réel**, en particulier les commandes SSH, l'ordre des éléments SOAP et l'envoi d'ISO.

## Hors périmètre
Console, clonage, modèles, vMotion, switchs distribués, création de datastores, mises à jour ESXi.
