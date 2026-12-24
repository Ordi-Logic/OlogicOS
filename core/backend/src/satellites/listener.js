/**
 * Écouteur dédié du canal satellite : serveur HTTPS (TLS ≥ 1.2) séparé du port web, sans Fastify ni interface.
 * Seul le WebSocket Socket.io `/socket.io` y répond ; tout le reste est 404. L'espace de noms `/satellite` n'existe pas sur le port web.
 */
import https from 'node:https';
import { Server } from 'socket.io';
import { ensureSatelliteCert } from './tls.js';

export function createSatelliteListener({ config, dataDir = null, log = console }) {
  const tls = ensureSatelliteCert({ dataDir, certPath: config.satelliteTlsCert, keyPath: config.satelliteTlsKey, publicHost: config.satellitePublicHost });
  let relay = null; // requêtes des autres maîtres (cluster/master-relay.js) : chemins `/relay/…`, signés
  const server = https.createServer({ cert: tls.cert, key: tls.key, minVersion: 'TLSv1.2' }, (req, res) => { if (relay?.request(req, res)) return; res.statusCode = 404; res.setHeader('content-type', 'text/plain'); res.end('Not found'); });
  server.requestTimeout = 30_000; server.headersTimeout = 10_000;
  const io = new Server(server, { path: '/socket.io', transports: ['websocket'], maxHttpBufferSize: 10 * 1024 * 1024, serveClient: false, destroyUpgrade: false, pingInterval: 10_000, pingTimeout: 15_000 /* maître arrêté net : détecté avant l'expiration de son bail */ });
  server.on('upgrade', (req, socket, head) => { if (!relay?.upgrade(req, socket, head) && !/^\/socket\.io(\/|\?|$)/.test(req.url ?? '')) socket.destroy(); });
  let listening = false;

  const listen = () => new Promise((resolve) => {
    server.once('error', (e) => { log.error?.({ code: e.code }, 'Canal satellite : écoute impossible (les satellites ne pourront pas se connecter)'); resolve(false); });
    server.listen({ host: config.satelliteHost ?? config.host, port: config.satellitePort }, () => { listening = true; server.unref(); resolve(true); }); // unref : ne retient jamais le processus (le serveur web, lui, le fait vivre)
  });
  return {
    io, fingerprint: tls.fingerprint, listen,
    setRelay(r) { relay = r; server.requestTimeout = 0; }, // téléversements relayés : durée libre (l'en-tête reste borné par `headersTimeout`)
    get port() { return listening ? server.address().port : config.satellitePort; },
    get listening() { return listening; },
    close: async () => { server.closeAllConnections(); await io.close().catch(() => {}); if (server.listening) await new Promise((r) => server.close(r)); listening = false; },
  };
}
