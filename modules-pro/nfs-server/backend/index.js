import { createRoutes } from './routes.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';
import { runtime } from './state.js';

// ctx = { moduleId, router, db, events, storage, listeners, users, instances, getInstance, getInstanceAlertThreshold, logger, … }
export async function register(ctx) {
  runtime.init(ctx);
  await createRoutes(ctx, runtime);
  return {
    jobs, mcp,
    onInstanceDisabled: (id) => runtime.release(id),
    onInstanceRemoved: (id) => runtime.release(id, { forget: true }),
  };
}
