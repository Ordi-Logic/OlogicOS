import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpAuthenticator, generateApiKey, isStrongRootKey } from './auth.js';
import { createMcpServerFactory } from './server.js';

const rpcError = (code, message) => ({ jsonrpc: '2.0', error: { code, message }, id: null });
const MODULE_ID = /^[a-z][a-z0-9-]{1,31}$/;

/**
 * Endpoint MCP (Streamable HTTP, sans session, réponses JSON) + gestion des clés API.
 * /mcp n'est PAS protégé par le JWT des utilisateurs : il l'est par clé API Bearer.
 * /api/mcp-keys (JWT, administrateur) gère ces clés.
 */
export async function mcpRoutes(app, { registry, service, repos, bus, config, runtime }) {
  const authenticate = createMcpAuthenticator({ rootKey: config.mcpApiKey, apiKeysRepo: repos.apiKeys });
  if (config.mcpApiKey && !isStrongRootKey(config.mcpApiKey)) app.log.warn('MCP_API_KEY trop faible (24 caractères minimum) : clé racine désactivée');
  const createServer = createMcpServerFactory({ registry, service, repos, bus, config, log: app.log, runtime });
  const allowedOrigins = new Set(config.mcpAllowedOrigins);

  // Les clients MCP (non-navigateurs) n'envoient pas d'Origin ; s'il y en a un, il doit être autorisé
  // (protection contre le DNS rebinding : une page web ne peut pas piloter /mcp depuis le poste de l'utilisateur).
  const originOk = (req) => !req.headers.origin || allowedOrigins.has(req.headers.origin);

  app.post('/mcp', { config: { rateLimit: { max: config.mcpRateLimit, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!originOk(req)) return reply.code(403).send(rpcError(-32000, 'Origin non autorisée'));
    const principal = await authenticate(req.headers.authorization);
    if (!principal) return reply.code(401).header('www-authenticate', 'Bearer realm="ologicos-mcp"').send(rpcError(-32001, 'Clé API absente ou invalide'));

    const server = createServer(principal);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (e) {
      app.log.error({ err: e.message }, 'Erreur /mcp');
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' });
        reply.raw.end(JSON.stringify(rpcError(-32603, 'Erreur interne')));
      }
    }
  });

  // Mode sans session : pas de flux SSE serveur→client, pas de session à clore.
  for (const method of ['GET', 'DELETE']) {
    app.route({ method, url: '/mcp', handler: async (_req, reply) => reply.code(405).header('allow', 'POST').send(rpcError(-32000, 'Méthode non autorisée (mode sans session)')) });
  }

  // ---------- Gestion des clés (JWT, administrateur) ----------
  if (repos.apiKeys) {
    const admin = { preHandler: app.requireRole('admin') };
    const view = (k) => ({ id: String(k._id), name: k.name, prefix: k.prefix, modules: k.modules, readOnly: k.readOnly, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt ?? null, revokedAt: k.revokedAt ?? null });

    app.get('/api/mcp-keys', admin, async () => (await repos.apiKeys.list()).map(view));

    app.post('/api/mcp-keys', {
      ...admin,
      schema: { body: { type: 'object', required: ['name'], additionalProperties: false, properties: {
        name: { type: 'string', minLength: 1, maxLength: 60 },
        modules: { type: 'array', maxItems: 50, items: { type: 'string' } },
        readOnly: { type: 'boolean' },
      } } },
    }, async (req, reply) => {
      const modules = req.body.modules?.length ? [...new Set(req.body.modules)] : ['*'];
      if (!modules.every((m) => m === '*' || (MODULE_ID.test(m) && registry.has(m)))) return reply.code(400).send({ error: 'bad_request', message: 'modules : "*" ou identifiants de modules existants' });
      const { key, prefix, keyHash } = generateApiKey();
      const row = await repos.apiKeys.insert({
        name: req.body.name.trim(), keyHash, prefix, modules, readOnly: req.body.readOnly ?? true, // lecture seule par défaut
        createdBy: String(req.currentUser._id), createdAt: new Date(), lastUsedAt: null, revokedAt: null,
      });
      return reply.code(201).send({ ...view(row), key }); // la clé n'est montrée qu'ici
    });

    app.delete('/api/mcp-keys/:id', { ...admin, schema: { params: { type: 'object', properties: { id: { type: 'string', maxLength: 40 } } } } }, async (req, reply) => {
      const row = await repos.apiKeys.revoke(req.params.id);
      return row ? { ok: true } : reply.code(404).send({ error: 'not_found' });
    });
  }
}
