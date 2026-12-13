import { createRoutes } from './routes.js';
import { createApprovals } from './approvals.js';
import { createRuns } from './runs.js';
import { ensureIndexes, recoverAfterRestart } from './store.js';
import * as mcp from './mcp.js';

// ctx = { moduleId, router, connectors, db, events, scheduler, crypto, logger, getInstance, mcp, realtime }
export async function register(ctx) {
  await ensureIndexes(ctx);
  await recoverAfterRestart(ctx);
  const approvals = createApprovals(ctx);
  const runs = createRuns(ctx, approvals);
  await createRoutes(ctx, { approvals, runs });
  return { jobs: {}, mcp };
}
