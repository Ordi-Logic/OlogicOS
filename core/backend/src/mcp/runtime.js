import Ajv from 'ajv';
import { canAccessModule } from './auth.js';

export const MAX_RESULT_CHARS = 1_000_000;

const coreTool = (name, description, properties, required = []) => ({
  name, description, readOnly: true,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
});

export const CORE_TOOLS = [
  coreTool('ologicos_list_modules', 'Liste les modules installés, leur état et leurs outils.', {}),
  coreTool('ologicos_list_instances', 'Liste les instances configurées (id, module, nom, état). Filtrable par module.', { moduleId: { type: 'string' } }),
  coreTool('ologicos_get_instance_status', 'État détaillé d\'une instance : statut, jobs planifiés et derniers événements.', { instanceId: { type: 'string' } }, ['instanceId']),
  coreTool('core_get_scheduler_health', 'Santé du planificateur : file d\'attente, durée moyenne par module/instance, instances en circuit breaker (backoff), connexions actives des pools REST/SSH/SNMP. Sert à identifier quel module ralentit le système.', {}),
  coreTool('ologicos_get_recent_events', 'Derniers événements du journal (alertes, pannes, récupérations).', {
    moduleId: { type: 'string' }, instanceId: { type: 'string' },
    severity: { type: 'string', description: 'liste séparée par des virgules : warning,error,critical' },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
  }),
];

/** Convertit "mod://{instanceId}/x/{name}" en { regex, vars }. */
function compileTemplate(tpl) {
  const vars = [];
  const src = tpl.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_, n) => { vars.push(n); return '([^/?#]+)'; });
  return { regex: new RegExp(`^${src}$`), vars };
}

/**
 * Registre d'outils MCP partagé : utilisé par le serveur `/mcp` ET par `ctx.mcp` (modules autorisés).
 * Un « principal » `{ type, name, modules: ['*'] | ids, readOnly }` borne ce qui est visible et appelable.
 * Résultat d'un appel : `{ found, isError, value | message, durationMs }` (jamais d'exception).
 */
export function createToolRuntime({ registry, service, repos, bus, config, log, getHealth = null }) {
  const ajv = new Ajv({ allErrors: true, strict: false, useDefaults: true });
  const validators = new Map(); // nom d'outil → fonction de validation
  let table = null;

  /** Table des outils/ressources des modules chargés (calculée une fois, le registre ne change pas à chaud). */
  function build() {
    const tools = new Map();
    const resources = [];
    for (const entry of registry.values()) {
      if (entry.status !== 'loaded') continue;
      for (const t of entry.manifest.mcp?.tools ?? []) {
        const base = t.inputSchema ?? { type: 'object', properties: {} };
        const inputSchema = {
          ...base, type: 'object',
          properties: { ...(base.properties ?? {}), instanceId: { type: 'string', description: 'Identifiant de l\'instance cible (voir ologicos_list_instances)' } },
          required: ['instanceId', ...(base.required ?? []).filter((r) => r !== 'instanceId')],
        };
        const readOnly = t.readOnly === true;
        tools.set(t.name, {
          moduleId: entry.moduleId, entry, handler: t.handler, readOnly, destructive: t.destructive === true,
          def: { name: t.name, description: t.description, inputSchema, annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly && t.destructive === true, openWorldHint: true } },
        });
        validators.set(t.name, ajv.compile(inputSchema));
      }
      for (const r of entry.manifest.mcp?.resources ?? []) resources.push({ moduleId: entry.moduleId, entry, ...r, ...compileTemplate(r.uriTemplate) });
    }
    return { tools, resources };
  }
  const T = () => (table ??= build());

  const visible = (principal, t) => canAccessModule(principal, t.moduleId) && (!principal.readOnly || t.readOnly);
  const audit = (principal, type, severity, e, payload) => bus.emit({ type, severity, persist: true, moduleId: e.moduleId ?? null, instanceId: e.instanceId ?? null, payload: { key: principal.name, ...payload } });
  const res = (value) => ({ found: true, isError: false, value });
  const err = (message) => ({ found: true, isError: true, message: String(message).slice(0, 500) });

  async function instanceFor(principal, instanceId, moduleId) {
    let inst;
    try { inst = await service.getDecrypted(instanceId, moduleId); } catch { return null; }
    if (!canAccessModule(principal, inst.moduleId)) return null;
    return inst;
  }

  // Vue publique (secrets masqués, rien de déchiffré) pour les outils du cœur.
  async function publicInstanceFor(principal, instanceId) {
    let inst;
    try { inst = await service.get(instanceId); } catch { return null; }
    return canAccessModule(principal, inst.moduleId) ? inst : null;
  }

  /** Outils visibles par le principal : définitions MCP (nom, description, inputSchema, annotations). */
  function listTools(principal) {
    return [
      ...CORE_TOOLS.map(({ readOnly, ...d }) => d),
      ...[...T().tools.values()].filter((t) => visible(principal, t)).map((t) => t.def),
    ];
  }

  /** Même liste, enrichie des métadonnées de classification (module, lecture seule, destructif). */
  function describeTools(principal) {
    return [
      ...CORE_TOOLS.map((t) => ({ name: t.name, moduleId: null, description: t.description, inputSchema: t.inputSchema, readOnly: true, destructive: false })),
      ...[...T().tools.values()].filter((t) => visible(principal, t)).map((t) => ({
        name: t.def.name, moduleId: t.moduleId, description: t.def.description, inputSchema: t.def.inputSchema, readOnly: t.readOnly, destructive: t.destructive,
      })),
    ];
  }

  async function callCore(principal, name, args) {
    switch (name) {
      case 'ologicos_list_modules': {
        const counts = {};
        for (const i of await service.list()) counts[i.moduleId] = (counts[i.moduleId] ?? 0) + 1;
        return res([...registry.values()].filter((e) => canAccessModule(principal, e.moduleId)).map((e) => ({
          id: e.moduleId, status: e.status, version: e.manifest?.version ?? null, connectors: e.manifest?.connectors ?? [],
          instances: counts[e.moduleId] ?? 0,
          tools: [...T().tools.values()].filter((t) => t.moduleId === e.moduleId && visible(principal, t)).map((t) => t.def.name),
          ...(e.status !== 'loaded' ? { error: e.error } : {}),
        })));
      }
      case 'ologicos_list_instances': {
        if (args.moduleId && !canAccessModule(principal, args.moduleId)) return res([]);
        const list = await service.list({ moduleId: args.moduleId });
        return res(list.filter((i) => canAccessModule(principal, i.moduleId)).map(({ id, moduleId, name: n, enabled, status, lastSeenAt, tags }) => ({ instanceId: id, moduleId, name: n, enabled, status, lastSeenAt, tags })));
      }
      case 'ologicos_get_instance_status': {
        const inst = await publicInstanceFor(principal, args.instanceId);
        if (!inst) return err('instance introuvable');
        const [jobs, events] = await Promise.all([
          repos.jobs?.list({ instanceId: inst.id }) ?? [],
          repos.events?.list({ instanceId: inst.id, limit: 5 }) ?? [],
        ]);
        return res({
          instanceId: inst.id, moduleId: inst.moduleId, name: inst.name, enabled: inst.enabled, status: inst.status, lastSeenAt: inst.lastSeenAt,
          jobs: jobs.map((j) => ({ jobId: j.jobId, enabled: j.enabled, intervalMs: j.intervalMs, lastRunAt: j.lastRunAt, lastStatus: j.lastStatus, lastError: j.lastError, consecutiveFailures: j.consecutiveFailures })),
          recentEvents: events.map((e) => ({ ts: e.ts, type: e.type, severity: e.severity, payload: e.payload })),
        });
      }
      case 'core_get_scheduler_health': {
        if (!getHealth) return err('planificateur indisponible');
        // Les pools sont globaux : visibles seulement d'un principal à accès complet.
        return res(await getHealth({ canAccess: (m) => canAccessModule(principal, m), includePool: principal.modules.includes('*') }));
      }
      case 'ologicos_get_recent_events': {
        if (args.moduleId && !canAccessModule(principal, args.moduleId)) return res([]);
        if (args.instanceId && !(await publicInstanceFor(principal, args.instanceId))) return err('instance introuvable');
        const rows = (await repos.events?.list({ moduleId: args.moduleId, instanceId: args.instanceId, severity: args.severity, limit: args.limit ?? 20 })) ?? [];
        return res(rows.filter((e) => !e.moduleId || canAccessModule(principal, e.moduleId)).map((e) => ({ ts: e.ts, type: e.type, severity: e.severity, moduleId: e.moduleId, instanceId: e.instanceId, payload: e.payload })));
      }
    }
    return null;
  }

  /**
   * Appelle un outil (cœur ou module) pour un principal : autorisation, validation Ajv, résolution de l'instance,
   * délai, audit des outils non « lecture seule ». `signal` (optionnel) annule l'appel.
   */
  async function callTool(principal, name, args = {}, { signal } = {}) {
    const core = CORE_TOOLS.find((t) => t.name === name);
    if (core) {
      const v = ajv.compile(core.inputSchema);
      if (!v(args)) return err(`arguments invalides : ${ajv.errorsText(v.errors)}`);
      try { return await callCore(principal, name, args); } catch (e) { log.error({ err: e.message, tool: name }, 'Outil cœur en erreur'); return err('erreur interne'); }
    }

    const tool = T().tools.get(name);
    if (!tool || !canAccessModule(principal, tool.moduleId)) return { found: false };
    if (principal.readOnly && !tool.readOnly) {
      audit(principal, 'core.mcp.denied', 'warning', { moduleId: tool.moduleId }, { tool: name, reason: 'key_read_only' });
      return err('cette clé API est en lecture seule : outil refusé');
    }

    const validate = validators.get(name);
    if (!validate(args)) return err(`arguments invalides : ${ajv.errorsText(validate.errors)}`);
    const { instanceId, ...rest } = args;
    const instance = await instanceFor(principal, instanceId, tool.moduleId);
    if (!instance) return err(`instance introuvable pour le module ${tool.moduleId} : ${instanceId}`);
    if (!instance.enabled) return err('instance désactivée');
    if (tool.entry.status !== 'loaded') return err('module indisponible');

    const started = Date.now();
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let timer; let outcome = 'ok'; let result;
    try {
      if (signal?.aborted) throw new Error('appel annulé');
      result = await Promise.race([
        tool.entry.handlers.mcp[tool.handler](rest, { ...tool.entry.ctx, instance, signal: ac.signal }),
        new Promise((_, rej) => { timer = setTimeout(() => { ac.abort(); rej(new Error(`délai dépassé (${config.mcpToolTimeoutMs} ms)`)); }, config.mcpToolTimeoutMs); }),
        new Promise((_, rej) => { signal?.addEventListener('abort', () => rej(new Error('appel annulé')), { once: true }); }),
      ]);
    } catch (e) {
      outcome = 'error';
      log.error({ err: e.message, tool: name, instance: instance.id }, 'Outil MCP en erreur');
      result = e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    // Audit de tout outil non strictement en lecture seule.
    if (!tool.readOnly) {
      audit(principal, 'core.mcp.audit', 'info', { moduleId: tool.moduleId, instanceId: instance.id }, { tool: name, destructive: tool.destructive, outcome, durationMs: Date.now() - started, argKeys: Object.keys(rest) });
    }
    const out = outcome === 'ok' ? res(result) : err(result.message);
    out.durationMs = Date.now() - started;
    return out;
  }

  return {
    listTools, describeTools, callTool, instanceFor, audit,
    resources: () => T().resources,
    visibleResources: (principal) => T().resources.filter((r) => canAccessModule(principal, r.moduleId)),
  };
}
