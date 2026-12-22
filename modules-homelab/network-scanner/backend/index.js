import { forget } from './state.js';
import { createRoutes } from './routes.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';
import { loadPersisted } from './oui.js';

export async function register(ctx) {
  await createRoutes(ctx);
  void loadPersisted(ctx); // base des fabricants mise à jour depuis l'interface (sinon base embarquée)
  return { jobs, mcp, onInstanceRemoved: forget };
}
