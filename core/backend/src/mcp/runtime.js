import Ajv from 'ajv';
import { canAccessModule } from './auth.js';

export const MAX_RESULT_CHARS = 1_000_000;

const coreTool = (name, description, properties, required = [], { readOnly = true, destructive = false } = {}) => ({
  name, description, readOnly, destructive,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly && destructive, idempotentHint: readOnly, openWorldHint: !readOnly },
});

export const CORE_TOOLS = [
  coreTool('ologicos_list_modules', 'Liste les modules installés, leur état et leurs outils.', {}),
  coreTool('ologicos_list_instances', 'Liste les instances configurées (id, module, nom, état). Filtrable par module.', { moduleId: { type: 'string' } }),
  coreTool('ologicos_get_instance_status', 'État détaillé d\'une instance : statut, jobs planifiés et derniers événements.', { instanceId: { type: 'string' } }, ['instanceId']),
  coreTool('core_get_scheduler_health', 'Santé du planificateur : file d\'attente, durée moyenne par module/instance, instances en circuit breaker (backoff), connexions actives des pools REST/SSH/SNMP. Sert à identifier quel module ralentit le système.', {}),
  coreTool('core_get_performance', 'Performance du moteur : lag de la boucle d\'événements, mémoire heap/RSS, CPU, workers du planificateur, file, circuit breakers, limites par protocole. Admin / clé à accès complet.', {}),
  coreTool('ologicos_get_recent_events', 'Derniers événements du journal (alertes, pannes, récupérations).', {
    moduleId: { type: 'string' }, instanceId: { type: 'string' },
    severity: { type: 'string', description: 'liste séparée par des virgules : warning,error,critical' },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
  }),
  coreTool('core_list_integrations', 'Liste les connecteurs configurés et actifs (notification, email, stockage) : id, nom, driver, catégorie, défaut. Aucune configuration ni secret.', {
    category: { type: 'string', enum: ['notification', 'email', 'storage'] },
  }),
  coreTool('core_send_notification', 'Envoie une notification (ou un courriel si l\'instance est de catégorie email) via un connecteur configuré. `instanceId` omis = connecteur de notification par défaut. Action sortante : validation humaine requise.', {
    instanceId: { type: 'string', maxLength: 64 }, title: { type: 'string', minLength: 1, maxLength: 200 }, message: { type: 'string', maxLength: 4000 },
    severity: { type: 'string', enum: ['info', 'warning', 'critical'], default: 'info' },
    to: { type: 'string', maxLength: 500, description: 'Destinataires (courriel uniquement), séparés par des virgules ; défaut = destinataires par défaut de l\'instance' },
  }, ['title', 'message'], { readOnly: false, destructive: true }),
  coreTool('core_storage_list_files', 'Liste les fichiers archivés (rapports, exports) d\'une instance de stockage (200 max) : chemin, taille, date. `instanceId` omis = stockage par défaut.', {
    instanceId: { type: 'string', maxLength: 64 }, prefix: { type: 'string', maxLength: 300 },
  }),
  coreTool('core_get_license', 'Édition OlogicOS active (community/pro/enterprise), titulaire, état (active/grace_period/expired), jours restants, utilisation des instances et fonctionnalités débloquées. Lecture seule : ne révèle jamais la clé.', {}),
  coreTool('core_check_system_updates', 'Vérifie (ou retourne l\'état mis en cache) les mises à jour d\'OlogicOS sur GitHub Releases : version actuelle, dernière release éligible, type (patch/minor/major) et résumé des nouveautés.', {
    refresh: { type: 'boolean', default: false, description: 'true = interroge GitHub maintenant' },
  }),
  coreTool('core_trigger_system_update', 'Déclenche la mise à jour d\'OlogicOS vers la dernière release (ou `targetTag`) : sauvegarde, build en staging, bascule puis REDÉMARRAGE du service avec repli automatique si /api/health échoue. Action critique : validation humaine obligatoire.', {
    targetTag: { type: 'string', maxLength: 60, description: 'Tag de la release (ex. v0.3.0) ; omis = dernière release éligible' },
  }, [], { readOnly: false, destructive: true }),
  coreTool('core_list_instance_alerts', 'Liste les règles d\'alerte d\'une instance : eventKey, libellé, activation, répétitions avant incident, cooldown, sévérité, seuil effectif (défauts du module + surcharges). Sert à découvrir les eventKey avant core_configure_instance_alerts.', {
    instanceId: { type: 'string', minLength: 1, maxLength: 64 },
  }, ['instanceId']),
  coreTool('core_configure_instance_alerts', 'Ajuste la politique d\'une alerte d\'une instance (anti-battement) : activation, nombre de détections consécutives avant incident (1–20), cooldown, sévérité, seuil personnalisé. `null` = retour à la valeur par défaut du module. Modifie le comportement des alertes : validation humaine requise.', {
    instanceId: { type: 'string', minLength: 1, maxLength: 64 },
    moduleId: { type: 'string', maxLength: 64, description: 'Optionnel : refusé si l\'instance n\'appartient pas à ce module' },
    eventKey: { type: 'string', minLength: 1, maxLength: 100, description: 'Voir core_list_instance_alerts' },
    enabled: { type: ['boolean', 'null'] },
    consecutiveCount: { type: ['integer', 'null'], minimum: 1, maximum: 20 },
    cooldownMinutes: { type: ['integer', 'null'], minimum: 0, maximum: 1440 },
    severityOverride: { type: ['string', 'null'], enum: ['default', 'info', 'warning', 'critical', null] },
    thresholdOverride: { type: ['number', 'null'] },
  }, ['instanceId', 'eventKey'], { readOnly: false, destructive: true }),
];

const INTEGRATION_RATE = { max: 10, windowMs: 60_000 };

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
export function createToolRuntime({ registry, service, repos, bus, config, log, getHealth = null, getPerformance = null, getIntegrations = () => null, getUpdater = () => null, getAlerts = () => null, getLicense = () => null }) {
  const sendLog = new Map(); // anti-abus : envois sortants par principal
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
        // `noInstance` (outil non lecture seule uniquement) : l'outil crée sa propre instance, aucun instanceId requis.
        const readOnly = t.readOnly === true;
        const noInstance = t.noInstance === true && !readOnly;
        const inputSchema = noInstance ? { ...base, type: 'object' } : {
          ...base, type: 'object',
          properties: { ...(base.properties ?? {}), instanceId: { type: 'string', description: 'Identifiant de l\'instance cible (voir ologicos_list_instances)' } },
          required: ['instanceId', ...(base.required ?? []).filter((r) => r !== 'instanceId')],
        };
        tools.set(t.name, {
          moduleId: entry.moduleId, entry, handler: t.handler, readOnly, destructive: t.destructive === true, noInstance,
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
      ...CORE_TOOLS.filter((t) => !principal.readOnly || t.readOnly).map(({ readOnly, destructive, ...d }) => d),
      ...[...T().tools.values()].filter((t) => visible(principal, t)).map((t) => t.def),
    ];
  }

  /** Même liste, enrichie des métadonnées de classification (module, lecture seule, destructif). */
  function describeTools(principal) {
    return [
      ...CORE_TOOLS.filter((t) => !principal.readOnly || t.readOnly).map((t) => ({ name: t.name, moduleId: null, description: t.description, inputSchema: t.inputSchema, readOnly: t.readOnly, destructive: t.destructive })),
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
      case 'core_get_performance': {
        if (!getPerformance) return err('télémétrie indisponible');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        return res(await getPerformance());
      }
      case 'core_get_license': {
        const lic = getLicense(); if (!lic) return err('licence indisponible');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        await lic.refreshCount().catch(() => {});
        const { licenseId: _id, ...st } = lic.getStatus();
        return res(st);
      }
      case 'core_check_system_updates': {
        const up = getUpdater(); if (!up) return err('module de mise à jour indisponible');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        const st = args.refresh ? await up.check() : up.status();
        const l = st.latest;
        return res({
          currentVersion: st.currentVersion, enabled: st.enabled, updateAvailable: st.updateAvailable, checkedAt: st.checkedAt, lastError: st.lastError, deploymentMode: st.deploymentMode, updating: !!st.running,
          latest: l ? { tag: l.tagName, version: l.version, kind: l.kind, publishedAt: l.publishedAt, url: l.htmlUrl, summary: l.body.slice(0, 1500) } : null,
        });
      }
      case 'core_trigger_system_update': {
        const up = getUpdater(); if (!up) return err('module de mise à jour indisponible');
        if (!principal.modules.includes('*')) return err('accès refusé pour cette clé');
        const hits = (sendLog.get(`upd:${principal.name}`) ?? []).filter((t) => Date.now() - t < 10 * 60_000);
        if (hits.length >= 2) return err('trop de tentatives (limite 2 par 10 minutes)');
        sendLog.set(`upd:${principal.name}`, [...hits, Date.now()]);
        try {
          const r = await up.apply({ targetTag: args.targetTag, mode: 'manual', actor: `mcp:${principal.name}` });
          return res({ started: true, historyId: r.historyId, tag: r.tag, version: r.version });
        } catch (e) { return err(`mise à jour impossible (${e.code ?? 'ERROR'})`); }
      }
      case 'core_list_integrations': {
        const svc = getIntegrations(); if (!svc) return err('connecteurs indisponibles');
        return res((await svc.options({ category: args.category })).filter((o) => o.enabled).map(({ id, name: n, driver, category, isDefault }) => ({ instanceId: id, name: n, driver, category, isDefault })));
      }
      case 'core_send_notification': {
        const svc = getIntegrations(); if (!svc) return err('connecteurs indisponibles');
        if (!principal.modules.includes('*')) return err('accès aux connecteurs refusé pour cette clé');
        const hits = (sendLog.get(principal.name) ?? []).filter((t) => Date.now() - t < INTEGRATION_RATE.windowMs);
        if (hits.length >= INTEGRATION_RATE.max) return err('trop d\'envois (limite 10 par minute)');
        sendLog.set(principal.name, [...hits, Date.now()]);
        const f = svc.facadeFor('mcp');
        const target = args.instanceId ? (await svc.options()).find((o) => o.id === args.instanceId) : null;
        if (args.instanceId && !target) return err('connecteur introuvable');
        const r = target?.category === 'email'
          ? await f.email.send({ instanceId: target.id, to: args.to, subject: args.title, hud: { title: args.title, message: args.message, severity: args.severity } })
          : target?.category === 'storage' ? { ok: false, code: 'INVALID_CATEGORY' }
          : await f.notify({ instanceId: args.instanceId, severity: args.severity, title: args.title, message: args.message });
        return r.ok ? res({ delivered: true }) : err(`envoi impossible (${r.code})`);
      }
      case 'core_storage_list_files': {
        const svc = getIntegrations(); if (!svc) return err('connecteurs indisponibles');
        if (!principal.modules.includes('*')) return err('accès aux connecteurs refusé pour cette clé');
        try {
          const files = await svc.facadeFor('mcp').storage.list({ instanceId: args.instanceId, prefix: args.prefix ?? '' });
          return res(files.slice(0, 200).map(({ id, path, name: n, size, modifiedAt }) => ({ id, path, name: n, size, modifiedAt })));
        } catch (e) { return err(`listage impossible (${e.code ?? 'FAILED'})`); }
      }
      case 'core_list_instance_alerts':
      case 'core_configure_instance_alerts': {
        const svc = getAlerts(); if (!svc) return err('alertes indisponibles');
        const inst = await publicInstanceFor(principal, args.instanceId);
        if (!inst || (args.moduleId && inst.moduleId !== args.moduleId)) return err('instance introuvable');
        try {
          if (name === 'core_list_instance_alerts') {
            const v = await svc.get(args.instanceId);
            return res({ instanceId: v.instanceId, moduleId: v.moduleId, pollingIntervalSec: v.intervalSec, alerts: v.definitions.map((d, i) => ({ eventKey: d.eventKey, label: d.label, ...v.effective[i], hasThreshold: !!d.defaultThreshold, thresholdUnit: d.defaultThreshold?.unit ?? null })) });
          }
          const { instanceId, moduleId, eventKey, ...patch } = args;
          const v = await svc.patchOne(instanceId, eventKey, patch, { moduleId: inst.moduleId });
          const eff = v.effective.find((e) => e.eventKey === eventKey);
          return res({ updated: true, eventKey, effective: eff });
        } catch (e) { return err(e.statusCode === 400 ? `politique invalide : ${(e.details ?? []).join('; ')}` : e.statusCode === 404 ? 'alerte ou instance introuvable' : 'mise à jour impossible'); }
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
      if (principal.readOnly && !core.readOnly) {
        audit(principal, 'core.mcp.denied', 'warning', {}, { tool: name, reason: 'key_read_only' });
        return err('cette clé API est en lecture seule : outil refusé');
      }
      const v = ajv.compile(core.inputSchema);
      if (!v(args)) return err(`arguments invalides : ${ajv.errorsText(v.errors)}`);
      const started = Date.now();
      let out;
      try { out = await callCore(principal, name, args); } catch (e) { log.error({ err: e.message, tool: name }, 'Outil cœur en erreur'); out = err('erreur interne'); }
      if (!core.readOnly) audit(principal, 'core.mcp.audit', 'info', {}, { tool: name, destructive: core.destructive, outcome: out?.isError ? 'error' : 'ok', durationMs: Date.now() - started, argKeys: Object.keys(args) });
      return out;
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
    const instance = tool.noInstance ? null : await instanceFor(principal, instanceId, tool.moduleId);
    if (!tool.noInstance) {
      if (!instance) return err(`instance introuvable pour le module ${tool.moduleId} : ${instanceId}`);
      if (!instance.enabled) return err('instance désactivée');
    }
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
      log.error({ err: e.message, tool: name, instance: instance?.id ?? null }, 'Outil MCP en erreur');
      result = e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    // Audit de tout outil non strictement en lecture seule.
    if (!tool.readOnly) {
      audit(principal, 'core.mcp.audit', 'info', { moduleId: tool.moduleId, instanceId: instance?.id ?? null }, { tool: name, destructive: tool.destructive, outcome, durationMs: Date.now() - started, argKeys: Object.keys(rest) });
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
