import { createRoutes } from './routes.js';
import * as mcp from './mcp.js';

export async function register(ctx) {
  await createRoutes(ctx);
  return { mcp };
}
