# home-assistant

Détails (cycle de vie, filtres, mises à jour, système) : `docs/modules/home-assistant.md` et `docs/home-assistant.md`.

- **Modèle** : session WebSocket persistante par instance (`ctx.connectors.websocket`, zéro polling) ; REST seulement pour historique, snapshots caméra, test de connexion, repli de `call_service`. Pas de reconnexion après `auth_invalid` (instance `down`, code `AUTH`) ; sinon backoff 1→60 s.
- **Job `supervise`** : ne contacte JAMAIS Home Assistant ; il gère la session (empreinte hôte+jeton+filtres) et traduit son état en `ok|degraded|down`. `sweep()` ferme les sessions d'instances supprimées.
- **Filtrage à l'ingestion** (`filter.js`) : domaine ∧ motif (glob ou `/regex/` sans référence arrière ni groupe quantifié : anti-ReDoS), plafond `maxEntities`. Épinglées hors filtre. Entités `update.*` toujours ingérées.
- **Événements** : noms `home-assistant.*` (préfixe imposé, pas `ha.*`) ; `entity_changed` = épinglées seulement, anti-flood ; `connection_restored` en `persist` ; jamais de secret.
- **Épingles** : collection `mod_home_assistant_pinned` ; `collections` volontairement NON déclaré dans `module.json` (index TTL cœur → purge des épingles).
- **Actions** (`actions.js`) : liste blanche domaine → service → paramètres ; entité du même domaine ET présente dans le cache ; tout le reste refusé (ex. `lock.unlock`). Audit `service` / `service.sensitive`. `homeassistant.restart` refusé si `validate_config` en erreur (`CONFIG_INVALID`). `update.install` : sauvegarde par défaut, 10 s puis `{ started: true }`.
- **Caméras** : snapshot en JSON `{contentType,dataUrl}` (CSP `img-src 'self' data:`), `entityId` ∈ `^camera\.[a-z0-9_]+$` ET dans le cache, ≤ 3 Mio ; jeton jamais hors backend.
- **Test de connexion** : `POST /test-connection` admin ; jeton vide/`********` réutilisé seulement si `baseUrl` inchangée.
- **Secret** `accessToken` : jamais dans logs/événements/erreurs (codes `AUTH`, `TIMEOUT`, `TLS`, `CONNECT`, `NOT_CONNECTED`, `SERVICE_FAILED`).
- **MCP** : préfixe `home_assistant_*` ; `call_service` `destructive: true` pour tous les domaines ; `install_update`, `restart`, `set_automation` `destructive: true`.
- **UI** : retour d'état optimiste annulé si l'appel échoue ; scène `unknown` ≠ indisponible.
- **Tests** : `modules-homelab/home-assistant/test/home-assistant{,.integration}.test.js`, `connectors/websocket.test.js`, `modules-homelab/home-assistant/ui/home-assistant.test.tsx`.
