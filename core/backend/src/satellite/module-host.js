import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { createConnectors } from '../connectors/index.js';
import { createLimiter, protocolOf, targetKeyOf } from '../events/limiter.js';
import { loadModules } from '../module-loader/index.js';
import { createListenerManager } from '../listeners/index.js';
import { createLocalServeStorage } from './storage-local.js';
import { portRange } from '../config/env.js';
import { dec, enc } from '../satellites/wire.js';
import { createRemoteDb } from './remote-db.js';
import { createSpool } from './spool.js';
import { createStorageHost } from './storage-host.js';
import { createSshServerService } from '../ssh-server/index.js';

const MODULE_ID = /^[a-z][a-z0-9-]{0,60}$/;
const MAX_RELAY_BYTES = 6 * 1024 * 1024; // au-delà : réponse retenue ici et tirée par morceaux par le maître
const MAX_BIG_BYTES = 128 * 1024 * 1024;
const BIG_CHUNK = 4 * 1024 * 1024;
const BIG_TTL_MS = 2 * 60_000;
const MAX_BIG_PENDING = 4;
const unavailable = () => { throw new Error('UNAVAILABLE_ON_SATELLITE'); };

/**
 * Hôte de modules du satellite : charge à la demande le code des modules assignés (même `loadModules` que le maître, avec une base
 * distante, un bus qui relaie au maître et les vrais connecteurs locaux du site) et exécute leurs jobs.
 * Aucun secret au repos : les instances déchiffrées n'existent qu'en mémoire, envoyées par le maître à chaque exécution.
 */
export function createModuleHost({ modulesDir, send, call, log = console, env = process.env, spoolFile = null, dataDir = null, scope = null, denyPorts = [] }) {
  const registry = new Map();
  const relayAudits = new Map(); // relayId -> entrées d'audit collectées pendant une requête relayée
  const big = new Map(); // id -> { buf, timer } : grosses réponses en attente d'être tirées par le maître
  const dropBig = (id) => { const e = big.get(id); if (e) { clearTimeout(e.timer); big.delete(id); } };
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

  // Ponts vers les services du cœur (canal `svc`, cf. satellites/service-gateway.js) : même forme d'API que sur le maître.
  const svc = async (service, op, moduleId, args = {}) => {
    const r = await call('svc', { service, op, moduleId, args: enc(args) });
    if (!r?.ok) throw Object.assign(new Error(r?.code ?? 'SVC_ERROR'), { code: r?.code ?? 'SVC_ERROR' });
    return dec(r.value);
  };
  // `installedModules()` est synchrone dans le cœur : instantané rafraîchi (au chargement, puis au plus toutes les 30 s).
  let installed = []; let installedAt = 0;
  const refreshInstalled = async (moduleId) => { installed = await svc('instancesIndex', 'installedModules', moduleId); installedAt = Date.now(); };
  const clientMessages = { handlers: new Map(), disconnect: new Set() }; // `ctx.realtime.onClientMessage` : messages routés par le maître
  const liveSockets = new Map(); // socketId -> utilisateur : pour libérer flux et sessions si le lien est coupé
  const storage = createStorageHost({ dataDir, send });
  // Sites HTTP(S) hébergés par le satellite : sockets locales au site, plage de ports propre à l'agent (OLOGICOS_SERVER_PORT_RANGE).
  const range = portRange(env.OLOGICOS_SERVER_PORT_RANGE);
  const listeners = createListenerManager({ log, policy: { minPort: range.min, maxPort: range.max, denyPorts: [27017, 27018, 5432, 3306, ...denyPorts] } });
  const sshServer = createSshServerService(); // SSH/SFTP local au site : seul le protocole est ici, l'identité passe par le pont `users`
  const bridges = {
    storage: createLocalServeStorage({ svc, base: storage.service, dataDir }),
    realtime: { emit: (moduleId, userId, type, payload) => send('rt', { moduleId, userId, type, payload }) },
    federation: (moduleId) => ({ list: () => svc('federation', 'list', moduleId), resolve: (id) => svc('federation', 'resolve', moduleId, { id }) }),
    databases: (moduleId) => ({ list: () => svc('databases', 'list', moduleId), resolve: (id) => svc('databases', 'resolve', moduleId, { id: String(id) }) }), // bornées par le maître aux bases référencées par les instances de CE satellite
    // Identification : le maître vérifie/relit (comptes autorisés des instances de CE satellite seulement) ; aucun hash de mot de passe du portail ne quitte le maître.
    users: (moduleId) => ({
      resolve: (id) => svc('users', 'resolve', moduleId, { id: String(id) }),
      verifyPassword: (id, password, o = {}) => svc('users', 'verifyPassword', moduleId, { id: String(id), password, allowTwoFactor: o?.allowTwoFactor === true }),
      resolveGroup: (id) => svc('users', 'resolveGroup', moduleId, { id: String(id) }),
      getNtHash: (id) => svc('users', 'getNtHash', moduleId, { id: String(id) }),
    }),
    instances: (moduleId) => ({
      update: (id, { config } = {}) => svc('instances', 'update', moduleId, { id: String(id), config }),
      create: async () => { throw Object.assign(new Error('Création d\'instance : console du maître seulement'), { code: 'UNAVAILABLE_ON_SATELLITE' }); },
      remove: async () => { throw Object.assign(new Error('Suppression d\'instance : console du maître seulement'), { code: 'UNAVAILABLE_ON_SATELLITE' }); },
    }),
    exposure: (moduleId) => ({ list: (o) => svc('exposure', 'list', moduleId, { moduleId: o?.moduleId }), onChange: () => {} }),
    dockerHosts: (moduleId) => ({ list: () => svc('dockerHosts', 'list', moduleId), resolve: (id) => svc('dockerHosts', 'resolve', moduleId, { id }) }),
    instancesIndex: (moduleId) => ({
      installedModules: () => { if (Date.now() - installedAt > 30_000) refreshInstalled(moduleId).catch(() => {}); return installed; },
      list: ({ moduleId: only } = {}) => svc('instancesIndex', 'list', moduleId, { moduleId: only }),
    }),
  };
  // `toolRuntime` réduit à ce que `ctx.mcp` utilise : le principal est recalculé (et plafonné) par le maître, qui applique toutes ses règles.
  const toolRuntime = {
    describeTools: (p) => svc('mcp', 'listTools', p.name.split(':')[0], { opts: opts(p) }),
    callTool: (p, name, args) => svc('mcp', 'callTool', p.name.split(':')[0], { name, args, opts: opts(p) }),
    precheck: (p, name, args) => svc('mcp', 'precheck', p.name.split(':')[0], { name, args, opts: opts(p) }),
  };
  const opts = (p) => ({ actor: p.name.split(':').slice(1).join(':'), readOnly: p.readOnly, role: p.role, modules: p.modules });

  function ensure(moduleId) {
    if (!MODULE_ID.test(moduleId)) return Promise.reject(new Error('BAD_MODULE'));
    if (!loading.has(moduleId)) {
      loading.set(moduleId, (async () => {
        const app = Fastify({ logger: { level: env.LOG_LEVEL ?? 'info' } });
        apps.set(moduleId, app);
        // Contrat minimal attendu par les routes de module ; l'identité vient du maître (jamais d'un client : ce serveur n'écoute sur aucun port).
        app.decorateRequest('currentUser', null);
        app.decorate('requireRole', (...roles) => async (req, reply) => { if (!roles.includes(req.currentUser?.role)) return reply.code(403).send({ error: 'forbidden' }); });
        // Pas d'auditeur ici : les entrées partent avec la réponse relayée et sont écrites par le maître.
        app.decorate('audit', (req, action, extra = {}) => { const list = relayAudits.get(req?.relayId); if (list && list.length < 20) list.push({ action, outcome: extra.outcome, target: extra.target, meta: extra.meta }); });
        app.decorateRequest('relayId', null);
        app.decorate('modulePublicRoutes', new Set());
        app.addHook('onRequest', async (req) => {
          const h = req.headers['x-ologicos-user'];
          if (typeof req.headers['x-ologicos-relay'] === 'string') req.relayId = req.headers['x-ologicos-relay'];
          if (typeof h === 'string') { try { req.currentUser = JSON.parse(Buffer.from(h, 'base64').toString('utf8')); } catch { /* anonyme */ } }
        });
        await refreshInstalled(moduleId).catch(() => {}); // amorce l'index (modules sans `instances:read` : refusé, ignoré)
        await loadModules({ app, modulesDir, registry, bus, crypto, db, getInstance, connectors, include: [moduleId], toolRuntime, bridges, clientMessages, listeners, sshServer, scope });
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
    storage,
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
      const inst = instance == null ? null : dec(instance); // `null` : outil `noInstance` (cible en arguments)
      if (inst) {
        if (inst.moduleId !== moduleId) throw new Error('BAD_INSTANCE');
        instances.set(String(inst._id ?? inst.id), inst);
      }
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
      const inst = instance == null ? null : dec(instance); // `null` : module hébergé par ses cibles (aucune instance propre sur ce site)
      if (inst) {
        if (inst.moduleId !== moduleId) throw new Error('BAD_INSTANCE');
        instances.set(String(inst._id ?? inst.id), inst);
      }
      const relayId = randomBytes(8).toString('hex'); relayAudits.set(relayId, []);
      let res; let audits = [];
      try {
        res = await apps.get(moduleId).inject({
          method, url, ...(body === undefined ? {} : { payload: body }),
          headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-ologicos-user': Buffer.from(JSON.stringify(user ?? {})).toString('base64'), 'x-ologicos-relay': relayId },
        });
      } finally { audits = relayAudits.get(relayId) ?? []; relayAudits.delete(relayId); }
      const headers = {};
      for (const k of ['content-type', 'content-disposition', 'cache-control']) if (typeof res.headers[k] === 'string') headers[k] = res.headers[k];
      if (res.rawPayload.length > MAX_RELAY_BYTES) {
        if (res.rawPayload.length > MAX_BIG_BYTES || big.size >= MAX_BIG_PENDING) return { ok: true, status: 502, headers: { 'content-type': 'application/json' }, body: Buffer.from('{"error":"SATELLITE_RESPONSE_TOO_LARGE"}').toString('base64'), audits };
        const id = randomBytes(16).toString('hex');
        const timer = setTimeout(() => big.delete(id), BIG_TTL_MS); timer.unref?.();
        big.set(id, { buf: res.rawPayload, timer });
        return { ok: true, status: res.statusCode, headers, body: '', audits, chunked: { id, chunks: Math.ceil(res.rawPayload.length / BIG_CHUNK) } };
      }
      return { ok: true, status: res.statusCode, headers, body: res.rawPayload.toString('base64'), audits };
    },
    /** Morceau d'une grosse réponse retenue (tiré par le maître, qui initie toujours) ; `release` libère l'entrée. */
    httpChunk({ id, index, release }) {
      const e = typeof id === 'string' ? big.get(id) : null;
      if (!e) throw new Error('GONE');
      if (release === true) { dropBig(id); return { ok: true }; }
      if (!Number.isInteger(index) || index < 0 || index * BIG_CHUNK >= e.buf.length) throw new Error('BAD_REQUEST');
      return { ok: true, data: e.buf.subarray(index * BIG_CHUNK, (index + 1) * BIG_CHUNK).toString('base64') };
    },
    /** Message temps réel d'un utilisateur (déjà authentifié et autorisé par le maître) : exécuté par le handler du module. */
    async clientMessage({ moduleId, type, payload, user, socketId, instance }) {
      await ensure(moduleId);
      if (instance) { const inst = dec(instance); if (inst.moduleId === moduleId) instances.set(String(inst._id ?? inst.id), inst); }
      const h = clientMessages.handlers.get(`${moduleId}\u0000${type}`);
      if (typeof h !== 'function') throw Object.assign(new Error('unknown_message'), { code: 'unknown_message' });
      if (typeof socketId === 'string' && user) liveSockets.set(socketId, user);
      return await h({ user, socketId }, payload ?? {});
    },
    /** Socket navigateur fermé (ou lien coupé) : les modules ferment ce qu'ils avaient ouvert pour lui. */
    socketGone({ socketId, user }) {
      liveSockets.delete(socketId);
      for (const d of clientMessages.disconnect) { try { d.fn({ user, socketId }); } catch { /* module défaillant */ } }
    },
    /** Lien avec le maître coupé : plus personne ne peut recevoir les flux, on les ferme tous. */
    linkDown() { storage.linkDown(); for (const [socketId, user] of [...liveSockets]) this.socketGone({ socketId, user }); },
    /** Instances tenues en mémoire (annoncées au maître à la reconnexion). */
    held: () => [...instances].map(([instanceId, i]) => ({ moduleId: i.moduleId, instanceId })),
    /** Désactivation / suppression / déplacement d'une instance : libère ses ressources en mémoire. */
    async instanceGone({ moduleId, instanceId, kind }) {
      const entry = registry.get(moduleId);
      try {
        const hook = kind === 'disabled' ? entry?.handlers?.onInstanceDisabled : entry?.handlers?.onInstanceRemoved;
        await hook?.(String(instanceId));
      } finally { if (kind !== 'disabled') instances.delete(String(instanceId)); }
    },
    async close() {
      for (const id of [...big.keys()]) dropBig(id);
      await Promise.all([...apps.values()].map((a) => a.close().catch(() => {})));
      await listeners.closeAll().catch(() => {});
      await storage.close();
      await connectors.close();
    },
  };
}
