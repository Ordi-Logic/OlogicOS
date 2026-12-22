import { createStore } from './state.js';
import { createEngine } from './engine.js';
import { createRoutes } from './routes.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';

export async function register(ctx) {
  const store = createStore(ctx);
  const engine = createEngine(ctx, store);
  ctx.store = store; ctx.engine = engine; // repris par les handlers (le cœur copie ctx dans jobs/MCP)
  await createRoutes(ctx, { engine, store });
  return { jobs, mcp };
}
