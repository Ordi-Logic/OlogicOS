import { createRoutes } from './routes.js';
import { createApprovals } from './approvals.js';
import { createRuns } from './runs.js';
import { createQuestions } from './questions.js';
import { createFollowups } from './followups.js';
import { ensureIndexes, recoverAfterRestart } from './store.js';
import * as mcp from './mcp.js';

// ctx = { moduleId, router, connectors, db, events, scheduler, crypto, logger, getInstance, mcp, realtime }
export async function register(ctx) {
  await ensureIndexes(ctx);
  await recoverAfterRestart(ctx);
  const approvals = createApprovals(ctx);
  const questions = createQuestions();
  let followups = null;
  const runs = createRuns(ctx, approvals, questions, () => followups);
  if (ctx.users) {
    followups = createFollowups(ctx, { runs });
    await followups.start();
  }
  await createRoutes(ctx, { approvals, questions, followups, runs });
  return { jobs: {}, mcp };
}
