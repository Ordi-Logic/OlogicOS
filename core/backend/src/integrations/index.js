import { createIntegrationsRepo } from './repo.js';
import { createIntegrationsService } from './service.js';
import { createPool } from './pool.js';

export const CORE_PRINCIPAL = Object.freeze({ type: 'core', name: 'core-integrations', modules: ['*'], readOnly: false });

/**
 * Hub d'intégrations du cœur. `repo` injectable (tests : dépôt en mémoire).
 * deps : { rest, db, callTool(name, args) } — `callTool` sert au pont VoIP.ms (outil MCP interne, aucun import du module).
 */
export function createIntegrations({ db, repo, crypto, connectors, toolRuntime, bus, log, factories, poolOptions }) {
  const r = repo ?? createIntegrationsRepo(db);
  const pool = createPool({ log, ...poolOptions });
  const deps = {
    rest: connectors?.rest, db, log, factories,
    callTool: toolRuntime ? (name, args) => toolRuntime.callTool(CORE_PRINCIPAL, name, args) : null,
  };
  const service = createIntegrationsService({ repo: r, crypto, pool, deps, bus, log });
  return { service, repo: r, ready: () => r.ensureIndexes() };
}
