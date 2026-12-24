import { forget } from './state.js';
import { createRoutes } from './routes.js';
import { registerLogStreams } from './logs.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';
import { createComposeDeployer } from './compose-deployer.js';
import { bindCtx } from './swarm-ctx.js';

// ctx = { moduleId, router, connectors (docker), db, events, scheduler, crypto, logger, getInstance, realtime }
export async function register(ctx) {
  bindCtx(ctx);
  await createRoutes(ctx);
  registerLogStreams(ctx);
  return { jobs, mcp, onInstanceRemoved: forget, composeDeployer: createComposeDeployer(ctx) };
}
