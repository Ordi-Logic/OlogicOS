/**
 * Serveur d'un maître en veille : interface web locale, santé, et relais de l'API vers le maître actif. Aucune route métier, aucun planificateur,
 * aucun canal satellite. Ce que l'utilisateur voit et fait est identique à une connexion directe au maître actif.
 */
import Fastify from 'fastify';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { scopedUrl } from '../module-loader/scope.js';
import { registerFrontend } from '../frontend.js';
import { RELAY_PATH, createRelayClient } from './master-relay.js';

/** Charge d'avance le code des modules (sans les enregistrer) : l'activation n'a plus à le lire ni à le compiler. */
async function preloadModules(roots, log, scope) {
  for (const root of [roots].flat()) {
    for (const d of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!d.isDirectory() || d.name.startsWith('_')) continue;
      await import(scopedUrl(pathToFileURL(path.join(root, d.name, 'backend', 'index.js')).href, scope)).catch((e) => log.debug?.({ module: d.name, code: e.code }, 'Module non préchargé'));
      await new Promise((r) => setImmediate(r)); // ne bloque pas le relais ni les services du satellite
    }
  }
}

/** État public d'un nœud, servi localement (jamais relayé) : l'interface y lit sur quel maître l'utilisateur se trouve. */
export const nodeView = (node, target = null) => ({ role: node?.kind ?? 'primary', state: node?.state ?? 'active', switching: node?.state === 'standby' && !target, active: node?.state === 'standby' ? (target?.kind ?? null) : (node?.kind ?? 'primary') });

export async function buildStandbyServer({ config, node, registerSecurityHeaders = null, preload = true } = {}) {
  const app = Fastify({ logger: { level: config.logLevel }, trustProxy: config.trustProxy ?? false });
  const relay = createRelayClient({ target: () => node?.target() ?? null, masterKey: config.masterKey, nodeId: node?.id ?? 'unknown', log: app.log });
  const LOCAL = new Set(['/api/health', '/api/health/active', '/api/node']);
  app.addHook('onRequest', async (req, reply) => {
    const p = req.raw.url.split('?')[0];
    if (!RELAY_PATH.test(req.raw.url) || LOCAL.has(p)) return;
    reply.hijack();
    relay.http(req.raw, reply.raw, req.ip, req.protocol); // corps non lu par Fastify : transmis en flux
  });
  if (registerSecurityHeaders) await registerSecurityHeaders(app, config);
  app.get('/api/health', async () => ({ status: 'standby' })); // 200 : un maître en veille est sain
  app.get('/api/health/active', async (_req, reply) => reply.code(503).send({ status: 'standby' }));
  app.get('/api/node', async () => nodeView(node, node?.target() ?? null));
  if (!(await registerFrontend(app, config.frontendDir))) app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not_found' }));
  app.server.on('upgrade', (req, socket, head) => {
    if (!RELAY_PATH.test(req.url ?? '')) return socket.destroy();
    return relay.upgrade(req, socket, head, req.socket.remoteAddress); // la passerelle temps réel n'utilise pas l'adresse du client
  });
  app.addHook('preClose', async () => { relay.close(); app.server.closeAllConnections(); }); // avant l'arrêt de l'écoute, qui attendrait les connexions ouvertes
  if (preload) app.addHook('onListen', async () => { void preloadModules(config.modulesDir, app.log, node?.moduleScope ?? null); });
  return app;
}
