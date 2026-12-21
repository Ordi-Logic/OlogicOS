import { createRoutes } from './routes.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';
import { forget } from './state.js';

export async function register(ctx) {
  await createRoutes(ctx);
  return { jobs, mcp, onInstanceRemoved: forget };
}
