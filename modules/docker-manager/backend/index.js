import { forget } from './state.js';
import { createRoutes } from './routes.js';
import { registerLogStreams } from './logs.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';

// ctx = { moduleId, router, connectors (docker), db, events, scheduler, crypto, logger, getInstance, realtime }
export async function register(ctx) {
  await createRoutes(ctx);
  registerLogStreams(ctx);
  return { jobs, mcp, onInstanceRemoved: forget };
}
