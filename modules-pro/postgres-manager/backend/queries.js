// Requêtes de catalogue. Compatibles PostgreSQL 13 → 17+ : uniquement des vues/colonnes présentes dès la 13
// (pas de pg_stat_io, query_id, pg_stat_checkpointer, pg_stat_database.session_*). Aucune valeur n'est concaténée : paramètres $n.
// Les nombres 64 bits sont castés en float8 (le pilote rend bigint/numeric en chaîne) ; les alias camelCase sont quotés.

export const SERVER = `
SELECT version() AS version,
       current_setting('server_version_num')::int AS "versionNum",
       current_database() AS "database",
       EXTRACT(EPOCH FROM (now() - pg_postmaster_start_time()))::float8 AS "uptimeSec",
       pg_is_in_recovery() AS "inRecovery",
       current_setting('max_connections')::int AS "maxConnections",
       current_setting('superuser_reserved_connections')::int AS "reserved"`;

export const CONNECTIONS = `
SELECT count(*)::int AS total,
       count(*) FILTER (WHERE state = 'active')::int AS active,
       count(*) FILTER (WHERE state = 'idle')::int AS idle,
       count(*) FILTER (WHERE state LIKE 'idle in transaction%')::int AS "idleInTx",
       count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS waiting,
       count(*) FILTER (WHERE state = 'active' AND now() - query_start > interval '5 seconds')::int AS "longRunning",
       count(*) FILTER (WHERE state LIKE 'idle in transaction%' AND now() - state_change > interval '60 seconds')::int AS "idleInTxLong"
FROM pg_stat_activity
WHERE backend_type = 'client backend'`;

/** Sessions détaillées (UI, MCP). Un rôle sans pg_read_all_stats voit « <insufficient privilege> » sur les sessions des autres. */
export const SESSIONS = `
SELECT a.pid, a.usename AS "user", a.datname AS "db", a.application_name AS app, a.client_addr::text AS host, a.state,
       a.wait_event_type AS "waitType", a.wait_event AS "waitEvent",
       (EXTRACT(EPOCH FROM (now() - a.query_start)) * 1000)::float8 AS "queryMs",
       (EXTRACT(EPOCH FROM (now() - a.state_change)) * 1000)::float8 AS "stateMs",
       (EXTRACT(EPOCH FROM (now() - a.xact_start)) * 1000)::float8 AS "xactMs",
       a.backend_start AS "backendStart",
       pg_blocking_pids(a.pid) AS "blockedBy",
       left(a.query, 4000) AS "sqlText"
FROM pg_stat_activity a
WHERE a.backend_type = 'client backend' AND a.pid <> pg_backend_pid()
ORDER BY a.query_start NULLS LAST
LIMIT 500`;

/** Sessions impliquées dans un blocage : bloquées (pg_blocking_pids non vide) et bloquantes. */
export const BLOCKING = `
SELECT a.pid, a.usename AS "user", a.datname AS "db", a.application_name AS app, a.client_addr::text AS host, a.state,
       a.wait_event_type AS "waitType",
       (SELECT l.locktype || ':' || l.mode FROM pg_locks l WHERE l.pid = a.pid AND NOT l.granted LIMIT 1) AS "lockWanted",
       (EXTRACT(EPOCH FROM (now() - a.query_start)) * 1000)::float8 AS "waitMs",
       (EXTRACT(EPOCH FROM (now() - a.xact_start)) * 1000)::float8 AS "xactMs",
       pg_blocking_pids(a.pid) AS "blockedBy",
       left(a.query, 4000) AS "sqlText"
FROM pg_stat_activity a
WHERE a.backend_type = 'client backend'
  AND (cardinality(pg_blocking_pids(a.pid)) > 0
       OR a.pid IN (SELECT unnest(pg_blocking_pids(b.pid)) FROM pg_stat_activity b WHERE b.backend_type = 'client backend'))
LIMIT 300`;

export const DATABASES = `
SELECT d.datname AS name,
       CASE WHEN has_database_privilege(d.oid, 'CONNECT') THEN pg_database_size(d.oid) END::float8 AS "sizeBytes",
       s.numbackends::int AS connections,
       s.xact_commit::float8 AS commits, s.xact_rollback::float8 AS rollbacks,
       s.blks_read::float8 AS "blksRead", s.blks_hit::float8 AS "blksHit",
       s.deadlocks::float8 AS deadlocks, s.temp_files::float8 AS "tempFiles", s.temp_bytes::float8 AS "tempBytes"
FROM pg_database d
LEFT JOIN pg_stat_database s ON s.datid = d.oid
WHERE NOT d.datistemplate AND d.datallowconn
ORDER BY 2 DESC NULLS LAST
LIMIT 100`;

/** Primaire : réplicas connectés. Le décalage est mesuré par rapport à la position d'écriture courante. */
export const REPLICAS = `
SELECT application_name AS name, client_addr::text AS addr, state, sync_state AS "syncState",
       pg_wal_lsn_diff(CASE WHEN pg_is_in_recovery() THEN pg_last_wal_replay_lsn() ELSE pg_current_wal_lsn() END, replay_lsn)::float8 AS "lagBytes",
       (EXTRACT(EPOCH FROM replay_lag) * 1000)::float8 AS "replayLagMs"
FROM pg_stat_replication
ORDER BY application_name
LIMIT 50`;

/** Standby : réception/rejeu WAL (fonctions stables 13 → 17, contrairement aux colonnes de pg_stat_wal_receiver). */
export const STANDBY = `
SELECT (SELECT status FROM pg_stat_wal_receiver LIMIT 1) AS "receiverStatus",
       pg_wal_lsn_diff(pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn())::float8 AS "lagBytes",
       (EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp())) * 1000)::float8 AS "replayDelayMs"`;

// ── Par base (pool dédié) ─────────────────────────────────────────────────────────────────────────
export const EXTENSIONS = `SELECT extname AS name, extversion AS version FROM pg_extension ORDER BY 1`;

const TABLE_COLS = `
SELECT s.schemaname AS "schema", s.relname AS "table",
       s.n_live_tup::float8 AS live, s.n_dead_tup::float8 AS dead,
       pg_total_relation_size(s.relid)::float8 AS "totalBytes", pg_relation_size(s.relid)::float8 AS "tableBytes",
       s.last_vacuum AS "lastVacuum", s.last_autovacuum AS "lastAutovacuum", s.last_analyze AS "lastAnalyze", s.last_autoanalyze AS "lastAutoanalyze"
FROM pg_stat_user_tables s`;
export const TABLES_BY_DEAD = `${TABLE_COLS} ORDER BY s.n_dead_tup DESC LIMIT 25`;
export const TABLES_BY_SIZE = `${TABLE_COLS} ORDER BY pg_total_relation_size(s.relid) DESC LIMIT 25`;

export const UNUSED_INDEXES = `
SELECT s.schemaname AS "schema", s.relname AS "table", s.indexrelname AS "index", pg_relation_size(s.indexrelid)::float8 AS bytes
FROM pg_stat_user_indexes s
JOIN pg_index i ON i.indexrelid = s.indexrelid
WHERE s.idx_scan = 0 AND NOT i.indisunique AND NOT i.indisprimary
ORDER BY pg_relation_size(s.indexrelid) DESC
LIMIT 25`;

// ── Explorateur ───────────────────────────────────────────────────────────────────────────────────
export const SCHEMAS = `
SELECT n.nspname AS name FROM pg_namespace n
WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
ORDER BY 1`;

export const RELATIONS = `
SELECT c.relname AS name,
       CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'matview' ELSE 'foreign' END AS kind,
       c.reltuples::float8 AS "estRows",
       CASE WHEN c.relkind IN ('r','m') THEN pg_total_relation_size(c.oid) END::float8 AS "totalBytes",
       CASE WHEN c.relkind IN ('r','m') THEN pg_relation_size(c.oid) END::float8 AS "tableBytes",
       CASE WHEN c.relkind IN ('r','m') THEN pg_indexes_size(c.oid) END::float8 AS "indexBytes"
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m','f')
ORDER BY c.relname LIMIT 1000`;

export const SCHEMA_INDEXES = `
SELECT i.indexname AS name, i.tablename AS "table", i.indexdef AS def FROM pg_indexes i WHERE i.schemaname = $1 ORDER BY 1 LIMIT 1000`;

export const SCHEMA_FUNCTIONS = `
SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args, l.lanname AS lang, p.prokind AS kind
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
WHERE n.nspname = $1 ORDER BY 1, 2 LIMIT 1000`;

/** Résout (schéma, nom) → relation existante ; l'existence est prouvée par le catalogue avant tout usage de l'identifiant. */
export const RESOLVE_RELATION = `
SELECT n.nspname AS "schema", c.relname AS name, c.relkind AS kind
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r','p','v','m','f')`;

const REL = `to_regclass(quote_ident($1) || '.' || quote_ident($2))`;
export const COLUMNS = `
SELECT a.attnum::int AS pos, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
       pg_get_expr(d.adbin, d.adrelid) AS "default"
FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE a.attrelid = ${REL} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`;
export const CONSTRAINTS = `
SELECT conname AS name, contype AS type, pg_get_constraintdef(oid) AS def
FROM pg_constraint WHERE conrelid = ${REL} AND contype IN ('p','f','u','c') ORDER BY contype, conname`;
export const TABLE_INDEXES = `
SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def, pg_relation_size(i.indexrelid)::float8 AS bytes,
       i.indisunique AS "unique", i.indisprimary AS "primary"
FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = ${REL} ORDER BY c.relname`;
export const TABLE_SIZES = `
SELECT pg_total_relation_size(${REL})::float8 AS "totalBytes", pg_relation_size(${REL})::float8 AS "tableBytes", pg_indexes_size(${REL})::float8 AS "indexBytes",
       (SELECT reltuples::float8 FROM pg_class WHERE oid = ${REL}) AS "estRows"`;

// ── Actions ───────────────────────────────────────────────────────────────────────────────────────
export const SESSION_TARGET = `
SELECT pid, backend_type AS "backendType", application_name AS app, usename AS "user", pid = pg_backend_pid() AS self
FROM pg_stat_activity WHERE pid = $1`;
export const CANCEL = `SELECT pg_cancel_backend($1) AS ok`;
export const TERMINATE = `SELECT pg_terminate_backend($1) AS ok`;

export const TEST_CONNECTION = `SELECT version() AS version, current_setting('server_version_num')::int AS "versionNum", current_database() AS "database",
  EXTRACT(EPOCH FROM (now() - pg_postmaster_start_time()))::float8 AS "uptimeSec", pg_is_in_recovery() AS "inRecovery"`;
export const LIST_DATABASES = `SELECT datname AS name FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY 1 LIMIT 200`;
