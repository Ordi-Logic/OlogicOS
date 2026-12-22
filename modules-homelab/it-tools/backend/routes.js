// Seuls outils côté serveur : diagnostic réseau (connecteur `net`, garde-fous SSRF du cœur) et génération de clés SSH.
// Tout le reste du module s'exécute dans le navigateur. Rien n'est persisté ni journalisé ici.
import { generateSshKeyPair } from './ssh-keygen.js';

const STATUS = { INVALID_TARGET: 400, TIMEOUT: 504, DNS: 502, TLS: 502, CONNECT: 502 };
const host = { type: 'string', minLength: 1, maxLength: 253, pattern: '^[A-Za-z0-9.-]+$' };
const port = { type: 'integer', minimum: 1, maximum: 65535 };
const body = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required });

export async function createRoutes({ router, connectors }) {
  const post = (path, max, schema, fn) => router.post(path, {
    preHandler: router.requireRole('admin', 'operator'),
    config: { rateLimit: { max, timeWindow: '1 minute' } },
    schema: { body: schema },
  }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      return await fn(req.body);
    } catch (e) {
      const status = STATUS[e?.code];
      if (!status) throw e;
      return reply.code(status).send({ error: e.code, message: e.code });
    }
  });

  post('/net/dns', 60, body({
    name: { type: 'string', minLength: 1, maxLength: 254 },
    type: { enum: ['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'PTR', 'SRV'] },
  }, ['name', 'type']), ({ name, type }) => connectors.net.dnsQuery(name, type));

  // Le nom est résolu puis l'IP obtenue est validée ET utilisée pour la connexion (anti-rebinding).
  post('/net/tls', 30, body({ host, port }, ['host', 'port']), async (b) => {
    const t0 = Date.now();
    const ip = await connectors.net.resolve(b.host, { timeoutMs: 2000 });
    const out = await connectors.net.tlsInspect(ip, b.port, { servername: b.host, timeoutMs: Math.max(5000 - (Date.now() - t0), 100) });
    return { ip, ...out };
  });

  post('/net/tcp-check', 30, body({
    host, ports: { type: 'array', minItems: 1, maxItems: 10, uniqueItems: true, items: port },
  }, ['host', 'ports']), async (b) => {
    const ip = await connectors.net.resolve(b.host, { timeoutMs: 2000 });
    const results = await connectors.net.scanPorts(ip, b.ports, { concurrency: 10, timeoutMs: 3000 });
    return { ip, results: results.map(({ port: p, state, latencyMs }) => ({ port: p, state, latencyMs })) };
  });

  post('/crypto/ssh-keygen', 10, body({
    algorithm: { enum: ['ed25519', 'rsa-4096'] },
    comment: { type: 'string', maxLength: 100, pattern: '^[A-Za-z0-9._@-]*$' },
  }, ['algorithm']), ({ algorithm, comment }) => generateSshKeyPair(algorithm, comment || 'ologicos'));
}
