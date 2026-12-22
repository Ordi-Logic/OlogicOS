import { forget } from './state.js';
import { createRoutes } from './routes.js';
import { seedModels } from './models.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';

export async function register(ctx) {
  await seedModels(ctx);
  await createRoutes(ctx);
  return { jobs, mcp, onInstanceRemoved: forget };
}
