import { createRoutes } from './routes.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';
import { startProbes } from './probes.js';

// ctx = { moduleId, router, connectors, db, events, … } + metrics (metrics:read), catalog (catalog:read)
export async function register(ctx) {
  await createRoutes(ctx);
  startProbes(ctx).catch(() => {}); // best-effort : sans Mongo, les sondes restent inactives
  return { jobs, mcp };
}
