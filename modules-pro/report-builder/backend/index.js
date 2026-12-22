import { createRoutes } from './routes.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';

// ctx = { moduleId, router, connectors, db, events, scheduler, crypto, logger, getInstance } + mcp (mcp:invoke), metrics (metrics:read)
export async function register(ctx) {
  await createRoutes(ctx);
  return { jobs, mcp };
}
