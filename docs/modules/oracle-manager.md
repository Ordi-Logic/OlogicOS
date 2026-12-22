# Module `oracle-manager` (édition Enterprise)

Supervision et source de données pour **Oracle Database** (12.1+). Multi-instance, délégable aux satellites/nœuds (`placement`), utilisable comme base attachée par custom-charts, report-builder et le Co-Pilote (`federation.database`).

## Connexion
Hôte, port (1521), **nom de service** (ou SID), compte, mot de passe chiffré, TLS (TCPS, certificat vérifié). Driver : `oracledb` en mode Thin (aucun client Oracle à installer). Mode lecture seule par défaut (`readOnlyMode`).

Compte de supervision recommandé :
```sql
CREATE USER ologicos_monitor IDENTIFIED BY "<mot de passe>";
GRANT CREATE SESSION, SELECT_CATALOG_ROLE TO ologicos_monitor;
```
Sans `SELECT_CATALOG_ROLE`, les sections correspondantes sont signalées « indisponibles » (jamais d'échec global). Pour une base multitenant, se connecter au service du PDB visé.

## Supervision
- Collecte toutes les `pollingIntervalSec` s : instance/base (`v$instance`, `v$database`), sessions (`v$session`, `v$resource_limit`), métriques 60 s (`v$sysmetric`), tablespaces (`dba_tablespace_usage_metrics`), chaînes de blocage.
- Alertes : `down`, `tablespace-full` (seuil `tablespaceWarnPct`), `blocking` (`blockWarnSec`), `sessions-high` (`sessionWarnPct` de `SESSIONS`), avec événements de retour à la normale.
- UI : vue d'ensemble, tablespaces, sessions et blocages (arrêt de session si lecture/écriture), SQL coûteux (`v$sqlarea`), console SQL.

## Outils MCP
`oracle_manager_get_instance_health`, `get_tablespaces`, `check_blocking_sessions`, `list_sessions`, `get_top_sql`, `run_readonly_select` (lecture seule, 50 lignes), `run_write_query` et `kill_session` (destructifs, refusés en lecture seule, validation humaine, audités). `report_extract` / `report_introspect` sont `internal` (report-builder, custom-charts).

## Sécurité
Lecture seule garantie par le moteur (`SET TRANSACTION READ ONLY`) en plus de l'analyse lexicale (`sql.js`). Limites : le PL/SQL en transaction autonome n'est pas borné → compte sans droit d'écriture ; RAC non géré (`v$`, pas `gv$`). Aucun secret dans les erreurs, événements ou audits.

## Déploiement Docker
Recette `deploy.docker` : `gvenzl/oracle-free:23-slim`, port 1521, service `FREEPDB1`, utilisateur `system`, mot de passe généré ; acceptation des conditions d'Oracle Database Free requise.

## Non couvert (v1)
Sauvegardes RMAN/Data Pump, maintenance, rapports intégrés, RAC, sonde d'empreinte TNS du network-scanner, dialecte Oracle du web-server (`<ol-data>`/API REST).
