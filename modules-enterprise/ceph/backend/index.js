import { forget } from './state.js';
import { createRoutes } from './routes.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';

// ctx = { moduleId, router, connectors, db, events, scheduler, crypto, logger, getInstance }
export async function register(ctx) {
  await createRoutes(ctx);
  return { jobs, mcp, onInstanceRemoved: forget, onInstanceDisabled: forget };
}
