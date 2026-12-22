import { forgetInstance, forgetSession } from './state.js';
import { createRoutes } from './routes.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';

export async function register(ctx) {
  await createRoutes(ctx);
  return { jobs, mcp, onInstanceDisabled: forgetSession, onInstanceRemoved: forgetInstance };
}
