# incident-center — contrat d'enrichissement (Forensic Context Snapshot)

Singleton ; ingère le bus (`ctx.events.onAny`), déduplique par fingerprint, corrèle, escalade. Chaque incident porte un objet `diagnostics` (null pour les incidents antérieurs à 0.2.0 : l'UI masque alors les cartes).

## Payload d'alerte standard (tout est optionnel, rétrocompatible)
Les modules peuvent joindre à `ctx.events.emit('<mod>.<alerte>', payload, { severity })` :
`{ title, summary, entity: { type, id, name, ip }, metrics: [{ label, value, unit, threshold, direction?: 'above'|'below' }], rawOutput, suggestedActions: [{ label, actionType, payload }] }`.
- `entity.type` ∈ vm|container|host|switch|database|certificate|service|backup-job|sensor (sinon `service`) ; `actionType` ∈ restart|vacuum|renew-cert|open|custom — **informatif**, jamais exécuté.
- `rawOutput` est expurgé (mots de passe, jetons, clés privées, URL `user:pass@`) et borné à 4 Ko (`normalize.js`). Ne jamais y mettre de secret volontairement.
- Sans bloc standard, `probes.js` (table déclarative) déduit type d'entité, nom, métriques (`pct`, `daysLeft`, `rttMs`…) et erreur brute (`error`/`code`/`status`). Un seuil absent reste `null` (jamais inventé).

## Pipeline
`engine.ingestAlert` → `forensics.buildDiagnostics` (pur, sans E/S) ; sondes topologiques/nom d'instance bornées à 2500 ms (`withTimeout`, `PROBE_TIMEOUT_MS`) ; échec ⇒ `diagnostics.partial`. `aiTriage` : asynchrone, hors file d'ingestion, uniquement si l'outil `ologicos_copilot_ask_diagnostic` est visible via `ctx.mcp.listTools` ; relance manuelle `POST /incidents/:id/triage`. Équipements impactés = incidents enfants corrélés actifs (calculés à la lecture).

## MCP
`incident_center_get_active` (readOnly, avec `context`), `incident_center_get_details` (readOnly : diagnostics complet + 50 dernières entrées de chronologie), `incident_center_acknowledge`, `incident_center_create_maintenance` (destructive), `incident_center_get_stats` (readOnly).

## Limites connues
`deepLink` = `{ moduleId, instanceId, entityType, entityId }` ouvert via `useOpenWorkspace` (instance seulement) ; la sélection de l'entité exacte exige que le module cible consomme le handoff.
