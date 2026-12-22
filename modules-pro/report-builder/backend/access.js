// Modules de bases de données référencés par un modèle : sert aux contrôles d'accès (routes et MCP).
export const databaseModulesOf = (template) => [...new Set((template?.sections ?? []).filter((s) => s.type === 'database_query_report').map((s) => s.config.source.moduleId))];
