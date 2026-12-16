import { forget } from './state.js';
import { createRoutes } from './routes.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';
import { ensureIndexes } from './store.js';

export async function register(ctx) {
  await ensureIndexes(ctx);
  await createRoutes(ctx);
  return { jobs, mcp, onInstanceRemoved: forget };
}
