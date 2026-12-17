import { createRoutes } from './routes.js';
import { createMcp } from './mcp.js';

export async function register(ctx) {
  await createRoutes(ctx);
  return { mcp: createMcp() };
}
