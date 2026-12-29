# Règles d'alertes & anti-battement par instance

## Déclarer les alertes d'un module (`module.json`)
```json
"alertDefinitions": [
  { "eventKey": "proxmox-ve.storage-high-usage",
    "label": { "fr": "Stockage presque plein", "en": "Storage almost full" },
    "description": { "fr": "…", "en": "…" },
    "defaultEnabled": true, "defaultSeverity": "warning", "defaultConsecutiveCount": 1,
    "defaultThreshold": { "value": 85, "unit": "%", "min": 50, "max": 99 } }
]
```
- `eventKey` : type d'événement du bus, préfixé par l'id du module et présent dans `events` (validé au chargement ; doublons refusés).
- `defaultThreshold` : **uniquement si le collecteur lit réellement ce seuil** via `await ctx.getInstanceAlertThreshold(instance.id, eventKey)` (repli sur sa constante). Un seuil déjà porté par la config d'instance reste dans cette config.
- Le test `core/backend/src/alerts/manifests.test.js` impose qu'**aucune alerte ingérée par incident-center ne soit sans définition**.

## Politique par instance (`module_instances.alertPolicies`)
`{ [eventKey]: { enabled, consecutiveCount (1–20), cooldownMinutes (0–1440), severityOverride (default|info|warning|critical), thresholdOverride } }` — seuls les écarts aux défauts sont stockés.
API : `GET|PUT /api/instances/:id/alert-policies`, `POST …/reset` (écritures admin, auditées). UI : modale d'instance → onglet « Règles d'alertes & seuils ». MCP : `core_list_instance_alerts`, `core_configure_instance_alerts` (destructive).

## Anti-battement
Les modules n'émettent qu'aux **transitions** d'état ; `consecutiveCount = N` signifie donc : l'alerte est confirmée si aucun rétablissement n'arrive pendant `(N−1) × intervalle de polling` (`pollingIntervalSec` de l'instance, sinon intervalle du job, sinon 60 s). Pendant ce délai elle est « en observation » (section dédiée d'incident-center) : ni incident, ni notification, ni escalade. Un rétablissement remet le compteur à zéro. Les observations sont persistées (survivent à un redémarrage).

Portée : seul incident-center est filtré ; le bus, le journal d'événements et automation-engine voient toujours l'événement brut.

## Fenêtre transitoire (redémarrage, mises à jour)
`core/backend/src/events/transient.js` : le bus ajoute `transientUntil` aux événements émis après un démarrage (`OLOGICOS_STARTUP_GRACE_SEC`, 300 s) ou pendant la mise à jour du maître / d'un satellite (+ 5 min). incident-center crée alors l'incident en sourdine jusqu'à cette échéance ; Web Push, téléphones et notification globale ignorent les `warning` marqués. `system.update.*` n'est jamais différé.
