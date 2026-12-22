// Catalogue de requêtes MySQL / MariaDB. Colonnes toujours aliasées (information_schema renvoie des noms en MAJUSCULES sous MySQL 8).
// Compatible MySQL 8.0 → 9.x et MariaDB 10.5 → 11.x ; les écarts de moteur sont isolés dans des fonctions `…(flavor)`.
import { SYSTEM_DBS } from './validate.js';

const SYS = SYSTEM_DBS.map((d) => `'${d}'`).join(',');

export const SERVER = 'SELECT VERSION() AS version, @@version_comment AS flavor, @@hostname AS hostname, @@read_only AS readOnly';
export const TEST_CONNECTION = `${SERVER}`;
export const UPTIME = "SHOW GLOBAL STATUS LIKE 'Uptime'";
export const SCHEMA_NAMES = `SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME NOT IN (${SYS}) ORDER BY SCHEMA_NAME`;

const STATUS_VARS = [
  'Threads_connected', 'Threads_running', 'Aborted_connects', 'Aborted_clients', 'Queries', 'Questions', 'Slow_queries', 'Uptime',
  'Innodb_buffer_pool_read_requests', 'Innodb_buffer_pool_reads', 'Innodb_buffer_pool_pages_total', 'Innodb_buffer_pool_pages_free',
  'Bytes_received', 'Bytes_sent', 'Max_used_connections',
  'wsrep_cluster_size', 'wsrep_local_state_comment', 'wsrep_ready', 'wsrep_cluster_status', 'wsrep_connected',
];
const VARIABLES = ['max_connections', 'innodb_buffer_pool_size', 'read_only', 'long_query_time', 'slow_query_log', 'innodb_page_size'];
const inList = (xs) => xs.map((x) => `'${x}'`).join(',');
export const STATUS = `SHOW GLOBAL STATUS WHERE Variable_name IN (${inList(STATUS_VARS)})`;
export const VARIABLES_Q = `SHOW GLOBAL VARIABLES WHERE Variable_name IN (${inList(VARIABLES)})`;

/** Inventaire des bases utilisateur. Le commentaire SET_VAR force des statistiques fraîches sous MySQL 8 (cache 24 h) ; MariaDB l'ignore. */
export const DATABASES = `SELECT /*+ SET_VAR(information_schema_stats_expiry=0) */
  s.SCHEMA_NAME AS name, s.DEFAULT_CHARACTER_SET_NAME AS charset, COUNT(t.TABLE_NAME) AS tables,
  COALESCE(SUM(t.DATA_LENGTH), 0) AS dataBytes, COALESCE(SUM(t.INDEX_LENGTH), 0) AS indexBytes, COALESCE(SUM(t.DATA_FREE), 0) AS freeBytes,
  GROUP_CONCAT(DISTINCT t.ENGINE ORDER BY t.ENGINE SEPARATOR ',') AS engines
FROM information_schema.SCHEMATA s
LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME AND t.TABLE_TYPE = 'BASE TABLE'
WHERE s.SCHEMA_NAME NOT IN (${SYS})
GROUP BY s.SCHEMA_NAME, s.DEFAULT_CHARACTER_SET_NAME
ORDER BY COALESCE(SUM(t.DATA_LENGTH), 0) + COALESCE(SUM(t.INDEX_LENGTH), 0) DESC`;

const TABLE_COLS = `t.TABLE_SCHEMA AS db, t.TABLE_NAME AS name, t.ENGINE AS engine, t.TABLE_ROWS AS tableRows,
  t.DATA_LENGTH AS dataBytes, t.INDEX_LENGTH AS indexBytes, t.DATA_FREE AS freeBytes`;
const TABLE_FROM = `FROM information_schema.TABLES t WHERE t.TABLE_TYPE = 'BASE TABLE' AND t.TABLE_SCHEMA NOT IN (${SYS})`;
export const TABLES_BY_SIZE = `SELECT /*+ SET_VAR(information_schema_stats_expiry=0) */ ${TABLE_COLS} ${TABLE_FROM} ORDER BY (t.DATA_LENGTH + t.INDEX_LENGTH) DESC LIMIT 25`;
export const TABLES_BY_FREE = `SELECT /*+ SET_VAR(information_schema_stats_expiry=0) */ ${TABLE_COLS} ${TABLE_FROM} AND t.DATA_FREE > 0 ORDER BY t.DATA_FREE DESC LIMIT 25`;

export const PROCESSLIST = `SELECT ID AS id, USER AS user, HOST AS host, DB AS db, COMMAND AS command, TIME AS time, STATE AS state, INFO AS info
FROM information_schema.PROCESSLIST ORDER BY TIME DESC LIMIT 500`;

export const TRX = `SELECT trx_id AS trxId, trx_state AS state, trx_mysql_thread_id AS threadId,
  TIMESTAMPDIFF(SECOND, trx_started, NOW()) AS xactSec,
  IF(trx_wait_started IS NULL, NULL, TIMESTAMPDIFF(SECOND, trx_wait_started, NOW())) AS waitSec,
  trx_rows_locked AS rowsLocked, trx_rows_modified AS rowsModified, trx_query AS info
FROM information_schema.INNODB_TRX LIMIT 500`;

/** Paires (en attente → bloquant) d'identifiants de TRANSACTION InnoDB. */
export const lockWaits = (flavor) => (flavor === 'mariadb'
  ? 'SELECT requesting_trx_id AS requesting, blocking_trx_id AS blocking FROM information_schema.INNODB_LOCK_WAITS LIMIT 1000'
  : 'SELECT REQUESTING_ENGINE_TRANSACTION_ID AS requesting, BLOCKING_ENGINE_TRANSACTION_ID AS blocking FROM performance_schema.data_lock_waits LIMIT 1000');

export const replicaStatus = (preferNew) => (preferNew ? 'SHOW REPLICA STATUS' : 'SHOW SLAVE STATUS');
export const replicaStatusFallback = (preferNew) => (preferNew ? 'SHOW SLAVE STATUS' : 'SHOW REPLICA STATUS');

// ── Explorateur (valeurs paramétrées `?`) ──────────────────────────────────────────────────────────
export const RESOLVE_TABLE = 'SELECT TABLE_SCHEMA AS db, TABLE_NAME AS name, TABLE_TYPE AS type, ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?';
export const RESOLVE_DB = 'SELECT SCHEMA_NAME AS name, DEFAULT_CHARACTER_SET_NAME AS charset FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?';
export const OBJECTS_TABLES = `SELECT /*+ SET_VAR(information_schema_stats_expiry=0) */ TABLE_NAME AS name, TABLE_TYPE AS type, ENGINE AS engine, TABLE_ROWS AS tableRows,
  DATA_LENGTH AS dataBytes, INDEX_LENGTH AS indexBytes, DATA_FREE AS freeBytes
FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME LIMIT 2000`;
export const OBJECTS_ROUTINES = 'SELECT ROUTINE_NAME AS name, ROUTINE_TYPE AS type FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_NAME LIMIT 1000';
export const COLUMNS = `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS defaultValue, COLUMN_KEY AS columnKey, EXTRA AS extra
FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION LIMIT 1000`;
export const INDEXES = `SELECT INDEX_NAME AS name, NON_UNIQUE AS nonUnique, SEQ_IN_INDEX AS seq, COLUMN_NAME AS col, INDEX_TYPE AS type
FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY INDEX_NAME = 'PRIMARY' DESC, INDEX_NAME, SEQ_IN_INDEX LIMIT 1000`;
export const FOREIGN_KEYS = `SELECT k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS col, k.REFERENCED_TABLE_SCHEMA AS refDb, k.REFERENCED_TABLE_NAME AS refTable,
  k.REFERENCED_COLUMN_NAME AS refCol, r.UPDATE_RULE AS onUpdate, r.DELETE_RULE AS onDelete
FROM information_schema.KEY_COLUMN_USAGE k
LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION LIMIT 500`;
export const PROCESS_BY_ID = 'SELECT ID AS id, USER AS user, COMMAND AS command, TIME AS time FROM information_schema.PROCESSLIST WHERE ID = ?';
