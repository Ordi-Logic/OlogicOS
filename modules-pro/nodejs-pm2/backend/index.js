import { createRoutes } from './routes.js';
import { forget } from './status.js';
import { forgetOperations } from './ops.js';
import { exposures } from './expose.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';
import { forgetSetup } from './setup.js';

// ctx = { moduleId, router, connectors (ssh, docker), federation, dockerHosts, db, events, logger, getInstance }
export async function register(ctx) {
  await createRoutes(ctx);
  return { jobs, mcp, exposures: (instance) => exposures(ctx, instance), onInstanceRemoved: (id) => { forget(id); forgetOperations(id); forgetSetup(id); } };
}
