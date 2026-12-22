import { createRoutes } from './routes.js';
import * as jobs from './jobs.js';
import * as mcp from './mcp.js';
import { runtime } from './state.js';

// ctx = { moduleId, router, db, events, crypto, storage, listeners, getInstance, getInstanceAlertThreshold, … }
export async function register(ctx) {
  runtime.init(ctx);
  await createRoutes(ctx, runtime);
  return {
    jobs, mcp,
    // Désactivation / suppression : on libère les ports tout de suite (le job n'est plus planifié à ce moment-là).
    onInstanceDisabled: (id) => runtime.release(id),
    onInstanceRemoved: (id) => runtime.release(id, { forget: true }),
  };
}
