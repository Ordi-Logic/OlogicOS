---
paths:
  - "core/backend/**"
  - "modules*/*/backend/**"
  - "core/shared/**"
---

# Référence Backend — Événements, Connecteurs & Serveur MCP

## 1. Événements, Jobs & API Cœur
- `ctx.events.emit(type, payload, { instanceId, severity, persist })` : `type` doit être déclaré dans `module.json`. **Aucun secret dans `payload`** (diffusé en Socket.io et potentiellement persisté).
- Jobs : `(instance, ctx, { signal })`, annulé au timeout (`JOB_TIMEOUT_MS`). Retourner `{ status: 'ok'|'degraded'|'down' }` met à jour l'état de l'instance.
- Socket.io : authentifié au handshake (`io(url, { auth: { token } })`), abonnements via `emit('subscribe', { moduleId, instanceId? })`, déconnexion forcée à l'expiration du JWT (`auth:expired`).
- Chemins réservés au cœur sous `/api/` : `modules`, `instances`, `jobs`, `events`, `auth`, `health`, `mcp-keys`, `export`, `desktops`. Les routes d'un module vivent exclusivement sous `/api/modules/<id>/…`.

---

## 2. Connecteurs (`ctx.connectors`)
Un module n'accède qu'aux connecteurs déclarés dans la clé `connectors` de son `module.json` (tout autre accès lève une erreur).
- Erreurs typées `ConnectorError` avec `code` parmi : `TIMEOUT | CONNECT | AUTH | TLS | PROTOCOL | TOO_LARGE | INVALID_TARGET | CLOSED | HOST_KEY | SNMP_ERROR | IPMI_ERROR | MSSQL_ERROR`.
- La cible (host, identifiants…) doit être construite **à chaque appel** depuis `ctx.getInstance(id)` : rien n'est mémorisé dans le connecteur.

### Catalogue des connecteurs
- **`rest`** :
  - `request({ baseUrl|url, path, method, query, json, headers, auth, insecure, ca, timeoutMs, maxBytes })`
  - `stream({ …mêmes options, signal })` → `{ status, ok, headers, lines: AsyncIterable<string>, errorBody? }` (NDJSON/SSE ; `timeoutMs` = inactivité, `maxBytes` = total, annulation `signal` ⇒ `TIMEOUT` ; statut non-2xx ≠ exception : `lines` vide + `errorBody` ≤ 4 Kio).
  - `auth` : `bearer | basic | header | token` (`token` = `{ key, ttlMs, fetch }`, mis en cache et renouvelé une fois sur 401). Redirections non suivies. Aucun proxy HTTP générique exposé au navigateur (anti-SSRF).
- **`ssh`** :
  - `exec(target, command, { timeoutMs, stdin, maxBytes, onData })` → `{ code, stdout, stderr, truncated }` (code ≠ 0 n'est pas une exception ; `onData(texte, 'stdout'|'stderr')` optionnel). Connexions poolées.
  - **Épinglage obligatoire :** renseigner `hostKeySha256` (obtenue via `hostKey(target)`), sinon la clé d'hôte n'est pas vérifiée. Toujours échapper les variables via `shellQuote()`.
  - `pty(target, { term, cols, rows, onData(Buffer), onClose(raison) })` → `{ write, resize(cols, rows), close }` (terminal brut ANSI, occupe un canal du pool jusqu'à `close()`).
  - `shell(target)` → `{ write, writeln, expect(motif, { timeoutMs }), close }` (shell interactif PTY pour équipements sans canal exec, ex. Cisco IOS/AireOS).
- **`telnet`** :
  - Réservé aux équipements sans SSH. `exec(target, { username, password, commands, prompt, pager })` ou `open()` + `expect()`.
- **`snmp`** :
  - `get(target, oids)` et `walk(target, oid)` en v1/v2c/v3 (lecture seule). Récepteur de traps optionnel (`SNMP_TRAP_PORT` + `SNMP_TRAP_COMMUNITIES`, événement `core.snmp.trap`, IP source falsifiable en v1/v2c).
- **`ipmi`** :
  - IPMI over LAN (RMCP+) via `ipmitool` (`IPMITOOL_BIN`). `exec(target { host, port=623, username, password, cipherSuite=3 }, argv, { timeoutMs, maxBytes, allowRaw })` → `{ code, stdout, stderr, truncated }`.
  - Sans shell ; **mot de passe passé uniquement via `IPMI_PASSWORD` (`-E`)**, jamais dans `argv`. Sous-commandes en liste blanche (`sdr sensor chassis sel mc fru dcmi raw` ; `raw` exige `allowRaw: true` et octets `0xNN`). Sérialisé par hôte.
- **`net`** :
  - Sondes réseau (réservé à `network-scanner`, sauf `resolve` et `tcpSend` utilisés par `printers`) : `tcpSend(ip, port, data, { timeoutMs, signal })` → `{ ok, bytes, ms }` (flux binaire ≤ 16 Mio sans lecture de réponse, mêmes garde-fous IPv4/plages que `tcpProbe` ; JetDirect RAW 9100), puis `tcpProbe(ip, port, { timeoutMs, readBanner, send, maxBytes })` → `{ state: 'open'|'closed'|'filtered', latencyMs, banner?, alive? }` (`ECONNREFUSED` ⇒ `closed` + `alive: true`), `scanPorts(ip, ports, { concurrency, timeoutMs, signal })`, `tlsCert(ip, port)`, `reverse(ip)`, `resolve(host)` (anti-rebinding), `arp(ip)`, `ping(ip)` (`execFile` sans shell).
  - Garde-fous intégrés : IPv4 littérale uniquement ; `127/8`, `169.254/16`, `0/8`, multicast et réservés **toujours refusés** ; plages publiques refusées sauf `ALLOW_PUBLIC_SCAN=true` ; bannière ≤ 2 Kio nettoyée ; sémaphore global de 250. Tests : injecter `createNetConnector({ allowLoopback: true })` via `createConnectors({ overrides })`.
- **`mongo`** :
  - Base MongoDB **externe** (`withDb(target, fn)`, `ping`). Ne pas confondre avec `ctx.db` (base interne isolée par module).
- **`oracle`** :
  - Oracle Database **externe** (12.1+), paquet npm officiel `oracledb` en mode **Thin** (JS pur, aucun Oracle Instant Client ; ne jamais appeler `initOracleClient`). `withPool(target { host, port?, serviceName | sid, username, password, tls?, timeoutMs }, ({ query, userQuery, kill }) => …)`.
  - `query(sql, binds, { timeoutMs, maxRows })` : SQL interne (v$/dba_), liaisons nommées `:nom` ou positionnelles ; `userQuery(sql, { readOnly, maxRows, binds })` : SQL d'origine utilisateur, en lecture seule `SET TRANSACTION READ ONLY` puis ROLLBACK (le moteur refuse écritures et DDL, ORA-01456) ; `kill(sid, serial, inst?)` → `ALTER SYSTEM KILL SESSION` (entiers validés, session de supervision protégée). Colonnes en MAJUSCULES (casse native).
  - Un pool borné (`poolMax` 3) par cible, fermé après `idleMs`. Erreurs : `ConnectorError` (`AUTH`, `TIMEOUT`, `CONNECT`, `TLS`, `PERMISSION`, `SYNTAX`, `READ_ONLY`, `DEADLOCK`…), jamais le message brut. Limite : le PL/SQL en transaction autonome n'est pas borné par `READ ONLY` → compte de supervision sans droit d'écriture.
- **`mssql`** :
  - SQL Server **externe**. `withPool(target { host, port | instanceName, username, password, database?, encrypt, trustServerCertificate, timeoutMs }, ({ query }) => …)` ; `query(sql, params, { timeoutMs, maxRows, rollback })` → `{ rows, columns, truncated }` (paramètres `@nom` uniquement, `rollback: true` annule la transaction, jamais de `USE`).

---

## 3. Serveur MCP (`/mcp`) & Services à Permission
- **Transport :** Streamable HTTP sans session (`POST /mcp`, `Authorization: Bearer <clé>`, JSON). `GET`/`DELETE` → 405. Origin navigateur refusée sauf `MCP_ALLOWED_ORIGINS`.
- **Clés :** `MCP_API_KEY` (≥ 24 car.) ou clés dédiées `POST /api/mcp-keys` (stockées en SHA-256, montrées une fois, **lecture seule par défaut**, limitables par module, révocables).
- **Outils du cœur (lecture seule) :** `ologicos_list_modules`, `ologicos_list_instances`, `ologicos_get_instance_status`, `ologicos_get_recent_events`.
- **Outils de modules (`mcp.tools` dans `module.json`) :**
  - Nom `<moduleId>_<action>`. Le cœur injecte `instanceId` (obligatoire), valide par Ajv, vérifie la portée de la clé et appelle `handler(args, ctx)` **sans** `instanceId` (`ctx.instance` contient l'instance déchiffrée, `ctx.signal` est annulé à `MCP_TOOL_TIMEOUT_MS`).
  - `readOnly: true` masque l'outil aux clés en écriture et évite l'audit ; les outils non `readOnly` sont audités (`core.mcp.audit`, noms des arguments uniquement ; refus : `core.mcp.denied`). `destructive: true` pour suppression/redémarrage.
  - Exception dans un handler → `isError` avec message tronqué à 500 car. (**aucun secret dans le message**).
- **Ressources MCP (`mcp.resources`) :** `uriTemplate` doit débuter par `<moduleId>://` et contenir `{instanceId}` ; handler `(params, ctx)`.
- **Services de contexte à permission (`permissions` dans `module.json`) :**
  - `mcp:invoke` : `ctx.mcp.listTools({ actor, modules?, readOnly? })` et `ctx.mcp.callTool(name, args, { actor, modules?, readOnly?, signal })` → `{ found, isError, value|message, durationMs }` (ne lève jamais d'exception, même pipeline Ajv/timeout/audit que `/mcp`).
  - `realtime:user` : `ctx.realtime.emitToUser(userId, type, payload)` (événement `user-event` privé à la salle `user:<id>`, ni bus ni persistance).
  - `realtime:session` : `ctx.realtime.onClientMessage(type, ({ user, socketId }, payload) => réponse)` et `onSocketDisconnect(...)` (revérifier rôle et propriété).
  - `ssh:federate` : `ctx.federation.list({ moduleIds? })` et `ctx.federation.resolve(instanceId)` pour les modules déclarant `federation.ssh` dans `module.json`.