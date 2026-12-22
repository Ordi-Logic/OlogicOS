// Requêtes T-SQL (DMVs compatibles SQL Server 2016+). Toutes en lecture seule, aucune valeur variable concaténée :
// les valeurs passent par des paramètres typés (@nom). Les noms de colonnes de sortie sont stables (utilisés par collect.js).

export const SERVER = `
SELECT CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS edition,
       CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(64)) AS productVersion,
       CAST(SERVERPROPERTY('ProductLevel') AS nvarchar(64)) AS productLevel,
       CAST(SERVERPROPERTY('EngineEdition') AS int) AS engineEdition,
       CAST(@@VERSION AS nvarchar(512)) AS version,
       DATEDIFF(SECOND, si.sqlserver_start_time, SYSDATETIME()) AS uptimeSec,
       CAST(si.committed_target_kb / 1024 AS bigint) AS targetMb,
       CAST(si.committed_kb / 1024 AS bigint) AS committedMb,
       si.cpu_count AS cpuCount
FROM sys.dm_os_sys_info si`;

export const COUNTERS = `
SELECT RTRIM(counter_name) AS counter, CAST(cntr_value AS bigint) AS value
FROM sys.dm_os_performance_counters
WHERE (RTRIM(counter_name) = N'Page life expectancy' AND object_name LIKE N'%Buffer Manager%')
   OR (RTRIM(counter_name) = N'Database pages' AND object_name LIKE N'%Buffer Manager%')
   OR (RTRIM(counter_name) = N'Batch Requests/sec' AND object_name LIKE N'%SQL Statistics%')
   OR (RTRIM(counter_name) = N'User Connections' AND object_name LIKE N'%General Statistics%')`;

// Dernier échantillon du moniteur de planificateur : CPU SQL vs reste du système.
export const CPU = `
SELECT TOP (1)
       rec.value('(./Record/SchedulerMonitorEvent/SystemHealth/ProcessUtilization)[1]', 'int') AS sqlPct,
       rec.value('(./Record/SchedulerMonitorEvent/SystemHealth/SystemIdle)[1]', 'int') AS idlePct
FROM (SELECT CONVERT(xml, record) AS rec, [timestamp]
      FROM sys.dm_os_ring_buffers
      WHERE ring_buffer_type = N'RING_BUFFER_SCHEDULER_MONITOR' AND record LIKE N'%<SystemHealth>%') AS x
ORDER BY x.[timestamp] DESC`;

export const SESSIONS = `
SELECT COUNT(*) AS total,
       SUM(CASE WHEN status <> N'sleeping' THEN 1 ELSE 0 END) AS active
FROM sys.dm_exec_sessions
WHERE is_user_process = 1`;

// Sessions impliquées dans un blocage : bloquées ET bloqueurs (un bloqueur en tête peut dormir, sans requête).
export const BLOCKING = `
WITH b AS (SELECT session_id, blocking_session_id FROM sys.dm_exec_requests WHERE blocking_session_id <> 0)
SELECT s.session_id AS spid,
       ISNULL(r.blocking_session_id, 0) AS blockedBy,
       ISNULL(r.wait_type, wt.wait_type) AS waitType,
       ISNULL(wt.wait_duration_ms, ISNULL(r.wait_time, 0)) AS waitMs,
       LEFT(wt.resource_description, 200) AS resource,
       DB_NAME(s.database_id) AS db, s.login_name AS login, s.host_name AS host, s.program_name AS app,
       s.status, s.open_transaction_count AS openTran, r.command,
       LEFT(ISNULL(rt.text, ct.text), 2000) AS sqlText
FROM sys.dm_exec_sessions s
LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
LEFT JOIN sys.dm_exec_connections c ON c.session_id = s.session_id
OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) rt
OUTER APPLY sys.dm_exec_sql_text(c.most_recent_sql_handle) ct
OUTER APPLY (SELECT TOP (1) w.wait_duration_ms, w.wait_type, w.resource_description
             FROM sys.dm_os_waiting_tasks w
             WHERE w.session_id = s.session_id AND w.blocking_session_id IS NOT NULL
             ORDER BY w.wait_duration_ms DESC) wt
WHERE s.session_id IN (SELECT session_id FROM b UNION SELECT blocking_session_id FROM b)`;

export const DATABASES = `
SELECT d.database_id AS id, d.name, d.state_desc AS state, d.recovery_model_desc AS recovery,
       d.compatibility_level AS compat, d.is_read_only AS readOnly, d.create_date AS createdAt,
       DATEDIFF(HOUR, d.create_date, GETDATE()) AS ageHours
FROM sys.databases d
ORDER BY d.database_id`;

export const MASTER_FILES = `
SELECT database_id AS dbId, file_id AS fileId, name, type_desc AS type,
       CAST(size AS bigint) * 8 / 1024 AS sizeMb
FROM sys.master_files`;

// Exécuté DANS la base cible (pool dédié) : FILEPROPERTY n'est valable que dans la base courante.
export const FILE_USAGE = `
SELECT f.file_id AS fileId, f.name, f.type_desc AS type,
       CAST(f.size AS bigint) * 8 / 1024.0 AS sizeMb,
       CAST(FILEPROPERTY(f.name, 'SpaceUsed') AS bigint) * 8 / 1024.0 AS usedMb
FROM sys.database_files f`;

export const BACKUPS = `
WITH last AS (
  SELECT database_name AS db, type, backup_finish_date AS finishedAt,
         DATEDIFF(MINUTE, backup_finish_date, GETDATE()) AS ageMin,
         CAST(COALESCE(compressed_backup_size, backup_size) / 1048576.0 AS decimal(18,1)) AS sizeMb,
         ROW_NUMBER() OVER (PARTITION BY database_name, type ORDER BY backup_finish_date DESC) AS rn
  FROM msdb.dbo.backupset
  WHERE type IN ('D', 'I', 'L') AND backup_finish_date > DATEADD(DAY, -366, GETDATE())
)
SELECT db, type, finishedAt, ageMin, sizeMb FROM last WHERE rn = 1`;

export const AGENT_STATE = `
SELECT TOP (1) status_desc AS state FROM sys.dm_server_services WHERE servicename LIKE N'SQL Server Agent%'`;

export const JOBS = `
SELECT CAST(j.job_id AS nvarchar(36)) AS jobId, j.name, j.enabled,
       h.run_status AS lastStatus, h.run_duration AS lastDuration, LEFT(h.message, 500) AS lastMessage,
       msdb.dbo.agent_datetime(h.run_date, h.run_time) AS lastRun,
       CASE WHEN a.start_execution_date IS NOT NULL AND a.stop_execution_date IS NULL THEN 1 ELSE 0 END AS running
FROM msdb.dbo.sysjobs j
OUTER APPLY (SELECT TOP (1) run_status, run_duration, message, run_date, run_time
             FROM msdb.dbo.sysjobhistory WHERE job_id = j.job_id AND step_id = 0
             ORDER BY instance_id DESC) h
OUTER APPLY (SELECT TOP (1) start_execution_date, stop_execution_date
             FROM msdb.dbo.sysjobactivity
             WHERE job_id = j.job_id AND session_id = (SELECT MAX(session_id) FROM msdb.dbo.syssessions)
             ORDER BY start_execution_date DESC) a
ORDER BY j.name`;

export const JOB_HISTORY = `
SELECT TOP (50) h.instance_id AS id, h.step_id AS stepId, h.step_name AS stepName, h.run_status AS status,
       msdb.dbo.agent_datetime(h.run_date, h.run_time) AS runAt, h.run_duration AS duration, LEFT(h.message, 1000) AS message
FROM msdb.dbo.sysjobhistory h
WHERE h.job_id = @jobId
ORDER BY h.instance_id DESC`;

export const JOB_BY_ID = `SELECT j.name FROM msdb.dbo.sysjobs j WHERE j.job_id = @jobId`;

export const FAILED_JOBS = `
SELECT TOP (200) j.name AS jobName, h.step_id AS stepId, h.step_name AS stepName,
       msdb.dbo.agent_datetime(h.run_date, h.run_time) AS runAt, h.run_duration AS duration, LEFT(h.message, 1000) AS message
FROM msdb.dbo.sysjobhistory h
JOIN msdb.dbo.sysjobs j ON j.job_id = h.job_id
WHERE h.run_status = 0
  AND msdb.dbo.agent_datetime(h.run_date, h.run_time) >= DATEADD(HOUR, -@hours, GETDATE())
ORDER BY h.instance_id DESC`;

export const FRAGMENTATION = `
SELECT TOP (@limit) s.name AS [schema], o.name AS [table], i.name AS [index], i.type_desc AS type,
       MAX(ps.avg_fragmentation_in_percent) AS fragPct, SUM(ps.page_count) AS pages
FROM sys.dm_db_index_physical_stats(DB_ID(), NULL, NULL, NULL, 'LIMITED') ps
JOIN sys.indexes i ON i.object_id = ps.object_id AND i.index_id = ps.index_id
JOIN sys.objects o ON o.object_id = ps.object_id AND o.type IN ('U', 'V')
JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE ps.index_id > 0 AND ps.alloc_unit_type_desc = N'IN_ROW_DATA' AND i.is_disabled = 0 AND i.is_hypothetical = 0
  AND ps.page_count >= @minPages AND ps.avg_fragmentation_in_percent >= @minPct
GROUP BY s.name, o.name, i.name, i.type_desc
ORDER BY MAX(ps.avg_fragmentation_in_percent) DESC`;

export const MISSING_INDEXES = `
SELECT TOP (50) OBJECT_SCHEMA_NAME(d.object_id, d.database_id) AS [schema], OBJECT_NAME(d.object_id, d.database_id) AS [table],
       d.equality_columns AS equalityColumns, d.inequality_columns AS inequalityColumns, d.included_columns AS includedColumns,
       gs.user_seeks AS seeks, gs.user_scans AS scans, CAST(gs.avg_user_impact AS float) AS impactPct,
       CAST(gs.avg_total_user_cost * gs.avg_user_impact * (gs.user_seeks + gs.user_scans) AS float) AS improvement
FROM sys.dm_db_missing_index_details d
JOIN sys.dm_db_missing_index_groups g ON g.index_handle = d.index_handle
JOIN sys.dm_db_missing_index_group_stats gs ON gs.group_handle = g.index_group_handle
WHERE d.database_id = DB_ID()
ORDER BY improvement DESC`;

export const USER_SESSIONS = `
SELECT s.session_id AS spid, s.login_name AS login, s.host_name AS host, s.program_name AS app, DB_NAME(s.database_id) AS db,
       s.status, s.cpu_time AS cpuMs, s.reads, s.writes, s.open_transaction_count AS openTran,
       ISNULL(r.blocking_session_id, 0) AS blockedBy, r.wait_type AS waitType, r.total_elapsed_time AS elapsedMs, r.command,
       LEFT(t.text, 4000) AS sqlText
FROM sys.dm_exec_sessions s
LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
WHERE s.is_user_process = 1 AND s.session_id <> @@SPID
ORDER BY s.cpu_time DESC`;

// Prérequis du KILL : la session existe, est utilisateur, et n'appartient pas au compte de supervision.
export const KILL_PREFLIGHT = `
SELECT s.session_id AS spid, s.is_user_process AS isUser,
       CASE WHEN s.login_name = SUSER_SNAME() THEN 1 ELSE 0 END AS isSelf
FROM sys.dm_exec_sessions s WHERE s.session_id = @spid`;

export const DB_LOOKUP = `
SELECT name, state AS state, is_read_only AS readOnly, database_id AS id FROM sys.databases WHERE name = @name`;

export const ENGINE_EDITION = `SELECT CAST(SERVERPROPERTY('EngineEdition') AS int) AS engineEdition`;

// Résolution par catalogue : les noms renvoyés par QUOTENAME() (côté serveur) sont les seuls à être interpolés.
export const RESOLVE_INDEX = `
SELECT QUOTENAME(s.name) AS qSchema, QUOTENAME(o.name) AS qTable, QUOTENAME(i.name) AS qIndex, i.type AS indexType
FROM sys.indexes i
JOIN sys.objects o ON o.object_id = i.object_id
JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE s.name = @schema AND o.name = @table AND o.type IN ('U', 'V')
  AND i.index_id > 0 AND i.is_disabled = 0 AND i.is_hypothetical = 0
  AND (@index IS NULL OR i.name = @index)`;
