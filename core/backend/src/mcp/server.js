import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  ListToolsRequestSchema, CallToolRequestSchema, ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema, ReadResourceRequestSchema, McpError, ErrorCode,
} from '@modelcontextprotocol/sdk/types.js';
import { createToolRuntime, MAX_RESULT_CHARS } from './runtime.js';

const INSTRUCTIONS = [
  'Plateforme OlogicOS (Ordi-Logic) : chaque outil de module agit sur UNE instance configurée (équipement ou service).',
  'Commencez par ologicos_list_instances pour obtenir les instanceId, puis passez instanceId à chaque outil de module.',
  'Les outils ologicos_* sont en lecture seule. Les outils marqués destructifs modifient réellement l\'infrastructure.',
].join(' ');

const text = (v) => (typeof v === 'string' ? v : JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)));
const ok = (value) => {
  const t = text(value ?? null);
  if (t.length > MAX_RESULT_CHARS) return fail(`résultat trop volumineux (${t.length} caractères, max ${MAX_RESULT_CHARS})`);
  return { content: [{ type: 'text', text: t }], ...(value && typeof value === 'object' && !Array.isArray(value) ? { structuredContent: value } : {}) };
};
const fail = (message) => ({ isError: true, content: [{ type: 'text', text: String(message).slice(0, 500) }] });

/**
 * Construit un serveur MCP pour UN principal (clé) : il ne voit et n'appelle que ce que sa clé autorise.
 * Sans état : créé par requête HTTP. La table d'outils et le pipeline d'appel vivent dans `runtime.js`.
 */
export function createMcpServerFactory({ registry, service, repos, bus, config, log, runtime = createToolRuntime({ registry, service, repos, bus, config, log }) }) {
  return function createServer(principal) {
    const server = new Server({ name: 'ologicos-mcp-server', version: '0.1.0' }, { capabilities: { tools: {}, resources: {} }, instructions: INSTRUCTIONS });

    // ---------------- Outils ----------------
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: runtime.listTools(principal) }));

    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      const { name } = req.params;
      const r = await runtime.callTool(principal, name, req.params.arguments ?? {});
      if (!r.found) throw new McpError(ErrorCode.InvalidParams, `Outil inconnu : ${name}`);
      return r.isError ? fail(r.message) : ok(r.value);
    });

    // ---------------- Ressources ----------------
    const visibleRes = () => runtime.visibleResources(principal);

    server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
      resourceTemplates: visibleRes().map((r) => ({ uriTemplate: r.uriTemplate, name: r.name ?? r.uriTemplate, mimeType: 'application/json' })),
    }));

    server.setRequestHandler(ListResourcesRequestSchema, async () => {
      const out = [];
      for (const r of visibleRes().filter((x) => x.vars.length === 1)) { // gabarits réductibles à {instanceId}
        for (const inst of await service.list({ moduleId: r.moduleId })) {
          if (inst.enabled) out.push({ uri: r.uriTemplate.replace('{instanceId}', encodeURIComponent(inst.id)), name: `${r.name ?? r.uriTemplate} — ${inst.name}`, mimeType: 'application/json' });
        }
      }
      return { resources: out };
    });

    server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
      const uri = req.params.uri;
      for (const r of visibleRes()) {
        const m = r.regex.exec(uri);
        if (!m) continue;
        const params = Object.fromEntries(r.vars.map((v, i) => [v, decodeURIComponent(m[i + 1])]));
        const { instanceId, ...rest } = params;
        const instance = await runtime.instanceFor(principal, instanceId, r.moduleId);
        if (!instance || !instance.enabled) throw new McpError(ErrorCode.InvalidParams, `Instance introuvable : ${instanceId}`);
        try {
          const res = await runtime.invoke(r.entry, r.handler, rest, { instance, principal: { modules: principal.modules, readOnly: principal.readOnly === true, role: principal.role ?? null } });
          const body = typeof res === 'string' ? res : text(res);
          if (body.length > MAX_RESULT_CHARS) throw new Error('ressource trop volumineuse');
          return { contents: [{ uri, mimeType: typeof res === 'string' ? 'text/plain' : 'application/json', text: body }] };
        } catch (e) {
          log.error({ err: e.message, uri }, 'Ressource MCP en erreur');
          throw new McpError(ErrorCode.InternalError, String(e.message).slice(0, 300));
        }
      }
      throw new McpError(ErrorCode.InvalidParams, `Ressource inconnue : ${uri}`);
    });

    return server;
  };
}
