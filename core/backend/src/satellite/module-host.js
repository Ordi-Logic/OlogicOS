import Fastify from 'fastify';
import { createConnectors } from '../connectors/index.js';
import { createLimiter, protocolOf, targetKeyOf } from '../events/limiter.js';
import { loadModules } from '../module-loader/index.js';
import { dec } from '../satellites/wire.js';
import { createRemoteDb } from './remote-db.js';
import { createSpool } from './spool.js';

const MODULE_ID = /^[a-z][a-z0-9-]{0,60}$/;
const MAX_RELAY_BYTES = 6 * 1024 * 1024;
const unavailable = () => { throw new Error('UNAVAILABLE_ON_SATELLITE'); };

/**
 * Hôte de modules du satellite : charge à la demande le code des modules assignés (même `loadModules` que le maître, avec une base
 * distante, un bus qui relaie au maître et les vrais connecteurs locaux du site) et exécute leurs jobs.
 * Aucun secret au repos : les instances déchiffrées n'existent qu'en mémoire, envoyées par le maître à chaque exécution.
 */
export function createModuleHost({ modulesDir, send, call, log = console, env = process.env, spoolFile = null }) {
  const registry = new Map();
  const instances = new Map(); // id -> instance déchiffrée (mémoire uniquement)
  const loading = new Map(); // moduleId -> Promise
  const apps = new Map(); // moduleId -> Fastify (routes du module, jamais exposé : appelé par app.inject)
  const connectors = createConnectors({ log });
  const limiter = createLimiter({ maxGlobal: Number(env.OLOGICOS_SATELLITE_MAX_JOBS) || 12, maxPerHost: 1 });
  const spool = spoolFile ? createSpool({ file: spoolFile, log }) : null;
  const db = createRemoteDb({ call, spool });
  const bus = {
    emit: (ev) => send('event', { type: ev.type, payload: ev.payload ?? {}, moduleId: ev.moduleId, instanceId: ev.instanceId ?? null, severity: ev.severity, persist: ev.persist === true }),
    on: () => () => {}, onAny: () => () => {},
  };
  const crypto = { encrypt: unavailable, decrypt: unavailable };
  const getInstance = async (id, moduleId) => {
    const i = instances.get(String(id));
    if (!i || (moduleId && i.moduleId !== moduleId)) throw Object.assign(new Error('Instance introuvable'), { statusCode: 404 });
    return i;
  };

  function ensure(moduleId) {
    if (!MODULE_ID.test(moduleId)) return Promise.reject(new Error('BAD_MODULE'));
    if (!loading.has(moduleId)) {
      loading.set(moduleId, (async () => {
        const app = Fastify({ logger: { level: env.LOG_LEVEL ?? 'info' } });
        apps.set(moduleId, app);
        // Contrat minimal attendu par les routes de module ; l'identité vient du maître (jamais d'un client : ce serveur n'écoute sur aucun port).
        app.decorateRequest('currentUser', null);
        app.decorate('requireRole', (...roles) => async (req, reply) => { if (!roles.includes(req.currentUser?.role)) return reply.code(403).send({ error: 'forbidden' }); });
        app.decorate('audit', () => {});
        app.decorate('modulePublicRoutes', new Set());
        app.addHook('onRequest', async (req) => {
          const h = req.headers['x-ologicos-user'];
          if (typeof h === 'string') { try { req.currentUser = JSON.parse(Buffer.from(h, 'base64').toString('utf8')); } catch { /* anonyme */ } }
        });
        await loadModules({ app, modulesDir, registry, bus, crypto, db, getInstance, connectors, include: [moduleId] });
        const entry = registry.get(moduleId);
        if (entry?.status !== 'loaded') throw new Error('MODULE_UNAVAILABLE');
        return entry;
      })().catch((e) => { loading.delete(moduleId); throw e; }));
    }
    return loading.get(moduleId);
  }

  return {
    registry,
    spool,
    /** Rejoue les écritures mises de côté pendant une coupure (appelé à chaque (re)connexion au maître). */
    drainSpool: () => spool?.drain(async (e) => {
      try {
        const r = await call('db', { collection: e.collection, op: e.op, args: e.args });
        return r?.ok ? 'ok' : 'drop'; // refus définitif du maître (instance retirée, collection inconnue…)
      } catch { return 'retry'; }
    }),
    /** Exécute un job du manifeste pour une instance fournie par le maître. Retourne le résultat du handler. */
    async runJob({ moduleId, handler, instance, timeoutMs }) {
      const entry = await ensure(moduleId);
      const fn = entry.handlers.jobs[handler];
      if (typeof fn !== 'function') throw new Error('HANDLER_NOT_FOUND');
      const inst = dec(instance);
      if (inst.moduleId !== moduleId) throw new Error('BAD_INSTANCE');
      instances.set(String(inst._id ?? inst.id), inst);
      const hostKey = targetKeyOf(inst.config, entry.manifest.targetKey);
      let result;
      await limiter.run(hostKey, async () => {
        const ac = new AbortController();
        let timer;
        try {
          result = await Promise.race([
            fn(inst, entry.ctx, { signal: ac.signal }),
            new Promise((_, rej) => { timer = setTimeout(() => { ac.abort(); rej(new Error(`timeout après ${timeoutMs} ms`)); }, timeoutMs); }),
          ]);
        } finally { clearTimeout(timer); }
      }, { protocol: protocolOf(entry.manifest.connectors) });
      return result;
    },
    /** Outil ou ressource MCP d'un module, pour une instance fournie par le maître. L'autorisation a déjà été appliquée par le maître. */
    async callTool({ moduleId, handler, args, instance, principal, timeoutMs }) {
      const entry = await ensure(moduleId);
      const fn = entry.handlers.mcp[handler];
      if (typeof fn !== 'function') throw new Error('HANDLER_NOT_FOUND');
      const inst = dec(instance);
      if (inst.moduleId !== moduleId) throw new Error('BAD_INSTANCE');
      instances.set(String(inst._id ?? inst.id), inst);
      const ac = new AbortController();
      let timer;
      try {
        return await Promise.race([
          fn(dec(args), { ...entry.ctx, instance: inst, signal: ac.signal, principal }),
          new Promise((_, rej) => { timer = setTimeout(() => { ac.abort(); rej(new Error(`délai dépassé (${timeoutMs} ms)`)); }, timeoutMs); }),
        ]);
      } finally { clearTimeout(timer); }
    },
    /** Requête HTTP d'un module (routes `/api/modules/<id>/…`) pour une instance fournie par le maître, exécutée via `inject`. */
    async httpRelay({ moduleId, method, url, body, user, instance }) {
      await ensure(moduleId);
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) || typeof url !== 'string' || !url.startsWith(`/api/modules/${moduleId}/`) || url.includes('..')) throw new Error('BAD_REQUEST');
      const inst = dec(instance);
      if (inst.moduleId !== moduleId) throw new Error('BAD_INSTANCE');
      instances.set(String(inst._id ?? inst.id), inst);
      const res = await apps.get(moduleId).inject({
        method, url, ...(body === undefined ? {} : { payload: body }),
        headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-ologicos-user': Buffer.from(JSON.stringify(user ?? {})).toString('base64') },
      });
      if (res.rawPayload.length > MAX_RELAY_BYTES) return { ok: true, status: 502, headers: { 'content-type': 'application/json' }, body: Buffer.from('{"error":"SATELLITE_RESPONSE_TOO_LARGE"}').toString('base64') };
      const headers = {};
      for (const k of ['content-type', 'content-disposition', 'cache-control']) if (typeof res.headers[k] === 'string') headers[k] = res.headers[k];
      return { ok: true, status: res.statusCode, headers, body: res.rawPayload.toString('base64') };
    },
    /** Désactivation / suppression / déplacement d'une instance : libère ses ressources en mémoire. */
    async instanceGone({ moduleId, instanceId, kind }) {
      const entry = registry.get(moduleId);
      try {
        const hook = kind === 'disabled' ? entry?.handlers?.onInstanceDisabled : entry?.handlers?.onInstanceRemoved;
        await hook?.(String(instanceId));
      } finally { if (kind !== 'disabled') instances.delete(String(instanceId)); }
    },
    async close() {
      await Promise.all([...apps.values()].map((a) => a.close().catch(() => {})));
      await connectors.close();
    },
  };
}
