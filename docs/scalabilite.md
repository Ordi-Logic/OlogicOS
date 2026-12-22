# Scalabilité & résistance à la charge

Objectif : rester fluide avec 50 à 250+ instances actives. Tout est réglable à chaud (Paramètres système → *Performance & Scalabilité*) ou par variables d'environnement.

## Planificateur (`core/backend/src/events/scheduler.js`, `limiter.js`)
- **Étalement déterministe** : le premier armement d'un job est décalé de `hash(instanceId:jobId) mod min(intervalle, JITTER_MAX_MS)` (FNV-1a, stable d'un redémarrage à l'autre). Chaque cycle nominal reçoit en plus ±5 % de jitter (désactivé si `JITTER_MAX_MS=0`).
- **Concurrence bornée** : `MAX_CONCURRENT_JOBS` (défaut 12) en global, 1 job par hôte, et des plafonds par protocole (`PROTOCOL_LIMITS`, réglables à chaud dans Paramètres système → Performance) : ssh/telnet 4, snmp 6, db (pg, mysql, mssql, mongo) 6, http (rest, websocket, docker) 8. Le protocole est déduit de `connectors` dans `module.json` (le plus contraint l'emporte). Ordre d'acquisition fixe hôte → protocole → global (pas d'interblocage).
- **Anti-chevauchement** : un tick de timer pendant une collecte en cours est ignoré et compté (`skippedCycles`) ; la collecte en cours réarme elle-même.
- **Timeout dur** par job (`JOB_TIMEOUT_MS`), `AbortSignal` transmis au handler. L'attente en file n'est jamais comptée.
- **Circuit breaker** : après `BREAKER_FAILURES` échecs consécutifs (exception ou résultat `down`), paliers `BREAKER_BACKOFF_MS` (défaut 60 s → 2 min → 5 min, le dernier se répète, jamais plus rapide que l'intervalle). États exposés : `closed`, `open`, `half-open`.

## Connexions
Pools bornés : REST (undici, keep-alive, 50 connexions/origine), PostgreSQL 3, MySQL 3, SQL Server 4, MongoDB 5, SSH poolé. Chaque pool se ferme après inactivité (`idleMs`) et à l'arrêt du serveur. Le transport Docker passe par des canaux SSH `dial-stdio` : keep-alive désactivé, 20 sockets max.

## Écritures MongoDB par lots
Les `insertOne` sur une collection déclarée dans `collections` de `module.json` sont regroupés (`module-loader/write-buffer.js`) : `insertMany` non ordonné toutes les 2 s ou à 50 documents, flush final à l'arrêt. Toute lecture ou modification de la même collection par le module vide d'abord le tampon (pas de lecture périmée) ; `insertOne` renvoie un `insertedId` immédiatement. Une erreur de flush est journalisée sans contenu. Les collections non déclarées restent synchrones. Index `{instanceId:1, ts:-1}` et TTL (`ttlDays`, défaut `METRICS_TTL_DAYS`) créés pour chaque collection déclarée (`module-loader/indexes.js`).

## Diffusion temps réel
Les événements `info` non persistés d'un module sont envoyés en `metrics.batch` `{ ts, items[] }` toutes les `METRICS_BATCH_MS` (500 ms, 0 = désactivé), uniquement aux salles `module:<id>` et `module:<id>:instance:<id>` (un abonné d'instance seule ne reçoit que ses items, sans doublon). Les événements `warning`+ et `persist` partent immédiatement (`event`). Le SDK frontend redistribue les lots un par un : les modules UI ne changent pas.

## Performance & simulateur (admin)
- `GET /api/system/performance` et outil MCP `core_get_performance` (`readOnly`) : lag de la boucle d'événements (p50/p99/max), heap/RSS, CPU, historique 5 min, instances actives, workers `x/max`, file, breakers, protocoles, durée moyenne par module. Aucun secret, IP ou URL.
- Simulateur : `POST /api/system/performance/simulate` `{ instances (10–500), durationSec (10–120, défaut 60), intervalSec (5–120, défaut 30) }`, `GET …/simulation`, `DELETE …/simulate`. Instances **virtuelles en mémoire** (jamais dans `module_instances`), passent par le vrai limiteur, le bus et le tampon d'écriture (`system_loadsim`, TTL 1 h, purgée à la fin) ; ~10 % de cibles injoignables avec circuit breaker. Un seul test à la fois, audité (`system.loadsim.start|stop`), abandon automatique si le lag p99 dépasse 500 ms pendant 5 s. Verdict : `ok` (p99 < 100 ms), `degraded`, `overload`.

## Vérifier la charge
- `npm run bench:scheduler -- 250 30 10` (instances, durée en s, intervalle en s ; `--no-stagger` pour comparer) : 250 jobs factices dans le vrai scheduler, sans MongoDB. Exemple mesuré sur 250 instances à 10 s : pic de **37 collectes/s avec étalement contre 137/s sans**, concurrence plafonnée par protocole, lag p99 ≈ 11 ms.
- Intégration MongoDB réelle (tampon d'écriture, simulateur, TTL) : `TEST_MONGO_URI=mongodb://hôte:27017 node --test src/mongo-real.test.js` dans `core/backend` (base jetable `ologicos_test_<aléa>`).
- E2E : `npx playwright test -c playwright.poc.config.ts e2e/performance.spec.ts` dans `core/frontend`.

## Chargement paresseux des pilotes (mémoire / démarrage)
Les pilotes npm lourds (connecteurs mutualisés : `ssh2`, `net-snmp`, `mssql`, `pg`+`pg-cursor`, `mysql2`, `oracledb`, `dockerode` ; cœur : `ldapts` dans `auth/external/ldap.js`, `ssh2` dans `ssh-server/index.js`) ne sont **pas** évalués au démarrage : `connectors/lazy.js` (`lazyDriver` async mémoïsé, `lazyRequire` synchrone pour `docker.client()`) les charge à la première utilisation réelle (job, route ou outil MCP d'une instance active). Les routes et outils MCP des modules restent enregistrés au boot (les modules n'importent aucun pilote). Un paquet absent donne un `ConnectorError('DRIVER')` générique. Règle : ne jamais importer un pilote en statique dans le code de production. Test : `connectors/lazy.test.js`.

## Limites connues
- Les connexions poolées (SSH, pg, mysql, mssql, mongo) d'une instance supprimée ou désactivée se ferment à l'expiration de leur délai d'inactivité (`idleMs`), pas immédiatement : la clé de cible est construite par chaque module, le cœur ne peut pas la déduire de façon générique.
