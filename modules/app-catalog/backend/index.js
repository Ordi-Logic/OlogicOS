import { createStore } from './store.js';
import { createCatalog } from './catalog.js';
import { createService } from './service.js';
import { createRoutes } from './routes.js';
import { createMcp } from './mcp.js';

export async function register(ctx) {
  const { deployments } = ctx;
  if (!deployments) throw new Error('Moteur de déploiement indisponible sur cette installation');
  const store = createStore(ctx);
  const catalog = createCatalog({ deployments, store });
  const service = createService({ ctx, deployments, catalog, store });
  await store.recover().catch((e) => ctx.logger.warn({ err: e.message }, 'Historique des déploiements non relu'));
  await createRoutes(ctx, { catalog, service, store });
  return { mcp: createMcp(ctx, { catalog, service }) };
}
