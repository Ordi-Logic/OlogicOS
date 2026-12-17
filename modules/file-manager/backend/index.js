import { createRoutes } from './routes.js';
import { createMcp } from './mcp.js';
import { createTransfers } from './transfers.js';

export async function register(ctx) {
  const transfers = createTransfers(ctx);
  await transfers.init();
  await createRoutes(ctx, transfers);
  return { mcp: createMcp(transfers) };
}
